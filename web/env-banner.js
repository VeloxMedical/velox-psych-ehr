/* Marks the staging site so no one mistakes it for production or enters real patients there.
   /healthz reports env=staging only on the staging app. CSSOM styles are allowed by the CSP. */
(async () => {
  try {
    const h = await (await fetch('/healthz', { cache: 'no-store' })).json();
    if (h.env !== 'staging') return;
    const go = () => {
      const bar = document.createElement('div');
      bar.style.cssText = 'position:fixed;inset:0 0 auto 0;height:5px;background:#d9480f;z-index:2147483647;pointer-events:none';
      const tag = document.createElement('div');
      tag.setAttribute('role', 'status');
      tag.textContent = 'STAGING · demo data only · ' + String(h.version || '').slice(0, 7);
      tag.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;pointer-events:none;background:#d9480f;color:#fff;font:600 12px/1.2 system-ui,sans-serif;letter-spacing:.04em;padding:6px 10px;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.25);opacity:.92';
      document.body.append(bar, tag);
      if (!document.title.startsWith('[STAGING]')) document.title = '[STAGING] ' + document.title;
    };
    document.body ? go() : addEventListener('DOMContentLoaded', go);
  } catch { /* banner is best-effort */ }
})();
