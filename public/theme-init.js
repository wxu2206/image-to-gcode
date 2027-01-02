(() => {
  const key = 'image-to-gcode.theme';
  const system = matchMedia('(prefers-color-scheme: dark)');
  function apply() {
    let saved;
    try { saved = localStorage.getItem(key); } catch { /* Use the system theme. */ }
    const next = saved === 'light' || saved === 'dark' ? saved : system.matches ? 'dark' : 'light';
    if (document.documentElement.dataset.theme === next) return;
    document.documentElement.dataset.theme = next;
    window.dispatchEvent(new Event('app-theme-change'));
  }
  apply();
  system.addEventListener('change', apply);
  window.addEventListener('storage', (event) => { if (event.key === key || event.key === null) apply(); });
})();
