const {test,before,after,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const store=require('../lib/tracker');
const alerts=require('../lib/low-stock-alerts');
let db,requests=[];
const originalFetch=global.fetch;
before(async()=>{
  db=new PGlite();await db.exec(fs.readFileSync('db/tracker.sql','utf8'));
  store.query=async(sql,args)=>(await db.query(sql,args)).rows;store.expire=async()=>{};
});
after(async()=>{global.fetch=originalFetch;await db.close()});
beforeEach(async()=>{
  process.env.TRACKER_ENABLED='true';process.env.VERCEL_ENV='production';process.env.RESEND_API_KEY='test-only';delete process.env.TRACKER_TEST_MODE;
  await db.exec('TRUNCATE pl_inventory,pl_events CASCADE');
  await db.exec("INSERT INTO pl_inventory(sku,name,on_hand,low_stock) VALUES('A','Vial A',5,5),('B','Vial B',0,5),('C','Vial C',20,5)");
  requests=[];global.fetch=async(url,options)=>{requests.push({url,...options});return{ok:true,json:async()=>({id:'test-provider-id'})}};
});
test('sends one support-inbox digest at threshold and zero, then suppresses repeats',async()=>{
  assert.deepEqual(await alerts.check(),{status:'accepted',count:2,providerId:'test-provider-id'});
  const mail=JSON.parse(requests[0].body);assert.equal(mail.to,'support@aupeptidelab.com');assert.match(mail.from,/support@aupeptidelab.com/);
  assert.match(mail.text,/Vial A: 5/);assert.match(mail.text,/OUT OF STOCK/);assert.doesNotMatch(mail.text,/Vial C/);
  await alerts.check();assert.equal(requests.length,1);assert.equal((await alerts.status()).pending,0);
});
test('a drop to zero and recovery followed by low stock create new alerts',async()=>{
  await alerts.check();await db.exec("UPDATE pl_inventory SET on_hand=0 WHERE sku='A'");
  assert.equal((await alerts.check()).count,1);
  await db.exec("UPDATE pl_inventory SET on_hand=10 WHERE sku='A'");await alerts.check();assert.equal(requests.length,2);
  await db.exec("UPDATE pl_inventory SET on_hand=5 WHERE sku='A'");await alerts.check();assert.equal(requests.length,3);
  assert.equal(new Set(requests.map(r=>r.headers['Idempotency-Key'])).size,3);
});
test('failed delivery stays pending and retries the same idempotent request after its lease',async()=>{
  global.fetch=async(url,options)=>{requests.push({url,...options});return{ok:false,status:503}};
  assert.equal((await alerts.check()).status,'failed');assert.equal((await alerts.status()).failed,2);
  await alerts.check();assert.equal(requests.length,1);
  await db.exec("UPDATE pl_stock_alerts SET lease_until=now()-interval '1 minute'");
  global.fetch=async(url,options)=>{requests.push({url,...options});return{ok:true,json:async()=>({id:'accepted-retry'})}};
  assert.equal((await alerts.check()).status,'accepted');
  assert.equal(requests[0].body,requests[1].body);assert.equal(requests[0].headers['Idempotency-Key'],requests[1].headers['Idempotency-Key']);
  assert.equal((await alerts.status()).failed,0);
});
test('concurrent checks claim each pending episode once',async()=>{
  await Promise.all([alerts.check(),alerts.check()]);assert.equal(requests.length,1);
});
test('reserved quantities trigger the threshold and previews never send alerts',async()=>{
  await db.exec("UPDATE pl_inventory SET on_hand=7,reserved=2 WHERE sku='A'");
  await alerts.check();assert.match(JSON.parse(requests[0].body).text,/Vial A: 5/);
  process.env.VERCEL_ENV='preview';assert.equal((await alerts.check()).status,'disabled');assert.equal(requests.length,1);
});
test('cron requires its configured secret',()=>{
  process.env.CRON_SECRET='test-cron';
  assert.equal(alerts.cronAuthorized({headers:{}}),false);
  assert.equal(alerts.cronAuthorized({headers:{authorization:'Bearer wrong'}}),false);
  assert.equal(alerts.cronAuthorized({headers:{authorization:'Bearer test-cron'}}),true);
});

test('out-of-stock Glutathione restock signups persist and deduplicate without sending prematurely',async()=>{
  await db.exec("INSERT INTO pl_inventory(sku,name,on_hand,restocking) VALUES('PL-013','Glutathione 1500mg',0,true)");
  const restock=require('../lib/restock-alerts');
  await restock.subscribe(' Researcher@EXAMPLE.invalid ','PL-013');
  await restock.subscribe('researcher@example.invalid','PL-013');
  const rows=await store.query("SELECT email,sku,notified_at FROM pl_restock_alerts WHERE sku='PL-013'");
  assert.deepEqual(rows,[{email:'researcher@example.invalid',sku:'PL-013',notified_at:null}]);assert.equal(requests.length,0);
});

test('the shared tracker route only permits authorized stock checks',async()=>{
  const handler=require('../api/tracker');
  const response=()=>({setHeader(){},status(n){this.code=n;return this},json(body){this.body=body;return this}});
  const denied=response();await handler({method:'GET',headers:{},query:{stockAlerts:'1'}},denied);assert.equal(denied.code,401);assert.equal(requests.length,0);
  process.env.CRON_SECRET='test-cron';
  const accepted=response();await handler({method:'GET',headers:{authorization:'Bearer test-cron'},query:{stockAlerts:'1'}},accepted);assert.equal(accepted.code,200);assert.equal(accepted.body.status,'accepted');assert.equal(requests.length,1);
  const orders=response();await handler({method:'GET',headers:{authorization:'Bearer test-cron'},query:{}},orders);assert.equal(orders.code,401);
});
