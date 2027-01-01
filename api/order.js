// Vercel serverless function — POST /api/order
// CommonJS — no vercel.json or package.json required

const crypto       = require('crypto');
const fs           = require('fs');
const path         = require('path');
const tracker      = require('../lib/tracker');
const commas = require('../lib/commas');
const PREVIEW_TEST = process.env.VERCEL_ENV === 'preview' && process.env.TRACKER_TEST_MODE === 'true';
const BSB          = process.env.BSB_NUMBER      || process.env.bsb_number;
const ACCOUNT      = process.env.ACCOUNT_NUMBER  || process.env.account_number;
const PAYID_VALUE  = process.env.PAYID_VALUE     || process.env.payid_value;
const PAYID_TYPE   = process.env.PAYID_TYPE      || process.env.payid_type || 'PayID';
const RESEND_KEY   = process.env.RESEND_API_KEY  || process.env.resend_api_key;
const CONFIRM_SECRET = process.env.CONFIRM_SECRET || process.env.confirm_secret || RESEND_KEY;
const ACCOUNT_NAME   = process.env.BANK_ACCOUNT_NAME || 'Australian Peptide Labs Store';
const OWNER_EMAIL    = 'support@aupeptidelab.com';
const ORDER_ALERT_EMAIL = 'viviantriedk@gmail.com';
const FROM_EMAIL     = 'orders@aupeptidelab.com';
const SITE_URL       = 'https://www.aupeptidelab.com';
const AIRTABLE_TOKEN    = process.env.AIRTABLE_TOKEN    || process.env.airtable_token;
const AIRTABLE_BASE     = 'appwbIeYvWxx7R9Y8';
const RESEND_AUDIENCE   = process.env.RESEND_AUDIENCE_ID || process.env.resend_audience_id;
const pricing = require('../checkout-pricing');
const telegramDiscount = require('../lib/telegram-discount');
const holidayGift = require('../lib/holiday-gift');
const PRODUCT_CATALOG = pricing.PRODUCT_MAP;
const PROMO_CODES = {
  WELCOME: { type:'percent', value:10 },
  FIRST: { type:'percent', value:10 },
  VIVIAN: { type:'percent', value:10 },
  TIKTOK: { type:'percent', value:10 },
  INSTA:  { type:'percent', value:10 },
  REORDER: { type:'percent', value:15 },
};
const FREE_SHIP_THRESHOLD = 200;
const MIX_BUNDLE_ID = 'PL-MIX-10';
const SUPPORTED_COUNTRIES = new Set([
  'AU','NZ','US','GB','CA','DE','FR','JP','SG','HK','IE','IT','ES','NL','SE','NO','DK','FI','CH','AT','BE','PT','PL','GR','CZ','RO','HU','SK','HR','BG','LT','LV','EE','MT','CY','LU','SI','KR','TW','MY','TH','PH','ID','VN','IN','AE','SA','IL','ZA','MX','BR','AR','CL','CO',
]);
const SHIPPING_ZONES = {
  AU: [
    { id:'au-std', kind:'standard', price:10, label:'Standard — Australia Post (3–7 business days)' },
    { id:'au-exp', kind:'express',  price:15, label:'Express — Australia Post Express (1–3 business days)' },
  ],
  NZ: [
    { id:'nz-std', kind:'standard', price:15, label:'Standard — Aust. Post International (6–12 business days)' },
    { id:'nz-exp', kind:'express',  price:28, label:'Express — Australia Post International Express (2–5 business days)' },
  ],
  INTL: [
    { id:'int-std', kind:'standard', price:20, label:'Standard — Aust. Post International (7–21 business days)' },
    { id:'int-exp', kind:'express',  price:40, label:'Express — Australia Post International Express (3–12 business days)' },
  ],
};

function shippingZone(country) {
  if (!SUPPORTED_COUNTRIES.has(country)) throw new Error('Unsupported shipping country');
  return country === 'AU' ? 'AU' : country === 'NZ' ? 'NZ' : 'INTL';
}

function resolveShippingMethod(country, rawMethod) {
  const methods = SHIPPING_ZONES[shippingZone(country)];
  const requested = String(rawMethod || 'Standard').trim();
  const method = methods.find(option =>
    requested === option.id || requested === option.kind || requested === option.label
    || requested.toLowerCase() === option.kind);
  if (!method) throw new Error('Invalid shipping method');
  return method;
}

function bundleSelection(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 10) throw new Error('Invalid bundle');
  const selections = raw.map(selection => {
    const product = PRODUCT_CATALOG[selection.id];
    const qty = Number(selection.qty);
    if (!product || ['PL-014', 'PL-015', 'PL-016', 'PL-017', 'PL-018', 'PL-019', 'PL-020'].includes(selection.id) || !Number.isInteger(qty) || qty < 1 || qty > 10) throw new Error('Invalid bundle');
    return { id:selection.id, name:product.name, size:product.size, price:product.price, qty };
  });
  if (selections.reduce((sum, item) => sum + item.qty, 0) !== 10 || new Set(selections.map(item => item.id)).size !== selections.length) throw new Error('Invalid bundle');
  return selections;
}

