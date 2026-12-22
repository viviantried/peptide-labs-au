const {test,afterEach}=require('node:test');
const assert=require('node:assert/strict');
const pricing=require('../checkout-pricing');
const gifts=require('../lib/holiday-gift');
const quote=(items,code,gift)=>pricing.calculate(items,'AU','au-std',code,false,gift);
test('holiday pairs exclude promo and quantity discounts while gifts remain free',()=>{
  const result=quote([{id:'PL-001',qty:3}],'REORDER',3);
  assert.equal(result.bogoDiscount,135);
  assert.equal(result.promoDiscount,0);
  assert.equal(result.appliedPromoCode,'');
  assert.equal(result.gift.id,'PL-020');
  assert.equal(result.gift.price,0);
  assert.equal(result.amountCents,27000);
  assert.equal(quote([{id:'PL-001',qty:1}],'VIVIAN').promoDiscount,13.5);
  assert.equal(quote([{id:'PL-001',qty:1}],'VIVIAN',10).promoDiscount,0);
});
test('gift minimum and allowed sizes are validated',()=>{
  assert.throws(()=>quote([{id:'PL-006',qty:1}],null,3),/GIFT_MINIMUM/);
  assert.throws(()=>quote([{id:'PL-001',qty:1}],null,5),/INVALID_GIFT/);
  assert.equal(quote([{id:'PL-001',qty:2}],null).giftEligible,true);
});
test('six encrypted boxes contain three of each gift and reject tampering',()=>{
  const original=process.env.HOLIDAY_GIFT_SECRET;
  process.env.HOLIDAY_GIFT_SECRET='test-only';
  try {
    const token=gifts.issue();
    assert.deepEqual(Array.from({length:6},(_,index)=>gifts.resolve({token,index})).sort((a,b)=>a-b),[3,3,3,10,10,10]);
    assert.throws(()=>gifts.resolve({token:token.slice(0,-5)+'aaaaa',index:0}));
    assert.throws(()=>gifts.resolve({token,index:6}));
  } finally {
    if(original===undefined) delete process.env.HOLIDAY_GIFT_SECRET;
    else process.env.HOLIDAY_GIFT_SECRET=original;
  }
});
