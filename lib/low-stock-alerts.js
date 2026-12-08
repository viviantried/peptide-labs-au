const { createHash, timingSafeEqual } = require('node:crypto');
const store = require('./tracker');
const { escapeHtml } = require('./support-requests');

// Durable per-SKU episodes prevent repeated alerts while stock stays low.
// A recovery or a further drop to zero starts a new episode.
const SCHEMA = `CREATE TABLE IF NOT EXISTS pl_stock_alerts (
  sku text PRIMARY KEY REFERENCES pl_inventory(sku) ON DELETE CASCADE,
  name text NOT NULL, available integer NOT NULL, threshold integer NOT NULL,
  level text NOT NULL, generation integer NOT NULL DEFAULT 1,
  sent_generation integer NOT NULL DEFAULT 0,
  lease_until timestamptz, provider_id text, last_error text,
  attempted_at timestamptz, accepted_at timestamptz
)`;
async function ensureTable() { await store.query(SCHEMA); }

async function check() {
  if (!store.enabled() || (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') || process.env.TRACKER_TEST_MODE === 'true') return {status:'disabled'};
  await store.expire();
  await ensureTable();
  await store.query(`INSERT INTO pl_stock_alerts(sku,name,available,threshold,level)
    SELECT sku,name,on_hand-reserved,low_stock,
      CASE WHEN on_hand-reserved=0 THEN 'out' WHEN on_hand-reserved<=low_stock THEN 'low' ELSE 'healthy' END
    FROM pl_inventory
    ON CONFLICT(sku) DO UPDATE SET name=excluded.name,available=excluded.available,
      threshold=excluded.threshold,level=excluded.level,generation=pl_stock_alerts.generation+1,
      lease_until=NULL,last_error=NULL
    WHERE pl_stock_alerts.level<>excluded.level`);
  const rows = await store.query(`UPDATE pl_stock_alerts SET lease_until=now()+interval '5 minutes',attempted_at=now()
    WHERE sku IN (SELECT sku FROM pl_stock_alerts
      WHERE level<>'healthy' AND sent_generation<generation AND (lease_until IS NULL OR lease_until<now())
      ORDER BY sku FOR UPDATE SKIP LOCKED LIMIT 50)
    RETURNING sku,name,available,threshold,level,generation`);
  if (!rows.length) return {status:'up_to_date',count:0};
  rows.sort((a,b)=>a.sku.localeCompare(b.sku));
  const episodes=JSON.stringify(rows.map(row=>({sku:row.sku,generation:row.generation})));
  const fingerprint=createHash('sha256').update(episodes).digest('hex');
  const subject=`PeptideLab stock alert — ${rows.length} product${rows.length===1?'':'s'} need attention`;
  const lines=rows.map(row=>`${row.name}: ${row.available} available (alert at ${row.threshold})${row.level==='out'?' — OUT OF STOCK':''}`);
  const text=lines.join('\n')+'\n\nReview stock: https://aupeptidelab.com/admin\nAvailable stock excludes units reserved for existing orders.';
  try {
    const apiKey=process.env.RESEND_API_KEY || process.env.resend_api_key;
    if (!apiKey) throw new Error('EMAIL_NOT_CONFIGURED');
    const response=await fetch('https://api.resend.com/emails',{
      method:'POST',headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json','Idempotency-Key':`stock-${fingerprint}`},
      body:JSON.stringify({from:'PeptideLab <support@aupeptidelab.com>',to:'support@aupeptidelab.com',reply_to:'support@aupeptidelab.com',subject,text,
        html:`<h2>Stock needs attention</h2><ul>${lines.map(line=>`<li>${escapeHtml(line)}</li>`).join('')}</ul><p><a href="https://aupeptidelab.com/admin">Review inventory</a></p><p>Available stock excludes units reserved for existing orders.</p>`}),
      signal:AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`EMAIL_PROVIDER_${response.status}`);
    const result=await response.json();
    if (typeof result.id!=='string' || !result.id) throw new Error('EMAIL_NOT_ACCEPTED');
    await store.query(`UPDATE pl_stock_alerts a SET sent_generation=a.generation,provider_id=$2,accepted_at=now(),last_error=NULL,lease_until=NULL
      FROM jsonb_to_recordset($1::jsonb) AS batch(sku text,generation integer)
      WHERE a.sku=batch.sku AND a.generation=batch.generation`,[episodes,result.id]);
    await log('low_stock_email_accepted',`${rows.length} stock alert(s) accepted for support@aupeptidelab.com.`,result.id);
    return {status:'accepted',count:rows.length,providerId:result.id};
  } catch(error) {
    // Leave the episode pending. Event checks or the daily job retry after five minutes.
    const code=/^EMAIL_[A-Z_0-9]+$/.test(error.message)?error.message:'EMAIL_UNAVAILABLE';
    await store.query(`UPDATE pl_stock_alerts a SET last_error=$2
      FROM jsonb_to_recordset($1::jsonb) AS batch(sku text,generation integer)
      WHERE a.sku=batch.sku AND a.generation=batch.generation`,[episodes,code]);
    await log('low_stock_email_failed',`Stock email failed (${code}); retry queued.`);
    return {status:'failed',count:rows.length,error:code};
  }
}
async function log(action,summary,providerId=null) {
  await store.query('INSERT INTO pl_events(action,details) VALUES($1,$2::jsonb)',[action,JSON.stringify({summary,providerId})]);
}
async function safelyCheck() {
  try { return await check(); } catch { console.error('Low stock alert check failed; scheduled retry remains active'); return {status:'failed',error:'ALERT_CHECK_UNAVAILABLE'}; }
}
async function status() {
  await ensureTable();
  const [value]=await store.query(`SELECT count(*) FILTER(WHERE level<>'healthy' AND sent_generation<generation)::int AS pending,
    count(*) FILTER(WHERE level<>'healthy' AND sent_generation<generation AND last_error IS NOT NULL)::int AS failed,
    max(accepted_at) AS last_accepted FROM pl_stock_alerts`);
  return value;
}
function cronAuthorized(req) {
  const expected=process.env.CRON_SECRET;
  const actual=(req.headers?.authorization || '').replace(/^Bearer /,'');
  if (!expected || !actual) return false;
  return timingSafeEqual(createHash('sha256').update(expected).digest(),createHash('sha256').update(actual).digest());
}
module.exports={check,safelyCheck,status,cronAuthorized};
