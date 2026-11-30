const f = document.getElementById('f'), m = document.getElementById('msg');
const say = (t, ok) => { m.textContent = t; m.className = 'msg ' + (ok ? 'g' : 'r'); };
fetch('/auth/setup-status').then((r) => (r.ok ? r.json() : null)).then((s) => {
  if (!s) { say('Setup is only used with in-app sign-in.'); f.hidden = true; return; }
  if (!s.needsSetup) { say('An administrator already exists. Go to the sign-in page.', true); f.hidden = true; return; }
  if (!s.tokenConfigured) say('Setup is not enabled yet. Add a SETUP_TOKEN app setting in Azure, restart the app, then reload this page.');
});
f.addEventListener('submit', async (e) => {
  e.preventDefault(); const d = Object.fromEntries(new FormData(f));
  if (d.password !== d.confirm) return say('The two passwords do not match.');
  const r = await fetch('/auth/setup', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'velox' }, body: JSON.stringify({ token: d.token.trim(), name: d.name, cred: d.cred, role: d.role, username: d.username, password: d.password }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return say(j.error || 'Setup failed.');
  say('Administrator created. Next, remove the SETUP_TOKEN app setting. Taking you to sign in…', true); f.hidden = true;
  setTimeout(() => (location.href = '/login.html'), 2500);
});
