(async () => {
  const links = document.querySelectorAll('[data-telegram-claim]');
  if (!links.length) return;
  try {
    const response = await fetch('/api/telegram-offer',{cache:'no-store'});
    const data = await response.json();
    if (!response.ok || !data.enabled || !/^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}\?start=peptidelab10$/.test(data.startUrl || '')) return;
    links.forEach(link => { link.href=data.startUrl; link.hidden=false; });
    document.querySelectorAll('[data-telegram-instructions]').forEach(note=>{note.hidden=false;});
  } catch {}
})();
