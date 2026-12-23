const crypto = require('node:crypto');
const JOIN_URL = 'https://t.me/+VjaIPoxF5Dg1ZThl';
function configured(env = process.env) {
  return /^\d+:[A-Za-z0-9_-]+$/.test(env.TELEGRAM_BOT_TOKEN || '') &&
    /^[A-Za-z0-9_]{5,32}$/.test(env.TELEGRAM_BOT_USERNAME || '') &&
    /^-\d+$/.test(env.TELEGRAM_GROUP_ID || '') &&
    /^[A-Za-z0-9_-]{32,256}$/.test(env.TELEGRAM_WEBHOOK_SECRET || '') &&
    (env.TELEGRAM_DISCOUNT_SECRET || '').length >= 32;
}
function enabled(env = process.env) { return env.TELEGRAM_DISCOUNT_ENABLED === 'true' && configured(env); }
function mac(value, env) { return crypto.createHmac('sha256',env.TELEGRAM_DISCOUNT_SECRET).update(value).digest('hex'); }
function equal(a,b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(),crypto.createHash('sha256').update(b).digest());
}
function issue(userId, env = process.env, now = Date.now()) {
  if (!configured(env) || !Number.isSafeInteger(userId) || userId <= 0) throw new Error('INVALID_USER');
  const expiry = (Math.floor(now / 86400000) + 30).toString(36).toUpperCase();
  const member = mac('member:' + userId,env).slice(0,12).toUpperCase();
  const body = 'TG-' + expiry + '-' + member;
  return body + '-' + mac('coupon:' + body,env).slice(0,24).toUpperCase();
}
function valid(code, env = process.env, now = Date.now()) {
  if (!enabled(env) || typeof code !== 'string') return false;
  const match = /^(TG-([A-Z0-9]{1,8})-[A-F0-9]{12})-([A-F0-9]{24})$/.exec(code);
  if (!match) return false;
  const expiry = parseInt(match[2],36);
  return Number.isSafeInteger(expiry) && expiry > Math.floor(now / 86400000) &&
    equal(match[3],mac('coupon:' + match[1],env).slice(0,24).toUpperCase());
}
async function telegram(method, body, env = process.env, fetcher = fetch) {
  const response = await fetcher('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/' + method,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error('TELEGRAM_API_FAILED');
  return data.result;
}
function isMember(member) {
  return ['creator','administrator','member'].includes(member?.status) ||
    (member?.status === 'restricted' && member.is_member === true);
}
async function handleUpdate(update, env = process.env, api = telegram) {
  const callback = update.callback_query;
  const message = callback?.message || update.message;
  const user = callback?.from || message?.from;
  if (!message || message.chat?.type !== 'private' || !user || message.chat.id !== user.id ||
      user.is_bot || !Number.isSafeInteger(user.id)) return;
  if (callback && callback.data !== 'verify_membership') {
    await api('answerCallbackQuery',{callback_query_id:callback.id},env); return;
  }
  if (!callback && !/^\/start(?:\s|$)/.test(message.text || '')) return;
  const member = await api('getChatMember',{chat_id:env.TELEGRAM_GROUP_ID,user_id:user.id},env);
  if (callback) { try { await api('answerCallbackQuery',{callback_query_id:callback.id},env); } catch {} }
  if (isMember(member)) {
    const code = issue(user.id,env);
    await api('sendMessage',{chat_id:user.id,text:'Welcome to PeptideLab! Your 10% discount code is\n' + code + '\n\nPaste it into the discount code box at checkout. It expires in about 30 days and cannot be combined with the holiday offer or other discounts.',reply_markup:{inline_keyboard:[[{text:'Visit PeptideLab',url:'https://aupeptidelab.com'}]]}},env);
  } else {
    await api('sendMessage',{chat_id:user.id,text:'Join the PeptideLab group, then tap Verify membership to receive your 10% code here.',reply_markup:{inline_keyboard:[[{text:'Join group',url:JOIN_URL}],[{text:'Verify membership',callback_data:'verify_membership'}]]}},env);
  }
}
async function webhook(req,res) {
  res.setHeader('Cache-Control','no-store');
  if (req.method !== 'POST') return res.status(405).json({error:'Method not allowed'});
  if (!enabled() || !equal(req.headers['x-telegram-bot-api-secret-token'],process.env.TELEGRAM_WEBHOOK_SECRET))
    return res.status(403).json({error:'Forbidden'});
  try { await handleUpdate(req.body || {}); return res.status(200).json({ok:true}); }
  catch { return res.status(503).json({error:'Telegram request failed'}); }
}
function offer(req,res) {
  res.setHeader('Cache-Control','no-store');
  if (req.method !== 'GET') return res.status(405).json({error:'Method not allowed'});
  return res.status(200).json(enabled() ? {enabled:true,startUrl:'https://t.me/' + process.env.TELEGRAM_BOT_USERNAME + '?start=peptidelab10'} : {enabled:false});
}
function verify(req,res) {
  res.setHeader('Cache-Control','no-store');
  if (req.method !== 'POST') return res.status(405).json({error:'Method not allowed'});
  return res.status(200).json({valid:valid(req.body?.code)});
}
module.exports = {configured,enabled,issue,valid,isMember,handleUpdate,webhook,offer,verify,telegram};
