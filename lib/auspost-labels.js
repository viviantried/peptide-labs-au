const store = require('./tracker');

const BASE = 'https://digitalapi.auspost.com.au/shipping/v1';
function config() {
  const { AUSPOST_API_USERNAME:username, AUSPOST_API_PASSWORD:password,
    AUSPOST_ACCOUNT_NUMBER:account, AUSPOST_SENDER_JSON:senderJson,
    AUSPOST_STANDARD_PRODUCT_ID:standard, AUSPOST_EXPRESS_PRODUCT_ID:express } = process.env;
  let sender;
  try { sender = JSON.parse(senderJson || 'null'); } catch { return null; }
  if (!username || !password || !/^\d{10}$/.test(account || '') || !standard || !express ||
      !sender || !sender.name || !Array.isArray(sender.lines) || !sender.lines.length ||
      !sender.suburb || !sender.state || !sender.postcode) return null;
  return {username,password,account,sender,standard,express};
}
async function request(c,path,body) {
  const response = await fetch(BASE+path,{
    method:body?'POST':'GET',redirect:'error',
    headers:{Authorization:'Basic '+Buffer.from(c.username+':'+c.password).toString('base64'),
      'account-number':c.account,'Content-Type':'application/json',Accept:'application/json'},
    ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(20000)
  });
  const data=await response.json();
  if (!response.ok || data.errors?.length) throw new Error('AUSPOST_REQUEST_FAILED');
  return data;
}
function fail(message) { const error=new Error(message);error.publicMessage=message;throw error; }
function dimensions(raw) {
  const result={};
  for (const [key,max] of [['length',200],['width',200],['height',200],['weight',22]]) {
    const n=Number(raw?.[key]);
    if (!Number.isFinite(n) || n<=0 || n>max) fail('Enter valid parcel dimensions in cm and weight in kg.');
    result[key]=String(n);
  }
  return result;
}
async function save(id,label,tracking=null) {
  await store.query("UPDATE pl_orders SET details=jsonb_set(details,'{auspostLabel}',$2::jsonb),tracking=coalesce($3,tracking),carrier=CASE WHEN $3::text IS NULL THEN carrier ELSE 'Australia Post' END,updated_at=now() WHERE id=$1",
    [id,JSON.stringify(label),tracking]);
}
function safeUrl(raw) {
  try { const u=new URL(raw);return u.protocol==='https:' && (u.hostname==='auspost.com.au' || u.hostname.endsWith('.auspost.com.au')) ? u.href : null; }
  catch { return null; }
}
async function handle(body) {
  const c=config();
  if (!c) fail('Australia Post is not configured. Add the Shipping and Tracking API credentials, account, sender address and product IDs first.');
  const id=body.id;
  if (typeof id!=='string' || !/^PL-\d{5}$/.test(id)) fail('Invalid order reference.');
  const order=await store.find(id);
  if (!order) fail('Order not found.');
  const d=order.details || {}, existing=d.auspostLabel;
  if (body.operation==='status') {
    if (!existing?.requestId) fail(existing?'Label creation needs review in Australia Post before retrying.':'No label has been created.');
    const response=await request(c,'/labels/'+encodeURIComponent(existing.requestId));
    const label=response.labels?.find(x=>x.request_id===existing.requestId);
    if (!label) fail('Australia Post did not return the label.');
    const url=label.status==='AVAILABLE'?safeUrl(label.url):null;
    return {status:label.status,url,tracking:existing.tracking||null};
  }
  if (body.operation!=='create') fail('Invalid label action.');
  if (order.status!=='paid') fail('Only paid orders can create a label.');
  if (existing || order.tracking) fail('This order already has a label or tracking record. Check the existing shipment first.');
  if (String(d.country).toUpperCase()!=='AU') fail('This first version supports Australian domestic labels only.');
  if (!d.address1 || !d.suburb || !d.state || !d.postcode || !d.firstName || !d.lastName) fail('The order needs a complete Australian delivery address.');
  if (!['standard','express'].includes(body.service)) fail('Select Standard or Express.');
  const size=dimensions(body.parcel);
  const shipment={shipment_reference:id,customer_reference_1:id,from:c.sender,
    to:{name:(d.firstName+' '+d.lastName).slice(0,100),lines:[d.address1,d.address2].filter(Boolean),
      suburb:d.suburb,state:d.state,postcode:String(d.postcode),
      ...(d.phone?{phone:d.phone}:{}),...(d.email?{email:d.email}:{})},
    items:[{item_reference:id,product_id:body.service==='express'?c.express:c.standard,...size,authority_to_leave:false}]};
  // Validation has no postage charge. Claim the order atomically before creating a shipment.
  await request(c,'/shipments/validation',{shipments:[shipment]});
  const claimed=await store.query("UPDATE pl_orders SET details=jsonb_set(details,'{auspostLabel}',$2::jsonb),updated_at=now() WHERE id=$1 AND status='paid' AND NOT (details ? 'auspostLabel') AND coalesce(tracking,'')='' RETURNING id",
    [id,JSON.stringify({state:'creating',service:body.service,parcel:size})]);
  if (!claimed.length) fail('Order changed or label creation is already in progress. Refresh the order.');
  try {
    const created=await request(c,'/shipments',{shipments:[shipment]});
    const sh=created.shipments?.[0],item=sh?.items?.[0];
    if (!sh?.shipment_id || !item?.item_id) throw new Error('MISSING_SHIPMENT');
    const tracking=item.tracking_details?.article_id || item.tracking_details?.consignment_id || null;
    const state={state:'shipment_created',shipmentId:sh.shipment_id,itemId:item.item_id,tracking,service:body.service,parcel:size};
    await save(id,state,tracking);
    const labels=await request(c,'/labels',{wait_for_label_url:true,unlabelled_articles_only:false,
      preferences:[{type:'PRINT',format:'PDF',groups:[
        {group:'Parcel Post',layout:'A4-1pp',branded:true},
        {group:'Express Post',layout:'A4-1pp',branded:true}]}],
      shipments:[{shipment_id:sh.shipment_id,items:[{item_id:item.item_id}]}]});
    const label=labels.labels?.[0];
    if (!label?.request_id) throw new Error('MISSING_LABEL');
    await save(id,{...state,state:'label_requested',requestId:label.request_id},tracking);
    return {status:label.status,tracking,url:label.status==='AVAILABLE'?safeUrl(label.url):null};
  } catch {
    // A timeout may have occurred after Australia Post accepted a shipment. Never retry blindly.
    fail('Creation could not be confirmed. Check Australia Post for shipment reference '+id+' before retrying. The order is locked against duplicate labels.');
  }
}
module.exports={configured:()=>!!config(),handle,dimensions,safeUrl};
