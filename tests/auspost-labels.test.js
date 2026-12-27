const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../lib/auspost-labels.js'),'utf8');
function fixture(){
  const env={AUSPOST_API_USERNAME:'test',AUSPOST_API_PASSWORD:'test',AUSPOST_ACCOUNT_NUMBER:'1234567890',
    AUSPOST_SENDER_JSON:JSON.stringify({name:'Sender',lines:['1 Test St'],suburb:'Melbourne',state:'VIC',postcode:'3000'}),
    AUSPOST_STANDARD_PRODUCT_ID:'STD',AUSPOST_EXPRESS_PRODUCT_ID:'EXP'};
  const order={status:'paid',details:{country:'AU',address1:'2 Test St',suburb:'Sydney',state:'NSW',postcode:'2000',firstName:'Test',lastName:'Customer'}};
  const calls=[];
  const store={find:async()=>order,query:async(sql,p)=>{
    if(sql.includes("NOT (details")){
      if(order.details.auspostLabel)return [];
      order.details.auspostLabel=JSON.parse(p[1]);return [{id:p[0]}];
    }
    order.details.auspostLabel=JSON.parse(p[1]);return [];
  }};
  const fetch=async(url,options)=>{
    calls.push({url,body:options.body&&JSON.parse(options.body)});
    const result=url.endsWith('/validation')?{}:url.endsWith('/shipments')?
      {shipments:[{shipment_id:'s1',items:[{item_id:'i1',tracking_details:{article_id:'ABC'}}]}]}:
      url.endsWith('/labels')?{labels:[{request_id:'r1',status:'PENDING'}]}:
      {labels:[{request_id:'r1',status:'AVAILABLE',url:'https://auspost.com.au/label.pdf'}]};
    return {ok:true,json:async()=>result};
  };
  const module={exports:{}};
  vm.runInNewContext(source,{require:()=>store,module,process:{env},fetch,Buffer,URL,AbortSignal});
  return {api:module.exports,order,calls,env};
}
const input={id:'PL-12345',operation:'create',service:'standard',parcel:{length:20,width:15,height:5,weight:0.5}};
test('paid domestic label creation saves tracking and prevents duplicate shipments',async()=>{
  const {api,order,calls}=fixture();
  const result=await api.handle(input);
  assert.equal(result.status,'PENDING');assert.equal(order.details.auspostLabel.requestId,'r1');
  assert.equal(calls.length,3);assert.equal(calls[1].body.shipments[0].items[0].product_id,'STD');
  await assert.rejects(api.handle(input));assert.equal(calls.length,3);
  const label=await api.handle({id:input.id,operation:'status'});
  assert.equal(label.url,'https://auspost.com.au/label.pdf');
});
test('unpaid, international and unconfigured orders cannot create labels',async()=>{
  const {api,order,calls,env}=fixture();
  order.status='pending';await assert.rejects(api.handle(input));
  order.status='paid';order.details.country='NZ';await assert.rejects(api.handle(input));
  order.details.country='AU';delete env.AUSPOST_API_PASSWORD;await assert.rejects(api.handle(input));
  assert.equal(calls.length,0);
});
test('rejects unsafe links and invalid parcel sizes',()=>{
  const {api}=fixture();assert.equal(api.safeUrl('https://auspost.com.au.evil.example/a'),null);
  assert.throws(()=>api.dimensions({length:0,width:1,height:1,weight:1}));
});
