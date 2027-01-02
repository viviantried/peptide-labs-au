const {test,afterEach} = require('node:test');
const assert = require('node:assert/strict');
const pricing = require('../checkout-pricing');
const payments = require('../lib/commas-payment');
const routes = require('../lib/public-routes');
const originalFetch = global.fetch;
afterEach(()=>{global.fetch=originalFetch;});

test('every storefront product and both server checkout paths share the AUD catalogue',()=>{
  const fs=require('node:fs'),vm=require('node:vm');
  const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
  const products=vm.runInNewContext(html.match(/const PRODUCTS = ([\s\S]*?);\n\n\/\//)[1],{CheckoutPricing:pricing});
  assert.equal(products.length,pricing.PRODUCTS.length);
  process.env.NODE_ENV='test';const bank=require('../api/order')._pricing;delete process.env.NODE_ENV;
  for(const p of products){
    assert.equal(p.price,pricing.PRODUCT_MAP[p.id].price,p.id);
    assert.equal(bank.calculateOrder([{id:p.id,qty:1}],'NZ','nz-std').amountCents,pricing.calculate([{id:p.id,qty:1}],'NZ','nz-std').amountCents,p.id);
  }
  assert.doesNotMatch(html,/charged in USD|card in USD|Pay securely in USD/);
});

test('the reported BPC-157 order is A$85 plus A$15 NZ shipping, exactly A$100',()=>{
  const t=pricing.calculate([{id:'PL-002',qty:1,price:57}],'NZ','nz-std');
  assert.equal(t.currency,'AUD');assert.equal(t.subtotal,85);assert.equal(t.shipping,15);assert.equal(t.amountCents,10000);
});
test('Retatrutide 20mg and BAC Water 3ml use their exact AUD prices and existing shipping rules',()=>{
  const ret=pricing.calculate([{id:'PL-019',qty:1,price:135}],'AU','au-std');
  assert.equal(ret.items[0].size,'20mg');assert.equal(ret.subtotal,220);assert.equal(ret.amountCents,22000);assert.equal(ret.shipping,0);
  const water=pricing.calculate([{id:'PL-020',qty:1,price:19}],'AU','au-std');
  assert.equal(water.items[0].size,'3ml');assert.equal(water.subtotal,10);assert.equal(water.amountCents,2000);
  assert.equal(pricing.calculate([{id:'PL-019',qty:1}],'AU','au-exp').amountCents,22500);
  assert.equal(pricing.calculate([{id:'PL-019',qty:1}],'AU','au-std','VIVIAN').amountCents,20800);
  assert.equal(pricing.calculate([{id:'PL-019',qty:1},{id:'PL-020',qty:1}],'AU','au-std').amountCents,22310);
  for(const id of ['PL-014','PL-015','PL-016','PL-017','PL-020'])assert.throws(()=>pricing.calculate([{id:'PL-MIX-10',qty:1,selections:[{id,qty:10}]}],'AU','au-std'));
});
test('new sizes are selectable variants and cannot borrow stock from existing sizes',()=>{
  const fs=require('node:fs'),vm=require('node:vm');
  const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
  const products=vm.runInNewContext(html.match(/const PRODUCTS = ([\s\S]*?);\n\n\/\//)[1],{CheckoutPricing:pricing});
  const context={PRODUCTS:products,inventory:{'PL-001':30,'PL-014':40},restocking:{},getReservedQty:()=>0};
  vm.createContext(context);vm.runInContext(html.slice(html.indexOf('function getStock('),html.indexOf('let restockRequestVersion')),context);
  assert.deepEqual(Array.from(context.getProductOptions(products.find(p=>p.id==='PL-001')),p=>p.size),['5mg','10mg','20mg']);
  assert.deepEqual(Array.from(context.getProductOptions(products.find(p=>p.id==='PL-014')),p=>p.size),['3ml','10ml']);
  assert.equal(context.getStock('PL-019'),0);assert.equal(context.getStock('PL-020'),0);
  context.inventory['PL-019']=10;context.inventory['PL-020']=10;
  assert.equal(context.getStock('PL-019'),10);assert.equal(context.getStock('PL-020'),10);
  assert.equal(require('../lib/restock-alerts').productForSku('PL-019').name,'Retatrutide 20mg');
  assert.equal(require('../lib/restock-alerts').productForSku('PL-020').name,'BAC Water 3ml');
});
test('shipping, protection, accessories, discounts and bundles use AUD cents',()=>{
  assert.equal(pricing.calculate([{id:'PL-002',qty:1}],'AU','au-std','',true).amountCents,10000);
  assert.equal(pricing.calculate([{id:'PL-001',qty:2}],'AU','au-exp').amountCents,26690);
  assert.equal(pricing.calculate([{id:'PL-016',qty:2}],'AU','au-std').amountCents,2940);
  assert.equal(pricing.calculate([{id:'PL-002',qty:1}],'NZ','nz-std','VIVIAN').amountCents,9150);
  assert.equal(pricing.calculate([{id:'PL-MIX-10',qty:1,selections:[{id:'PL-002',qty:10}]}],'AU','au-std').amountCents,63750);
});
test('new listing prices are enforced in AUD and all generated product images exist',()=>{
  const fs=require('node:fs'),path=require('node:path');
  for(const [id,price,size] of [['PL-019',220,'20mg'],['PL-020',10,'3ml'],['PL-021',90,'10mg'],['PL-022',170,'80mg'],['PL-023',115,'10mg']]){
    const order=pricing.calculate([{id,qty:1,price:1}],'AU','au-std');
    assert.equal(order.subtotal,price,id);assert.equal(order.currency,'AUD');assert.equal(order.items[0].size,size);
    assert.equal(order.amountCents,(price+(price>=200?0:10))*100,id);
    assert.ok(fs.existsSync(path.join(__dirname,'..',order.items[0].image)),id+' image');
  }
});
test('rejects invalid shipping and duplicate cart lines',()=>{
  assert.throws(()=>pricing.calculate([{id:'PL-002',qty:1}],'NZ','au-std'));
  assert.throws(()=>pricing.calculate([{id:'PL-002',qty:1},{id:'PL-002',qty:1}],'NZ','nz-std'));
});
function mockProvider({currency='AUD',amount=100,missingCurrency=false,encoded='abc12',unavailable=false}={}){
  const calls=[];
  global.fetch=async(url,options={})=>{
    calls.push({url,method:options.method||'GET',body:options.body&&JSON.parse(options.body)});
    let data;
    if(options.method==='DELETE')data={status:'success',data:[]};
    else if(options.method==='POST')data={status:'success',data:{id:'abc12',payment_link:'https://commas.com/checkout/abc12token'}};
    else if(url.includes('/public-api/'))data={status:'success',data:{amount_cents:10000,product:{id:123}}};
    else data={success:!unavailable,data:{product:{currency:missingCurrency?undefined:currency,encoded_product_id:encoded},billing:{total_chargeable_amount:amount},organization:{handle:'australian-1'}}};
    return {ok:true,json:async()=>data};
  };
  return calls;
}
test('returns a payment link only after verifying actual AUD100 at Commas',async()=>{
  const calls=mockProvider();const p=await payments.createVerifiedSession({amount_cents:10000,metadata:{currency:'AUD'}});
  assert.equal(p.currency,'AUD');assert.equal(p.amountCents,10000);assert.equal(calls.length,3);
  assert.equal(calls[0].body.amount_cents,10000);
});
for(const [label,options] of Object.entries({USD:{currency:'USD'},undercharge:{amount:67},overcharge:{amount:101},missingCurrency:{missingCurrency:true},wrongProduct:{encoded:'another'},unverifiable:{unavailable:true}})){
  test('blocks and retires a '+label+' session even if metadata says AUD',async()=>{
    const calls=mockProvider(options);await assert.rejects(payments.createVerifiedSession({amount_cents:10000,metadata:{currency:'AUD'}}));
    assert.equal(calls.at(-1).method,'DELETE');
  });
}
function response(){return {setHeader(){},status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}
test('old browser checkout and an altered amount are blocked before creating payments',async()=>{
  process.env.COMMAS_API_KEY='test-only';
  global.fetch=async()=>{throw new Error('MUST_NOT_CALL_PROVIDER');};
  const old=response();await routes.commasCheckout({method:'POST',body:{}},old);assert.equal(old.statusCode,409);
  const wrong=response();await routes.commasCheckout({method:'POST',body:{currency:'AUD',checkoutVersion:pricing.VERSION,expectedTotalCents:6700,email:'test@example.invalid',firstName:'Test',lastName:'Validation',address1:'Test',city:'Auckland',postcode:'1010',country:'NZ',shippingId:'nz-std',items:[{id:'PL-002',qty:1}]}},wrong);
  assert.equal(wrong.statusCode,409);assert.equal(wrong.body.code,'TOTAL_CHANGED');
  delete process.env.COMMAS_API_KEY;
});

test('10-vial sets accept every peptide strength at its canonical AUD price',()=>{
  for (const [id,price] of [['PL-018',95],['PL-001',135],['PL-019',220]]) {
    const order=pricing.calculate([{id:'PL-MIX-10',qty:1,selections:[{id,qty:10,price:1}]}],'AU','au-std');
    assert.equal(order.amountCents,price*10*.75*100);assert.equal(order.items[0].selections[0].size,pricing.PRODUCT_MAP[id].size);
  }
  const order=pricing.calculate([{id:'PL-MIX-10',qty:1,selections:[{id:'PL-018',qty:2},{id:'PL-001',qty:3},{id:'PL-019',qty:5}]}],'AU','au-std');
  assert.equal(order.amountCents,127125);assert.equal(order.multibuyDiscount,0);
  assert.deepEqual(require('../lib/tracker').quantities(order.items),{'PL-018':2,'PL-001':3,'PL-019':5});
});

test('Australian standard and express shipping show distinct delivery estimates',()=>{
  assert.equal(pricing.calculate([{id:'PL-002',qty:1}],'AU','au-std').shippingMethod,'Standard · 3–7 business days');
  assert.equal(pricing.calculate([{id:'PL-002',qty:1}],'AU','au-exp').shippingMethod,'Express · 1–3 business days');
});

test('free shipping uses discounted product spend and requires more than A$200',()=>{
  const bogo=pricing.calculate([{id:'PL-001',qty:2}],'AU','au-std');
  assert.equal(bogo.subtotal,270);assert.equal(bogo.bogoDiscount,0);assert.equal(bogo.shippingEligibleSpend,261.9);
  assert.equal(bogo.shipping,0);assert.equal(bogo.amountCents,26190);
  assert.equal(bogo.giftEligible,true);
  assert.equal(pricing.calculate([{id:'PL-001',qty:2}],'AU','au-std',null,false,3).gift.price,0);
  assert.equal(pricing.calculate([{id:'PL-019',qty:1}],'AU','au-std','VIVIAN').shipping,10);
  assert.equal(pricing.calculate([{id:'PL-019',qty:1}],'AU','au-std').shipping,0);
  const boundary=pricing.calculate([{id:'PL-022',qty:1},{id:'PL-020',qty:3}],'AU','au-std');
  assert.equal(boundary.shippingEligibleSpend,190);assert.equal(boundary.shipping,10);
});

test('quantity tiers apply across regular products and preserve separate set pricing',()=>{
  const quote=items=>pricing.calculate(items,'AU','au-std');
  assert.equal(quote([{id:'PL-002',qty:1}]).multibuyDiscount,0);
  assert.equal(quote([{id:'PL-002',qty:2}]).multibuyDiscount,5.1);
  assert.equal(quote([{id:'PL-002',qty:1},{id:'PL-003',qty:2}]).multibuyDiscount,11.15);
  assert.equal(quote([{id:'PL-016',qty:2}]).multibuyDiscount,0.6);
  assert.equal(quote([{id:'PL-002',qty:2},{id:'PL-003',qty:3}]).multibuyDiscount,37.7);
  assert.equal(pricing.getMultibuyRate(4),0.05);
  assert.equal(pricing.getMultibuyRate(6),0.10);
  assert.equal(quote([{id:'PL-MIX-10',qty:1,selections:[{id:'PL-002',qty:10}]}]).multibuyDiscount,0);
});
