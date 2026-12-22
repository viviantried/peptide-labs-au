(function () {
  'use strict';
  let token = null;
  let selected = null;
  let selectedSize = null;
  let loading = false;
  const unavailable = new Set();
  const products = {
    3: { id:'PL-020', name:'BAC Water 3mL', image:'/images/bac-water-3ml.png', price:10 },
    10: { id:'PL-014', name:'BAC Water 10mL', image:'/images/bac-water.jpg', price:19 }
  };
  let trigger = null;
  const picker = document.createElement('dialog');
  picker.className = 'holiday-gift-dialog';
  picker.setAttribute('aria-labelledby','holidayPickerTitle');
  picker.innerHTML = '<button type="button" class="holiday-gift-close" aria-label="Close">×</button><p class="holiday-gift-kicker">PeptideLab holiday gift</p><h2 id="holidayPickerTitle">Pick a gift box</h2><p>Choose one of six boxes to reveal your free BAC Water.</p><div class="holiday-gift-grid"></div><p class="holiday-gift-note">One gift per order. A$50 minimum after discounts, excluding shipping.</p>';
  const reveal = document.createElement('dialog');
  reveal.className = 'holiday-gift-dialog holiday-gift-reveal';
  reveal.setAttribute('aria-labelledby','holidayRevealTitle');
  reveal.innerHTML = '<button type="button" class="holiday-gift-close" aria-label="Close">×</button><p class="holiday-gift-kicker">PeptideLab holiday gift</p><h2 id="holidayRevealTitle">Your free gift</h2><img class="holiday-gift-photo" alt=""><div class="holiday-gift-product"><strong class="holiday-gift-name"></strong><div><b>FREE</b> <s class="holiday-gift-price"></s></div></div><button type="button" class="holiday-gift-claim">Claim</button><p class="holiday-gift-message" role="status" aria-live="polite"></p><p class="holiday-gift-note">A$50 minimum spend to claim this gift.</p>';
  document.body.append(picker,reveal);
  const grid = picker.querySelector('.holiday-gift-grid');
  const claim = reveal.querySelector('.holiday-gift-claim');
  const message = reveal.querySelector('.holiday-gift-message');
  function baseQuote() {
    return cart.length ? CheckoutPricing.calculate(cart,'AU','au-std',null,false) : null;
  }
  function available(size) {
    const product = products[size];
    return !!product && restocking[product.id] !== true && getStock(product.id) > getReservedQty(product.id);
  }
  function eligible() {
    const quote = baseQuote();
    return !!quote?.giftEligible && (available(3) || available(10));
  }
  function syncHolidayGift() {
    if (holidayGiftSize && (!baseQuote()?.giftEligible || !available(holidayGiftSize))) { holidayGiftSize = null; holidayGiftSelection = null; }
    if (appliedPromo && cart.length && CheckoutPricing.calculate(cart,'AU','au-std',null,false,holidayGiftSize).promotionExclusive) {
      appliedPromo = null;
      const msg = document.getElementById('coPromoMsg');
      if (msg) { msg.textContent = 'Discount code removed because the holiday offer is active.'; msg.style.display = ''; }
    }
  }
  function renderHolidayGiftControl() {
    const control = document.getElementById('holidayGiftControl');
    if (!control) return;
    control.hidden = !eligible();
    control.replaceChildren();
    if (control.hidden) return;
    const label = document.createElement('strong');
    label.textContent = holidayGiftSize ? 'Free ' + products[holidayGiftSize].name : 'Your free holiday gift is unlocked';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = holidayGiftSize ? 'View gift' : 'Choose a gift box';
    button.addEventListener('click',open);
    control.append(label,button);
    if (holidayGiftSize) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove gift';
      remove.addEventListener('click',() => { holidayGiftSize = null; holidayGiftSelection = null; renderCart(); });
      control.append(remove);
    }
  }
  function showReveal() {
    const product = products[selectedSize];
    if (!product) return;
    const photo = reveal.querySelector('.holiday-gift-photo');
    photo.src = product.image;
    photo.alt = 'PeptideLab ' + product.name;
    reveal.querySelector('.holiday-gift-name').textContent = product.name;
    reveal.querySelector('.holiday-gift-price').textContent = 'A$' + product.price.toFixed(2);
    const claimed = holidayGiftSize === selectedSize && holidayGiftSelection?.index === selected;
    claim.disabled = claimed || !eligible() || !available(selectedSize);
    claim.textContent = claimed ? 'Claimed' : 'Claim';
    message.textContent = claimed ? 'Your free gift has been added to your cart.' : '';
    if (picker.open) picker.close();
    reveal.showModal();
  }
  function boxArt(index) {
    const id = 'gift-wrap-' + index;
    return '<svg viewBox="0 0 96 76" aria-hidden="true" focusable="false">' +
      '<defs>' +
      '<linearGradient id="' + id + '-front" x2="0.8" y2="1"><stop stop-color="#526b88"/><stop offset="1" stop-color="#344c69"/></linearGradient>' +
      '<linearGradient id="' + id + '-top" x2="0.8" y2="1"><stop stop-color="#a4b7cb"/><stop offset="1" stop-color="#748da9"/></linearGradient>' +
      '<linearGradient id="' + id + '-ribbon" x2="1" y2="1"><stop stop-color="#f6f8fb"/><stop offset="1" stop-color="#c4d1df"/></linearGradient>' +
      '</defs>' +
      '<ellipse cx="48" cy="69" rx="34" ry="4" fill="#26354b" opacity=".13"/>' +
      '<path d="M15 32 49 43 49 66 15 55Z" fill="url(#' + id + '-front)"/>' +
      '<path d="M49 43 81 31 81 54 49 66Z" fill="#293e59"/>' +
      '<path d="M15 32 47 20 81 31 49 43Z" fill="url(#' + id + '-top)"/>' +
      '<path d="M29 36.5 36 39 36 62 29 59.5Z" fill="#c4d1df"/>' +
      '<path d="M61 38.5 68 36 68 59 61 61.5Z" fill="#9aafc4"/>' +
      '<path d="M29 36.5 36 39 68 27 61 24.5Z M29 26 36 23.5 70 34.5 63 37Z" fill="url(#' + id + '-ribbon)"/>' +
      '<path d="M13 29 47 17 83 29 49 42Z" fill="url(#' + id + '-top)" stroke="#627c99" stroke-width=".7" stroke-linejoin="round"/>' +
      '<path d="M13 29 49 42 49 47 13 34Z" fill="#526b88"/>' +
      '<path d="M49 42 83 29 83 34 49 47Z" fill="#344c69"/>' +
      '<path d="M27 34 34 36.5 34 41.5 27 39Z M62 37 69 34.5 69 39.5 62 42Z" fill="#c4d1df"/>' +
      '<path d="M27 34 34 36.5 68 24 61 21.5Z M28 23.5 35 21 71 33 64 35.5Z" fill="url(#' + id + '-ribbon)"/>' +
      '<path d="M47 28 C38 28 32 23 35 19 C38 15 44 20 48 27 C51 19 59 15 62 19 C66 24 55 29 48 28Z" fill="#dbe4ed" stroke="#9aafc4" stroke-width="1"/>' +
      '<path d="M47 28 39 32 44 32 48 29 54 33 58 32 50 27Z" fill="#b8c9d9"/>' +
      '<ellipse cx="48" cy="27" rx="3" ry="2.5" fill="#eef3f8"/></svg>';
  }
  const pickerNote = picker.querySelector('.holiday-gift-note');
  function updateBoxes() {
    grid.querySelectorAll('button').forEach((button,index) => {
      button.disabled = loading || !token || unavailable.has(index);
    });
  }
  async function pick(index) {
    if (loading || !token || !eligible()) return;
    loading = true; updateBoxes();
    try {
      const response = await fetch('/api/public?route=holiday-gift', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,index})});
      if (!response.ok) throw new Error('Please close and reopen the gift picker.');
      const data = await response.json();
      if (!products[data.size]) throw new Error('Gift unavailable.');
      if (!available(data.size)) {
        unavailable.add(index);
        pickerNote.textContent = 'That gift is unavailable. Please choose another box.';
        return;
      }
      selected = index; selectedSize = data.size;
      showReveal();
    } catch (error) {
      token = null;
      pickerNote.textContent = error.message;
    } finally { loading = false; updateBoxes(); }
  }
  for (let index = 0; index < 6; index++) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'holiday-gift-box';
    button.innerHTML = boxArt(index) + '<span>Box ' + (index + 1) + '</span>';
    button.addEventListener('click',() => pick(index));
    grid.append(button);
  }
  async function open() {
    if (!eligible() || picker.open || reveal.open) return;
    trigger = document.activeElement;
    holidayGiftPrompted = true;
    if (selected !== null && available(selectedSize)) { showReveal(); return; }
    selected = null; selectedSize = null;
    picker.showModal();
    if (!token) {
      loading = true; updateBoxes();
      try {
        const response = await fetch('/api/public?route=holiday-gift', {cache:'no-store'});
        if (!response.ok) throw new Error('Holiday gifts are temporarily unavailable. Please try again.');
        token = (await response.json()).token;
        unavailable.clear();
        pickerNote.textContent = 'One gift per order. A$50 minimum after discounts, excluding shipping.';
      } catch (error) { pickerNote.textContent = error.message; }
      finally { loading = false; updateBoxes(); }
    } else updateBoxes();
  }
  claim.addEventListener('click',() => {
    if (!eligible() || !available(selectedSize) || selected === null || !token) return;
    holidayGiftSize = selectedSize;
    holidayGiftSelection = {token,index:selected};
    syncHolidayGift();
    renderCart();
    claim.disabled = true;
    claim.textContent = 'Claimed';
    message.textContent = 'Your free gift has been added to your cart.';
  });
  for (const dialog of [picker,reveal]) {
    dialog.querySelector('.holiday-gift-close').addEventListener('click',() => dialog.close());
    dialog.addEventListener('click',event => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener('close',() => { if (!picker.open && !reveal.open && trigger?.isConnected) trigger.focus(); });
  }
  window.syncHolidayGift = syncHolidayGift;
  window.renderHolidayGiftControl = renderHolidayGiftControl;
  window.maybeOfferHolidayGift = () => {
    if (!holidayGiftPrompted && !holidayGiftSize && eligible()) setTimeout(() => {
      if (document.getElementById('page-cart')?.classList.contains('active') && !document.querySelector('dialog[open]')) open();
    },0);
  };
})();