function paymentDetails() {
  return [
    { label:'Account Name', value:ACCOUNT_NAME },
    { label:'BSB', value:BSB },
    { label:'Account No.', value:ACCOUNT },
  ].filter(field => field.value);
}

function structuredPaymentDetails() {
  return {
    bank: BSB && ACCOUNT ? {
      accountName: ACCOUNT_NAME,
      bsb: BSB,
      accountNumber: ACCOUNT,
    } : null,
    payid: PAYID_VALUE ? {
      value: PAYID_VALUE,
      type: PAYID_TYPE,
      accountName: ACCOUNT_NAME,
    } : null,
    preferredMethod: PAYID_VALUE ? 'payid' : 'bank',
  };
}

async function addToAudience(email, firstName, lastName) {
  if (PREVIEW_TEST) return;
  if (!RESEND_KEY || !RESEND_AUDIENCE) return;
  try {
    await fetch(`https://api.resend.com/audiences/${RESEND_AUDIENCE}/contacts`, {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
      headers: { 'Authorization': `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, first_name: firstName, last_name: lastName, unsubscribed: false }),
    });
  } catch (err) {
    console.error('Resend audience error:', err.message);
  }
}

async function logToAirtable(order) {
  if (PREVIEW_TEST) return;
  if (!AIRTABLE_TOKEN) return;
  try {
    const response = await fetch(`https://api.airtable.com/v0/${AIRTABLE_BASE}/Orders`, {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
      headers: { 'Authorization': `Bearer ${AIRTABLE_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ records: [{ fields: order }] }),
    });
    if (!response.ok) throw new Error(`Airtable ${response.status}`);
  } catch (err) {
    console.error('Airtable log error:', err.message);
  }
}

function makeConfirmToken(order, email, amt) {
  return crypto.createHmac('sha256', CONFIRM_SECRET)
    .update(`${order}:${email}:${amt}`)
    .digest('hex')
    .slice(0, 20);
}

function generateOrderId() {
  return `PL-${crypto.randomInt(10_000, 100_000)}`;
}

function validateAvailability(rawItems) {
  const inventory = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'inventory.json'), 'utf8'));
  const required = {};
  for (const item of rawItems) {
    const contents = item.id === MIX_BUNDLE_ID ? bundleSelection(item.selections) : [{ id:item.id, qty:Number(item.qty) }];
    for (const part of contents) {
      const sku = ['PL-016','PL-017'].includes(part.id) ? 'PL-SYR' : part.id;
      const units = part.id === 'PL-016' ? 10 : part.id === 'PL-017' ? 30 : 1;
      required[sku] = (required[sku] || 0) + part.qty * units;
    }
  }
  for (const [id, qty] of Object.entries(required)) {
    const entry = inventory[id];
    const stock = typeof entry === 'number' ? entry : entry?.stock;
    const restocking = typeof entry === 'object' && entry?.restocking === true;
    if ((!PRODUCT_CATALOG[id] && id !== 'PL-SYR') || !Number.isInteger(qty) || qty < 1 || !Number.isInteger(stock) || qty > stock || restocking) throw new Error('An item in your cart is currently unavailable');
  }
}

function calculateOrder(rawItems, country, shippingMethod, promoCode, shippingProtection = false, giftSize = null) {
  const method = resolveShippingMethod(country, shippingMethod);
  const code = String(promoCode || '').trim().toUpperCase();
  const telegramCode = code.startsWith('TG-');
  if (telegramCode && !telegramDiscount.valid(code)) throw new Error('INVALID_TELEGRAM_CODE');
  return pricing.calculate(rawItems, country, method.id, promoCode, shippingProtection, giftSize, telegramCode);
}

async function sendEmail(to, subject, html, orderName, role) {
  if (PREVIEW_TEST) throw new Error('Email delivery disabled for preview testing');
  if (!RESEND_KEY) throw new Error('Email service is not configured');
  const payload = JSON.stringify({
    from: `PeptideLab <${FROM_EMAIL}>`, reply_to: OWNER_EMAIL, to, subject, html,
    tags: [{ name:'order', value:orderName }, { name:'role', value:role }],
  });
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method:'POST',
        signal: AbortSignal.timeout(5000),
        headers: {
          Authorization:`Bearer ${RESEND_KEY}`,
          'Content-Type':'application/json',
          'Idempotency-Key':`${role}/${orderName}`,
        },
        body:payload,
      });
      const body = await response.json().catch(() => ({}));
      if (response.ok && body.id) {
        console.info('Order email accepted', JSON.stringify({ orderName, role, emailId:body.id }));
        return body.id;
      }
      lastError = new Error(`Resend ${response.status}: ${body.message || body.name || 'No email ID returned'}`);
      if (response.status < 500 && response.status !== 429) break;
    } catch (error) {
      lastError = error;
    }
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
  }
  throw lastError;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!tracker.enabled() && (!CONFIRM_SECRET || !RESEND_KEY)) return res.status(500).json({ error: 'Order email service unavailable' });
  if (req.body?.paymentMethod !== 'commas' && (!BSB || !ACCOUNT)) return res.status(500).json({ error: 'Payment details unavailable' });

  const {
    email, firstName, lastName,
    address1, address2, suburb, state, postcode, country, phone,
    items: rawItems, promoCode, shippingMethod: requestedShippingMethod, shippingProtection, marketingConsent,
  } = req.body || {};

  if (!email || !firstName || !lastName || !address1 || !suburb || !postcode || !Array.isArray(rawItems) || !rawItems.length || rawItems.length > 50) {
    return res.status(400).json({ error: 'Missing required fields' });
  }
  if ([email,firstName,lastName,address1,address2,suburb,state,postcode,country,phone,requestedShippingMethod,promoCode].some(value => value != null && (typeof value !== 'string' || value.length > 500)) || (shippingProtection != null && typeof shippingProtection !== 'boolean')) return res.status(400).json({error:'Invalid customer details'});
  if (!/^\S+@\S+\.\S+$/.test(String(email)) || !SUPPORTED_COUNTRIES.has(country)) {
    return res.status(400).json({ error: 'Invalid customer details' });
  }
  const isCard = req.body.paymentMethod === 'commas';
  if(isCard) return res.status(409).json({error:'Please refresh the store and select card payment again to use the verified AUD checkout.'});
  const paymentMethod = isCard ? 'commas' : country === 'AU' ? 'aud' : 'intl';
  const paymentLabel = isCard ? 'Commas card payment' : paymentMethod === 'intl'
    ? 'International Transfer via Wise / Revolut'
    : 'Australian Bank Transfer';
  const paymentFields = paymentDetails();
  const paymentMethodDetails = structuredPaymentDetails();
  const internationalPaymentNote = paymentMethod === 'intl'
    ? '<div style="margin-top:14px;padding:10px 12px;background:#e0f2fe;border-radius:6px;font-size:13px;color:#075985">Use your own Wise, Revolut or similar transfer service. Convert to AUD, choose a local Australian bank transfer, and ensure the exact AUD total arrives. Do not use SWIFT. Transfer availability depends on your provider and country.</div>'
    : '';
  const paymentRowsHtml = paymentFields.map(field => `
        <tr><td style="padding:6px 0;color:#555;font-size:14px;width:44%">${field.label}</td><td style="padding:6px 0;font-weight:700;font-size:14px">${field.value}</td></tr>`).join('');

  let calculated;
  try {
    calculated = calculateOrder(rawItems, country, requestedShippingMethod, promoCode, shippingProtection, holidayGift.resolve(req.body.giftSelection));
    if (!tracker.enabled()) validateAvailability(calculated.items);
    if (req.body.expectedTotalCents != null && req.body.expectedTotalCents !== calculated.amountCents) return res.status(409).json({error:'Your order total has changed. Refresh checkout and review the total.'});
  } catch (error) {
    if (error.message === 'INVALID_TELEGRAM_CODE') return res.status(400).json({error:'This Telegram code is invalid or expired.'});
    return res.status(400).json({ error: 'Invalid cart' });
  }
  const { items, subtotal, shipping, discount, total, mbDiscount, promoDiscount, shippingMethod, shippingProtection:hasShippingProtection, shippingProtectionPrice } = calculated;

  let orderName = generateOrderId();
  if (tracker.enabled()) {
    const checkoutKey = req.body.checkoutKey || crypto.randomUUID();
    if (typeof checkoutKey !== 'string' || !/^[a-zA-Z0-9-]{20,100}$/.test(checkoutKey)) return res.status(400).json({error:'Invalid checkout reference'});
    const details = { email,firstName,lastName,address1,address2:address2 || '',suburb,state:state || '',postcode,country,phone:phone || '',items,subtotal,shipping,discount,total,promoCode:calculated.appliedPromoCode,shippingMethod:shippingMethod || 'Standard',shippingProtection:hasShippingProtection,shippingProtectionPrice,paymentMethod,paymentLabel };
    try {
      let saved;
      for (let attempt = 0; ; attempt++) {
        try {
          saved = await tracker.create(orderName,checkoutKey,details,items);
          break;
        } catch (error) {
          // The database rejects duplicate numbers atomically, before reserving stock.
          if (error.code !== '23505' || error.constraint !== 'pl_orders_pkey' || attempt >= 9) throw error;
          orderName = generateOrderId();
        }
      }
      orderName = saved.id;
      if(isCard) {
        if(['expired','cancelled'].includes(saved.status)) return res.status(409).json({error:'This order is no longer payable.'});
        try {return res.status(200).json(await commas.begin(orderName));}
        catch {return res.status(503).json({error:'We could not prepare card payment. Please keep your cart and contact support with reference '+orderName+'. Do not create another payment.'});}
      }
      if (saved.replayed) {
        if (['expired','cancelled'].includes(saved.status)) return res.status(409).json({error:'This order has expired or been cancelled. Refresh checkout to place a new order.'});
        return res.status(200).json({orderName,total:saved.details.total,paymentMethod,paymentLabel,paymentFields,paymentDetails:paymentMethodDetails,bsb:BSB,acct:ACCOUNT,customerEmailAccepted:saved.emails.customer==='accepted',storeAlertAccepted:saved.emails.owner==='accepted',orderSaved:true});
      }
    } catch (error) {
      console.error('Order save failed',error.message.includes('OUT_OF_STOCK')?'out_of_stock':'database_or_request_error');
      if (error.message.includes('OUT_OF_STOCK')) return res.status(409).json({error:'An item is no longer available in the requested quantity. Please update your cart.'});
      if (error.message.includes('IDEMPOTENCY_CONFLICT')) return res.status(409).json({error:'This checkout reference was already used. Refresh checkout before trying again.'});
      return res.status(503).json({error:'We could not save your order. Please retry. Do not transfer payment until an order reference is shown.'});
    }
  }

  const paymentWindowHours = 24;
  const deadline = new Date(Date.now() + paymentWindowHours * 60 * 60 * 1000);
  const deadlineStr = deadline.toLocaleString('en-AU', {
    timeZone: 'Australia/Sydney',
    weekday: 'long', month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });

  const reorderData = encodeURIComponent(Buffer.from(JSON.stringify(items.map(i => ({ id: i.id, qty: i.qty, ...(i.selections ? { selections:i.selections.map(s => ({ id:s.id, qty:s.qty })) } : {}) })))).toString('base64'));

  const totalQty = items.filter(i => i.id !== MIX_BUNDLE_ID).reduce((s, i) => s + i.qty, 0);
  const bundleTier = totalQty >= 5 ? '5+ item bundle — 10% off'
    : totalQty >= 3 ? '3+ item bundle — 5% off'
    : totalQty >= 2 ? '2 item bundle — 3% off'
    : null;
  const mbD    = Number(mbDiscount)    || 0;
  const promoD = Number(promoDiscount) || 0;
  const gotFreeShipping = Number(shipping) === 0 && calculated.shippingEligible;
  const subItems = (items || []).filter(i => i.subscription);

  const orderRecord = {
    'Name':orderName,
    'Customer':`${firstName} ${lastName}`,
    'Email':email,
    'Phone':phone || '',
    'Address':`${address1}${address2 ? ', ' + address2 : ''}, ${suburb} ${state || ''} ${postcode}, ${country}`,
    'Items':items.map(i => `${i.name}${i.size ? ` (${i.size})` : ''}${i.gift ? ' [FREE GIFT]' : ''}${i.subscription ? ' [MONTHLY SUB]' : ''} x${i.qty} — A$${(i.price * i.qty).toFixed(2)}${i.selections ? ` [${i.selections.map(s => `${s.name} (${s.size}) x${s.qty}`).join(', ')}]` : ''}`).join('\n'),
    'Subtotal':Number(subtotal),
    'Bundle Tier':bundleTier || 'None',
    'Bundle Discount':mbD,
    'Promo Code':calculated.appliedPromoCode,
    'Promo Discount':promoD,
    'Discount':Number(discount) || 0,
    'Free Standard Shipping':gotFreeShipping ? 'Yes' : 'No',
    'Shipping':Number(shipping),
    'Total':Number(total),
    'Subscriptions':subItems.length > 0 ? subItems.map(i => `${i.name}${i.size ? ` (${i.size})` : ''} x${i.qty}`).join(', ') : 'None',
    'Payment Method':paymentLabel || paymentMethod,
    'Status':'Pending Payment',
    'Date':new Date().toISOString(),
  };
  const intelRows = [
    bundleTier && mbD > 0
      ? `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #ede9fe;font-size:13px"><span style="color:#555">Bundle</span><span style="font-weight:700;color:#7c3aed">${bundleTier} · −A$${mbD.toFixed(2)}</span></div>`
      : null,
    gotFreeShipping
      ? `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #ede9fe;font-size:13px"><span style="color:#555">Free Standard Shipping</span><span style="font-weight:700;color:#16a34a">Applied — product spend over A$200 after discounts</span></div>`
      : `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #ede9fe;font-size:13px"><span style="color:#555">Free Standard Shipping</span><span style="color:#aaa">${calculated.shippingEligible ? 'Eligible; express upgrade selected' : `Not yet (A$${Number(subtotal).toFixed(2)} order)`}</span></div>`,
    promoCode && promoD > 0
      ? `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #ede9fe;font-size:13px"><span style="color:#555">Promo Code</span><span style="font-weight:700;color:#dc2626">${promoCode} · −A$${promoD.toFixed(2)}</span></div>`
      : promoCode
        ? `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #ede9fe;font-size:13px"><span style="color:#555">Promo Code</span><span style="font-weight:700;color:#dc2626">${promoCode}</span></div>`
        : null,
    subItems.length > 0
      ? `<div style="padding:6px 0;font-size:13px"><span style="color:#555">Monthly Subscriptions</span><div style="margin-top:4px">${subItems.map(i => `<div style="font-weight:700;color:#6366f1;margin-left:8px">· ${i.name}${i.size ? ` (${i.size})` : ''} × ${i.qty}</div>`).join('')}</div></div>`
      : `<div style="display:flex;justify-content:space-between;padding:6px 0;font-size:13px"><span style="color:#555">Subscription</span><span style="color:#aaa">None — one-time purchase</span></div>`,
  ].filter(Boolean).join('');

  const intelBox = `
    <div style="background:#f8f4ff;border:1px solid #ddd6fe;border-radius:8px;padding:14px 16px;margin-bottom:20px">
      <div style="font-size:10px;font-weight:700;color:#7c3aed;text-transform:uppercase;letter-spacing:1px;margin-bottom:10px">Order Details</div>
      ${intelRows}
    </div>`;

  const itemsHtml = items.map(i => `
    <tr>
      <td style="padding:8px 0;border-bottom:1px solid #f0f0f0;font-size:14px">${i.name}${i.size ? ` — ${i.size}` : ''}${i.selections ? `<div style="font-size:12px;color:#555;margin-top:4px">${i.selections.map(s => `${s.name} (${s.size}) × ${s.qty}`).join(', ')}</div>` : ''}${i.subscription ? ' <span style="display:inline-block;background:#6366f1;color:#fff;font-size:10px;font-weight:700;padding:1px 6px;border-radius:3px;margin-left:6px;vertical-align:middle">MONTHLY</span>' : ''}</td>
      <td style="padding:8px 0;border-bottom:1px solid #f0f0f0;text-align:center;color:#666;font-size:14px">x${i.qty}</td>
      <td style="padding:8px 0;border-bottom:1px solid #f0f0f0;text-align:right;font-size:14px">A$${(i.price * i.qty).toFixed(2)}</td>
    </tr>`).join('');

  const alreadyPaidHtml = `
    <div style="background:#eff6ff;border:1px solid #93c5fd;border-radius:8px;padding:14px 16px;margin:0 0 24px">
      <div style="font-size:14px;font-weight:700;color:#1e40af;margin-bottom:5px">Already paid? You’re all set.</div>
      <p style="font-size:13px;line-height:1.6;color:#1e3a8a;margin:0">If you sent the exact amount and used your order number as the payment reference, no further action is needed. We manually match cleared bank transfers to orders, so an “awaiting payment” email may arrive in the meantime. Once confirmed, we’ll prepare your order and email your tracking details when the shipping label is created.</p>
    </div>`;

  const reminderEmailHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"/></head>
<body style="margin:0;padding:0;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.1)">
  <div style="background:#000;padding:24px 32px">
    <div style="color:#fff;font-size:20px;font-weight:800;letter-spacing:-0.5px">PeptideLab</div>
    <div style="color:#888;font-size:12px;margin-top:2px">aupeptidelab.com</div>
  </div>
  <div style="padding:32px">
    <div style="display:inline-block;background:#fff8e1;border:2px solid #ffe082;border-radius:50px;padding:8px 20px;margin-bottom:20px">
      <span style="color:#b45309;font-weight:700;font-size:14px">⏰ Payment Reminder</span>
    </div>
    <h1 style="font-size:22px;font-weight:700;color:#111;margin:0 0 8px">Bank transfer awaiting confirmation</h1>
    <p style="color:#666;margin:0 0 24px;font-size:15px">Hi ${firstName}, order <strong>${orderName}</strong> is still awaiting manual payment confirmation. If you haven’t sent the transfer yet, please do so before the deadline to avoid cancellation.</p>
    ${alreadyPaidHtml}
    <div style="background:#f0fdf4;border:2px solid #86efac;border-radius:10px;padding:22px;margin:0 0 24px">
      <h2 style="font-size:16px;font-weight:700;color:#111;margin:0 0 16px">Bank Transfer Details</h2>
      <table style="width:100%;border-collapse:collapse">
        ${paymentRowsHtml}
        <tr><td style="padding:6px 0;color:#555;font-size:14px">Amount</td><td style="padding:6px 0;font-weight:800;font-size:18px;color:#16a34a">A$${Number(total).toFixed(2)}</td></tr>
        <tr><td style="padding:6px 0;color:#555;font-size:14px">Reference</td><td style="padding:6px 0;font-weight:800;font-size:15px;color:#dc2626">${orderName}</td></tr>
      </table>
      ${internationalPaymentNote}
    </div>
    <p style="color:#666;font-size:13px;margin:0">Questions? <a href="mailto:support@aupeptidelab.com" style="color:#111;font-weight:600">support@aupeptidelab.com</a></p>
  </div>
  <div style="background:#f9fafb;padding:16px 32px;border-top:1px solid #e5e7eb;text-align:center">
    <p style="margin:0;font-size:12px;color:#aaa">PeptideLab — For research use only. Not for human consumption.</p>
  </div>
</div>
</body></html>`;

  // ── Send reminder first so we have its ID for the owner confirm-link ──
  let reminderId = '';
  try {
    if (PREVIEW_TEST) throw new Error('Reminder disabled for preview testing');
    const reminderRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
      headers: { 'Authorization': `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: `PeptideLab <${FROM_EMAIL}>`,
        reply_to: OWNER_EMAIL,
        to: email,
        subject: `Reminder: Bank transfer awaiting confirmation — Order ${orderName}`,
        html: reminderEmailHtml,
        scheduled_at: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
      }),
    });
    if (reminderRes.ok) {
      const rj = await reminderRes.json();
      reminderId = rj.id || '';
    }
  } catch (err) {
    console.error('Reminder email error:', err);
  }

  const customerHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"/></head>
