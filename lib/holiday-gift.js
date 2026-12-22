const crypto = require('crypto');
const LIFETIME = 24 * 60 * 60 * 1000;
function key() {
  const secret = process.env.HOLIDAY_GIFT_SECRET || process.env.CONFIRM_SECRET || process.env.RESEND_API_KEY || process.env.resend_api_key;
  if (!secret) throw new Error('GIFT_NOT_CONFIGURED');
  return crypto.createHash('sha256').update('peptidelab-holiday-gift-v1:' + secret).digest();
}
function issue() {
  const sizes = [3,3,3,10,10,10];
  for (let i = sizes.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [sizes[i],sizes[j]] = [sizes[j],sizes[i]];
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm',key(),iv);
  const data = Buffer.concat([cipher.update(JSON.stringify({sizes,expires:Date.now()+LIFETIME})),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64url');
}
function resolve(selection) {
  if (selection == null) return null;
  if (typeof selection.token !== 'string' || selection.token.length > 512 || !Number.isInteger(selection.index) || selection.index < 0 || selection.index > 5) throw new Error('INVALID_GIFT');
  try {
    const data = Buffer.from(selection.token,'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm',key(),data.subarray(0,12));
    decipher.setAuthTag(data.subarray(12,28));
    const decoded = JSON.parse(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString('utf8'));
    if (decoded.expires < Date.now() || ![3,10].includes(decoded.sizes[selection.index])) throw new Error();
    return decoded.sizes[selection.index];
  } catch { throw new Error('INVALID_GIFT'); }
}
module.exports = { issue, resolve };
