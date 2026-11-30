const $ = (s) => document.querySelector(s);
const forms = ['fLogin', 'fMfa', 'fSetup', 'fPw', 'fForgot'];
const HELPFOR = { fLogin: 'signing-in', fMfa: 'authenticator', fSetup: 'authenticator', fPw: 'password', fForgot: 'forgot-password' };
const show = (id, title) => { forms.forEach((f) => ($('#' + f).hidden = f !== id)); $('#helpLink').href = '/help.html#' + HELPFOR[id]; if (title) $('#title').textContent = title; const i = $('#' + id + ' input'); if (i) i.focus(); };
const msg = (t, ok) => { const m = $('#msg'); m.textContent = t || ''; m.className = 'msg ' + (ok ? 'g' : 'r') + (t ? '' : ' hidden'); };
async function post(url, body) {
  const r = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'velox' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Something went wrong. Try again.');
  return d;
}
function handle(d) {
  msg('');
  if (d.step === 'done') { location.href = d.redirect || '/'; return; }
  if (d.step === 'reset') {
    $('#fForgot').reset(); show('fLogin', 'Sign in'); $('#fLogin [name=username]').value = d.username; $('#fLogin [name=password]').focus();
    return msg('Your password was reset. Sign in with your new password and an authenticator code.', true);
  }
  if (d.step === 'mfa') {
    const pk = !!d.passkey && window.SimpleWebAuthnBrowser?.browserSupportsWebAuthn();
    $('#pkBox').hidden = !pk;
    show('fMfa', 'Verify it’s you');
    if (pk) $('#pkBtn').focus();
    return;
  }
  if (d.step === 'password') return show('fPw', 'Set your password');
  if (d.step === 'mfa-setup') {
    $('#key').textContent = d.secret.replace(/(.{4})/g, '$1 ').trim();
    try { const q = qrcode(0, 'M'); q.addData(d.otpauth); q.make(); $('#qr').innerHTML = q.createSvgTag({ cellSize: 5, margin: 2 }); }
    catch (e) { $('#qr').textContent = 'Enter the key below in your app.'; }
    return show('fSetup', 'Set up two-step verification');
  }
}
const busy = (f, on) => f.querySelectorAll('button,input').forEach((e) => (e.disabled = on));
const wire = (id, fn) => $('#' + id).addEventListener('submit', async (e) => {
  e.preventDefault(); const f = e.currentTarget, fd = new FormData(f); busy(f, true); // read before disabling: disabled fields are not submitted
  try { handle(await fn(fd)); } catch (err) { msg(err.message); if (/expired/i.test(err.message)) setTimeout(() => location.reload(), 1500); }
  finally { busy(f, false); }
});
wire('fLogin', (fd) => post('/auth/login', { username: fd.get('username'), password: fd.get('password'), back: location.hash }));
wire('fMfa', (fd) => post('/auth/mfa', { code: String(fd.get('code')).replace(/\s/g, '') }));
wire('fSetup', (fd) => post('/auth/mfa', { code: String(fd.get('code')).replace(/\s/g, '') }));
wire('fPw', (fd) => { if (fd.get('password') !== fd.get('confirm')) throw new Error('The two passwords do not match.'); return post('/auth/password', { password: fd.get('password') }); });
wire('fForgot', async (fd) => {
  if (fd.get('password') !== fd.get('confirm')) throw new Error('The two passwords do not match.');
  await post('/auth/forgot', { username: fd.get('username'), code: String(fd.get('code')).replace(/\s/g, ''), password: fd.get('password') });
  return { step: 'reset', username: fd.get('username') };
});
$('#forgotLink').addEventListener('click', (e) => { e.preventDefault(); msg(''); const u = $('#fLogin [name=username]').value; show('fForgot', 'Reset your password'); if (u) { $('#fForgot [name=username]').value = u; $('#fForgot [name=code]').focus(); } });
$('#backLink').addEventListener('click', (e) => { e.preventDefault(); msg(''); show('fLogin', 'Sign in'); });
// Passkey instead of the code: the browser asks for Face ID, fingerprint or the device PIN.
$('#pkBtn').addEventListener('click', async () => {
  const b = $('#pkBtn'); b.disabled = true; msg('');
  try {
    const optionsJSON = await post('/auth/passkey/options', {});
    const response = await SimpleWebAuthnBrowser.startAuthentication({ optionsJSON });
    handle(await post('/auth/passkey/verify', { response }));
  } catch (err) {
    msg(err?.name === 'NotAllowedError' ? 'The passkey request was cancelled or timed out. Try again, or enter a code.' : err.message);
    if (/expired/i.test(err.message || '')) setTimeout(() => location.reload(), 1500);
  } finally { b.disabled = false; }
});
fetch('/auth/setup-status').then((r) => (r.ok ? r.json() : null)).then((s) => { if (s && s.needsSetup) $('#setupLink').hidden = false; }).catch(() => {});
if (new URLSearchParams(location.search).get('reason') === 'idle') msg('You were signed out after a period of inactivity.', true);
show('fLogin');
