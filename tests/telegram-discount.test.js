const {test}=require('node:test');
const assert=require('node:assert/strict');
const t=require('../lib/telegram-discount');
const env={TELEGRAM_BOT_TOKEN:'123456:abc_DEF',TELEGRAM_BOT_USERNAME:'PeptideLabBot',TELEGRAM_GROUP_ID:'-10012345',TELEGRAM_WEBHOOK_SECRET:'a'.repeat(32),TELEGRAM_DISCOUNT_SECRET:'b'.repeat(32),TELEGRAM_DISCOUNT_ENABLED:'true'};
test('codes require valid signatures and expire',()=>{
  const now=Date.UTC(2026,11,23), code=t.issue(123,env,now);
  assert.equal(t.valid(code,env,now),true);
  assert.equal(t.valid(code.slice(0,-1)+(code.endsWith('A')?'B':'A'),env,now),false);
  assert.equal(t.valid(code,{...env,TELEGRAM_DISCOUNT_ENABLED:'false'},now),false);
  assert.equal(t.valid(code,env,now+31*86400000),false);
});
test('only verified private members receive a code',async()=>{
  const calls=[];
  const api=async(method,body)=>{calls.push({method,body});return method==='getChatMember'?{status:'member'}:true};
  await t.handleUpdate({message:{chat:{id:123,type:'private'},from:{id:123},text:'/start'}},env,api);
  assert.equal(calls[0].method,'getChatMember');assert.match(calls[1].body.text,/TG-[A-Z0-9]+-/);
  calls.length=0;
  const no=async(method,body)=>{calls.push({method,body});return method==='getChatMember'?{status:'left'}:true};
  await t.handleUpdate({message:{chat:{id:123,type:'private'},from:{id:123},text:'/start'}},env,no);
  assert.match(calls[1].body.text,/Join the PeptideLab group/);
  assert.doesNotMatch(calls[1].body.text,/TG-/);
  calls.length=0;
  await t.handleUpdate({message:{chat:{id:-100,type:'supergroup'},from:{id:123},text:'/start'}},env,api);
  assert.equal(calls.length,0);
});

test('Telegram discount is excluded from holiday promotions',()=>{
  const pricing=require('../checkout-pricing');
  const code='TG-ABC-123456ABCDEF-123456789012345678901234';
  assert.equal(pricing.calculate([{id:'PL-001',qty:1}],'AU','au-std',code,false,null,true).promoDiscount,13.5);
  assert.equal(pricing.calculate([{id:'PL-001',qty:1}],'AU','au-std',code,false,null,false).promoDiscount,0);
  assert.equal(pricing.calculate([{id:'PL-001',qty:2}],'AU','au-std',code,false,null,true).promoDiscount,0);
});
