(() => {
  const timer = document.querySelector('[data-new-year-countdown]');
  if (!timer) return;
  const deadline = Date.parse(timer.dataset.deadline);
  if (!Number.isFinite(deadline)) { timer.hidden = true; return; }
  let interval;
  function update() {
    const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    if (!remaining) {
      timer.hidden = true;
      if (interval) clearInterval(interval);
      return;
    }
    const units = {
      days: Math.floor(remaining / 86400),
      hours: Math.floor(remaining / 3600) % 24,
      minutes: Math.floor(remaining / 60) % 60,
      seconds: remaining % 60
    };
    for (const [unit, value] of Object.entries(units)) {
      const element = timer.querySelector('[data-countdown-unit="' + unit + '"]');
      if (element) element.textContent = String(value).padStart(2, '0');
    }
  }
  update();
  if (!timer.hidden) interval = setInterval(update, 1000);
  document.addEventListener('visibilitychange', update);
})();