<body style="margin:0;padding:0;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.1)">
  <div style="background:#000;padding:24px 32px">
    <div style="color:#fff;font-size:20px;font-weight:800;letter-spacing:-0.5px">PeptideLab</div>
    <div style="color:#888;font-size:12px;margin-top:2px">aupeptidelab.com</div>
  </div>
  <div style="padding:32px">
    <h1 style="font-size:22px;font-weight:700;color:#111;margin:0 0 6px">Order Received — Payment Required</h1>
    <p style="color:#666;margin:0 0 24px;font-size:15px">Hi ${firstName}, thank you for your order. Please complete your bank transfer within 24 hours to confirm it.</p>

    <div style="background:#fff8e1;border:1px solid #ffe082;border-radius:8px;padding:14px 16px;margin:0 0 24px">
      <div style="font-size:13px;font-weight:700;color:#b45309">PAYMENT DUE BY ${deadlineStr.toUpperCase()} (AEST)</div>
      <div style="font-size:13px;color:#92400e;margin-top:4px">Your order will be cancelled if payment is not received in time.</div>
    </div>

    <div style="border:1px solid #e5e7eb;border-radius:8px;padding:16px;margin:0 0 24px;background:#fafafa">
      <div style="font-size:11px;color:#999;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">Order Reference</div>
      <div style="font-size:28px;font-weight:800;color:#111;letter-spacing:-1px">${orderName}</div>
    </div>

    <table style="width:100%;border-collapse:collapse;margin:0 0 8px">${itemsHtml}</table>
    <table style="width:100%;border-collapse:collapse;margin:0 0 28px">
      <tr><td style="padding:6px 0;color:#666;font-size:14px">Subtotal</td><td style="padding:6px 0;text-align:right;font-size:14px">A$${Number(subtotal).toFixed(2)}</td></tr>
      ${Number(discount) > 0 ? `<tr><td style="padding:6px 0;color:#16a34a;font-size:14px">Discount${promoCode ? ` (${promoCode})` : ''}</td><td style="padding:6px 0;text-align:right;font-size:14px;color:#16a34a">−A$${Number(discount).toFixed(2)}</td></tr>` : ''}
      <tr><td style="padding:6px 0;color:#666;font-size:14px">Shipping${shippingMethod ? `<div style="font-size:11px;color:#999;margin-top:2px">${shippingMethod}</div>` : ''}</td><td style="padding:6px 0;text-align:right;font-size:14px">${Number(shipping) === 0 ? 'FREE' : 'A$' + Number(shipping).toFixed(2)}</td></tr>
      ${hasShippingProtection ? `<tr><td style="padding:6px 0;color:#666;font-size:14px">Shipping protection</td><td style="padding:6px 0;text-align:right;font-size:14px">A$${Number(shippingProtectionPrice).toFixed(2)}</td></tr>` : ''}
      <tr><td style="padding:10px 0;font-weight:700;font-size:16px;border-top:2px solid #111">Total Due</td><td style="padding:10px 0;text-align:right;font-weight:800;font-size:18px;color:#111;border-top:2px solid #111">A$${Number(total).toFixed(2)}</td></tr>
    </table>

    <div style="background:#f0fdf4;border:2px solid #86efac;border-radius:10px;padding:22px;margin:0 0 24px">
      <h2 style="font-size:16px;font-weight:700;color:#111;margin:0 0 16px">Bank Transfer Details</h2>
      <table style="width:100%;border-collapse:collapse">
        <tr><td style="padding:6px 0;color:#555;font-size:14px;width:44%">Account Name</td><td style="padding:6px 0;font-weight:700;font-size:14px">${ACCOUNT_NAME}</td></tr>
        <tr><td style="padding:6px 0;color:#555;font-size:14px">BSB</td><td style="padding:6px 0;font-weight:700;font-size:14px">${BSB}</td></tr>
        <tr><td style="padding:6px 0;color:#555;font-size:14px">Account Number</td><td style="padding:6px 0;font-weight:700;font-size:14px">${ACCOUNT}</td></tr>
        <tr><td style="padding:6px 0;color:#555;font-size:14px">Amount</td><td style="padding:6px 0;font-weight:800;font-size:18px;color:#16a34a">A$${Number(total).toFixed(2)}</td></tr>
        <tr><td style="padding:6px 0;color:#555;font-size:14px">Reference</td><td style="padding:6px 0;font-weight:800;font-size:15px;color:#dc2626">${orderName}</td></tr>
      </table>
      <div style="margin-top:14px;padding:10px 12px;background:#dcfce7;border-radius:6px;font-size:13px;color:#166534">Always use <strong>${orderName}</strong> as your payment reference.</div>
      ${internationalPaymentNote}
    </div>

    ${alreadyPaidHtml}

    <p style="color:#666;font-size:13px;margin:0 0 8px">Once your payment clears, your order will be dispatched within 1-2 business days. A <strong>dispatch confirmation email</strong> with your tracking number will be sent when your order ships.</p>
    <div style="margin:0 0 16px;padding:12px 16px;background:#f0f4ff;border:1px solid #c7d2fe;border-radius:8px;font-size:13px;color:#3730a3">
      📦 <strong>To track your order:</strong> Visit <a href="https://www.aupeptidelab.com" style="color:#3730a3">aupeptidelab.com</a> → Track Order, and enter your tracking number from the dispatch email.
    </div>
    <p style="color:#666;font-size:13px;margin:0">Questions? <a href="mailto:support@aupeptidelab.com" style="color:#111;font-weight:600">support@aupeptidelab.com</a></p>
  </div>
  <div style="background:#f9fafb;padding:16px 32px;border-top:1px solid #e5e7eb;text-align:center">
    <p style="margin:0;font-size:12px;color:#aaa">PeptideLab — For research use only. Not for human consumption.</p>
  </div>
