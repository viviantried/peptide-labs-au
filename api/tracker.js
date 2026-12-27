const store = require('../lib/tracker');
const auspost = require('../lib/auspost-labels');
const alerts = require('../lib/restock-alerts');

const newsletterUnavailable = 'Newsletter subscribers are unavailable. Please retry.';

function newsletterSegmentId() {
  return (process.env.RESEND_NEWSLETTER_SEGMENT_ID
    || process.env.resend_newsletter_segment_id
    || process.env.RESEND_AUDIENCE_ID
    || process.env.resend_audience_id
    || '').trim();
}

function validNewsletterCursor(value) {
  return value === undefined || (typeof value === 'string'
    && value.length > 0 && value.length <= 100 && /^[A-Za-z0-9_-]+$/.test(value));
}

async function newsletterContacts(req,res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow','GET');
    return res.status(405).json({error:'Method not allowed'});
  }
  const limit=Number(req.query?.limit ?? '100');
  const after=req.query?.after;
  if (!Number.isInteger(limit) || limit<1 || limit>100 || !validNewsletterCursor(after)) {
    return res.status(400).json({error:'Invalid subscriber page request.'});
  }
  const apiKey=(process.env.RESEND_API_KEY || process.env.resend_api_key || '').trim();
  const segment=newsletterSegmentId();
  if (!apiKey || !segment) return res.status(503).json({error:newsletterUnavailable});
  const query=new URLSearchParams({limit:String(limit)});
  if (after) query.set('after',after);
  try {
    const response=await fetch(`https://api.resend.com/segments/${encodeURIComponent(segment)}/contacts?${query}`,{
      headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json'},
      signal:AbortSignal.timeout(8000),
    });
    const body=await response.json();
    if (!response.ok || !Array.isArray(body.data)) throw new Error('Provider unavailable');
    const contacts=body.data.map(contact=>{
      if (!contact || typeof contact.id!=='string' || typeof contact.email!=='string') throw new Error('Invalid provider response');
      return {id:contact.id,email:contact.email,createdAt:typeof contact.created_at==='string'?contact.created_at:null,unsubscribed:contact.unsubscribed===true};
    });
    const hasMore=body.has_more===true;
    return res.status(200).json({contacts,hasMore,nextCursor:hasMore && contacts.length?contacts.at(-1).id:null,checkedAt:new Date().toISOString()});
  } catch {
    console.error('Newsletter admin: Resend contacts unavailable');
    return res.status(503).json({error:newsletterUnavailable});
  }
}

// Keep payment classification consistent for the list, filters and CSV export.
const paymentTypeSql = `CASE
  WHEN lower(coalesce(details->>'paymentMethod','')) IN ('commas','card','international_card','card payment') THEN 'commas'
  WHEN lower(coalesce(details->>'paymentMethod','')) IN ('aud','intl','bank','bank_transfer','bank transfer','wise','revolut') THEN 'bank'
  WHEN lower(coalesce(details->>'paymentLabel','')) LIKE '%commas%' OR lower(coalesce(details->>'paymentLabel','')) LIKE '%card payment%' THEN 'commas'
  WHEN lower(coalesce(details->>'paymentLabel','')) LIKE '%transfer%' OR lower(coalesce(details->>'paymentLabel','')) LIKE '%wise%' OR lower(coalesce(details->>'paymentLabel','')) LIKE '%revolut%' THEN 'bank'
  WHEN jsonb_typeof(details->'commas')='object' THEN 'commas'
  ELSE 'unknown' END`;

function readCursor(raw) {
  if (typeof raw !== 'string' || raw.length > 300) return null;
  try {
    const [at,id]=JSON.parse(Buffer.from(raw,'base64url').toString('utf8'));
    if (typeof at !== 'string' || !Number.isFinite(Date.parse(at)) || typeof id !== 'string' || !/^PL-\d{5}$/.test(id)) return null;
    return [at,id];
  } catch { return null; }
}
function writeCursor(order) {
  return Buffer.from(JSON.stringify([order.created_at,order.id])).toString('base64url');
}

