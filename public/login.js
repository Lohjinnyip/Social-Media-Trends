const $ = (s) => document.querySelector(s);
// Where to go after signing in: a page of this site only (never another site).
const want = new URLSearchParams(location.search).get('next') || '/';
const next = /^\/(?![/\\])/.test(want) ? want : '/';

try {
  const theme = JSON.parse(localStorage.getItem('pulse-ui') || '{}').theme;
  if (theme) document.documentElement.dataset.theme = theme;
} catch {}

const s = await fetch('/api/session', { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
if (s && (!s.required || s.user)) location.replace(next);
if (s && !s.ready) {
  $('#note').textContent = "Sign-in isn't set up on the server yet. In Render, open the service → Environment and add LOGIN_USERNAME (and REFRESH_PASSWORD if it's missing). The site stays closed until then.";
}
// From a share link that was turned off (or copied only in part).
if (new URLSearchParams(location.search).has('link')) {
  $('#note').textContent = "This view-only link doesn't work: it was turned off, or only part of it was copied. Ask the person who shared it for a new link.";
}
$('#username').focus();

$('#form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#err').textContent = '';
  $('#go').disabled = true;
  $('#go').textContent = 'Signing in…';
  const r = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: $('#username').value, password: $('#password').value }),
  }).then(async (x) => ({ ok: x.ok, ...(await x.json().catch(() => ({}))) })).catch(() => ({ error: 'Could not reach the dashboard. If it was asleep, wait a few seconds and try again.' }));
  if (r.ok) return location.replace(next);
  $('#err').textContent = r.error || 'Could not sign in.';
  $('#go').disabled = false;
  $('#go').textContent = 'Sign in';
  $('#password').select();
});