</div>
</body></html>`;

  const ownerHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"/></head>
<body style="margin:0;padding:0;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.1)">
  <div style="background:#111;padding:20px 32px">
    <div style="color:#fff;font-size:17px;font-weight:700">New Order — ${orderName}</div>
    <div style="color:#aaa;font-size:13px;margin-top:2px">A$${Number(total).toFixed(2)} — Awaiting Bank Transfer</div>
  </div>
  <div style="padding:28px 32px">
    <div style="margin-bottom:20px">
      <div style="font-size:11px;color:#999;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">Customer</div>
      <div style="font-size:14px;font-weight:700">${firstName} ${lastName}</div>
      <div style="font-size:13px;color:#555">${email}${phone ? ' · ' + phone : ''}</div>
      <div style="font-size:13px;color:#555;margin-top:4px">${address1}${address2 ? ', ' + address2 : ''}, ${suburb} ${state || ''} ${postcode}, ${country}</div>
    </div>

    <div style="font-size:11px;color:#999;text-transform:uppercase;letter-spacing:1px;margin-bottom:10px">Items</div>
    <table style="width:100%;border-collapse:collapse;margin:0 0 20px">${itemsHtml}
      <tr><td style="padding:8px 0;color:#666;font-size:14px">Subtotal</td><td></td><td style="padding:8px 0;text-align:right;font-size:14px">A$${Number(subtotal).toFixed(2)}</td></tr>
      ${mbD > 0 ? `<tr><td style="padding:8px 0;color:#7c3aed;font-size:14px">Bundle discount</td><td></td><td style="padding:8px 0;text-align:right;font-size:14px;color:#7c3aed">−A$${mbD.toFixed(2)}</td></tr>` : ''}
      ${promoD > 0 ? `<tr><td style="padding:8px 0;color:#16a34a;font-size:14px">Promo (${promoCode})</td><td></td><td style="padding:8px 0;text-align:right;font-size:14px;color:#16a34a">−A$${promoD.toFixed(2)}</td></tr>` : ''}
      ${mbD === 0 && promoD === 0 && Number(discount) > 0 ? `<tr><td style="padding:8px 0;color:#16a34a;font-size:14px">Discount${promoCode ? ` (${promoCode})` : ''}</td><td></td><td style="padding:8px 0;text-align:right;font-size:14px;color:#16a34a">−A$${Number(discount).toFixed(2)}</td></tr>` : ''}
      <tr><td style="padding:8px 0;color:#666;font-size:14px">Shipping${shippingMethod ? `<div style="font-size:11px;color:#999;margin-top:2px">${shippingMethod}</div>` : ''}</td><td></td><td style="padding:8px 0;text-align:right;font-size:14px">${Number(shipping) === 0 ? 'FREE' : 'A$' + Number(shipping).toFixed(2)}</td></tr>
      ${hasShippingProtection ? `<tr><td style="padding:8px 0;color:#666;font-size:14px">Shipping protection</td><td></td><td style="padding:8px 0;text-align:right;font-size:14px">A$${Number(shippingProtectionPrice).toFixed(2)}</td></tr>` : ''}
      <tr><td style="padding:12px 0;font-weight:800;font-size:16px;border-top:2px solid #111">TOTAL</td><td style="border-top:2px solid #111"></td><td style="padding:12px 0;text-align:right;font-weight:800;font-size:18px;border-top:2px solid #111">A$${Number(total).toFixed(2)}</td></tr>
    </table>

    ${intelBox}

    <div style="background:#fef9c3;border:1px solid #fde68a;border-radius:8px;padding:14px 16px;margin-bottom:20px">
      <div style="font-size:13px;font-weight:700;color:#92400e">Expires: ${deadlineStr} AEST</div>
      <div style="font-size:13px;color:#78350f;margin-top:4px">Watch for a transfer with reference <strong>${orderName}</strong>. Once payment clears, click below to notify the customer.</div>
    </div>

    <div style="text-align:center">
      <a href="${CONFIRM_SECRET ? `${SITE_URL}/api/confirm-payment?order=${encodeURIComponent(orderName)}&email=${encodeURIComponent(email)}&amt=${encodeURIComponent(total)}&name=${encodeURIComponent(firstName + ' ' + lastName)}&token=${makeConfirmToken(orderName, email, String(total))}&items=${reorderData}${reminderId ? '&reminder_id=' + encodeURIComponent(reminderId) : ''}` : `${SITE_URL}/admin`}"
        style="display:inline-block;background:#16a34a;color:#fff;font-size:15px;font-weight:700;padding:14px 32px;border-radius:8px;text-decoration:none">
        ✓ Confirm Payment Received
      </a>
      <div style="font-size:12px;color:#999;margin-top:8px">Clicking this sends a dispatch confirmation email to the customer.</div>
    </div>
  </div>
</div>
</body></html>`;

  const ownerSubject = `New Order ${orderName} — A$${Number(total).toFixed(2)} (bank transfer pending)`;
  const [customerResult, ownerResult] = await Promise.allSettled([
    sendEmail(email, `Order ${orderName} — Complete Your Bank Transfer`, customerHtml, orderName, 'customer'),
    (async () => {
      try {
        return await sendEmail(ORDER_ALERT_EMAIL, ownerSubject, ownerHtml, orderName, 'owner-direct');
      } catch (error) {
        console.error('Direct owner alert failed; trying support inbox', JSON.stringify({ orderName, reason:error.message }));
        return sendEmail(OWNER_EMAIL, ownerSubject, ownerHtml, orderName, 'owner-forwarding-fallback');
      }
    })(),
  ]);
  const customerEmailAccepted = customerResult.status === 'fulfilled';
  const storeAlertAccepted = ownerResult.status === 'fulfilled';
  if (!customerEmailAccepted) console.error('Customer order email failed', JSON.stringify({ orderName, reason:customerResult.reason?.message }));
  if (!storeAlertAccepted) console.error('Store order alert failed', JSON.stringify({ orderName, reason:ownerResult.reason?.message }));

  if (tracker.enabled()) {
    try { await tracker.setEmails(orderName,{customer:customerEmailAccepted?'accepted':'failed',owner:storeAlertAccepted?'accepted':'failed',customerId:customerResult.value || null,ownerId:ownerResult.value || null,reminderId}); }
    catch { console.error('Email status update failed',orderName); }
  }
  if (marketingConsent) await addToAudience(email, firstName, lastName);
  await logToAirtable(orderRecord);

  return res.status(200).json({ orderName, total, paymentMethod, paymentLabel, paymentFields, paymentDetails:paymentMethodDetails, bsb: BSB, acct: ACCOUNT, customerEmailAccepted, storeAlertAccepted, orderSaved:tracker.enabled() });
};
if (process.env.NODE_ENV === 'test') module.exports._pricing = { calculateOrder, validateAvailability };