module.exports = async function(req,res) {
  if (req.query?.stockAlerts==='1') return require('../lib/stock-alert-handler')(req,res);
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Robots-Tag','noindex, nofollow');
  if (!store.authorized(req)) return res.status(401).json({error:'Please enter your admin key.'});
  if (req.query?.newsletter==='1') return newsletterContacts(req,res);
  if (!store.enabled()) return res.status(503).json({error:'Tracker is not active yet.'});
  try {
    if (req.method==='GET') {
      const inventory = await store.inventory();
      const stockAlerts = await require('../lib/low-stock-alerts').status().catch(()=>({unavailable:true}));
      const exporting = req.query?.export==='1';
      const payment = exporting ? '' : (req.query?.payment || '');
      if (!['','commas','bank','unknown'].includes(payment)) return res.status(400).json({error:'Invalid payment filter.'});
      const cursor = !exporting && req.query?.cursor ? readCursor(req.query.cursor) : null;
      if (!exporting && req.query?.cursor && !cursor) return res.status(400).json({error:'Invalid order cursor.'});
      const limit = exporting ? 10000 : 500;
      const ordersPage = await store.query(`SELECT id,created_at,expires_at,status,details,emails,tracking,carrier,${paymentTypeSql} AS payment_type
        FROM pl_orders WHERE ($1::text='' OR (${paymentTypeSql})=$1)
        AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::text))
        ORDER BY created_at DESC,id DESC LIMIT $4`,[payment,cursor?.[0] || null,cursor?.[1] || null,exporting?limit:limit+1]);
      const hasMore = !exporting && ordersPage.length>limit;
      const orders = ordersPage.slice(0,limit);
      const nextCursor = hasMore ? writeCursor(orders.at(-1)) : null;
      const [paymentCount] = payment ? await store.query(`SELECT count(*)::int AS total FROM pl_orders WHERE (${paymentTypeSql})=$1`,[payment]) : [{total:null}];
      const [counts] = await store.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE status='pending')::int AS pending, count(*) FILTER (WHERE status='paid')::int AS paid, count(*) FILTER (WHERE emails->>'customer' IN ('failed','pending') OR emails->>'owner' IN ('failed','pending') OR emails->>'tracking'='failed')::int AS email_issues FROM pl_orders`);
      const events = await store.query('SELECT * FROM pl_events ORDER BY id DESC LIMIT 50');
      return res.status(200).json({orders,inventory,counts,events,stockAlerts,nextCursor,filteredTotal:paymentCount.total ?? counts.total,auspostConfigured:auspost.configured(),checkedAt:new Date().toISOString(),limit});
    }
    if (req.method!=='POST') return res.status(405).json({error:'Method not allowed'});
    const b=req.body || {};
    if (b.action==='auspost') {
      try { return res.status(200).json(await auspost.handle(b)); }
      catch (error) { return res.status(409).json({error:error.publicMessage || 'Australia Post could not be reached. Please check the shipment before retrying.'}); }
    }
    if (b.action==='status') {
      if (typeof b.id!=='string' || !['paid','shipped','cancelled'].includes(b.status) || (b.tracking && (typeof b.tracking!=='string' || b.tracking.length>150))) return res.status(400).json({error:'Invalid order update'});
      const order=await store.change(b.id,b.status,b.tracking || null,b.carrier || null);
      if (b.status==='paid' || b.status==='cancelled') await store.cancelReminder(order);
      return res.status(200).json({ok:true,order});
    }
    if (b.action==='stock') {
      if (typeof b.sku!=='string' || !Number.isInteger(b.on_hand) || !Number.isInteger(b.low_stock) || !Number.isInteger(b.version) || typeof b.restocking!=='boolean' || typeof b.reason!=='string' || b.reason.length>500) return res.status(400).json({error:'Invalid stock update'});
      const [row]=await store.query('SELECT pl_adjust_stock($1,$2,$3,$4,$5,$6) AS value',[b.sku,b.on_hand,b.low_stock,b.restocking,b.version,b.reason]);
      let restockAlerts;
      if (alerts.isAvailable(row.value)) {
        try {
          restockAlerts=await alerts.notifyAvailable(b.sku);
        } catch (error) {
          console.error('Restock notification dispatch failed',error.name || 'provider_unavailable');
          restockAlerts={status:'failed',attempted:0,accepted:0,failed:0};
        }
      }
      const lowStockAlerts=await require('../lib/low-stock-alerts').safelyCheck();
      return res.status(200).json({ok:true,inventory:row.value,lowStockAlerts,...(restockAlerts ? {restockAlerts} : {})});
    }
    return res.status(400).json({error:'Unknown action'});
  } catch (error) {
    const messages={STOCK_CHANGED:'Stock changed since you loaded the page. Refresh and try again.',INVALID_STOCK:'Count cannot be below reserved stock. Enter a reason and non-negative quantities.',INVALID_STATUS_CHANGE:'This order status cannot be changed that way. Refresh the page.',TRACKING_REQUIRED:'Enter a carrier and tracking number.',ORDER_NOT_FOUND:'Order not found.'};
    const code=Object.keys(messages).find(key=>error.message.includes(key));
    console.error('Tracker operation failed',code || 'database_unavailable');
    return res.status(code?409:503).json({error:messages[code] || 'Tracker is unavailable. Please retry; no success has been assumed.'});
  }
};
