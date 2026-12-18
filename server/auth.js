import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Sign-in for the whole dashboard: one owner, with LOGIN_USERNAME and REFRESH_PASSWORD. There is no sign-up.
// A signed cookie holds the session, so it survives server restarts (Render's free plan restarts often)
// without storing anything. Changing the username or password signs every browser out.
// Sessions carry a role: 'owner', or 'viewer' for someone who opened a view-only share link (/s/…).
// A share link is a random id plus a signature made with the server's secret, so the list of links
// (saved with the imports, in the backup gist) holds no working link. Turning a link off removes its id,
// which also ends the sessions opened with it. Changing REFRESH_PASSWORD (or SESSION_SECRET) changes every link.

const COOKIE = 'sp_session';
const SESSION_DAYS = 30;
// Wrong sign-ins are counted for everyone together (client addresses can be spoofed). A browser that is
// already signed in isn't affected when the limit is hit, so a flood of guesses can't lock the owner out of a session.
const MAX_BAD_LOGINS = 30;
const BAD_LOGIN_WINDOW_MS = 15 * 60_000;
// Pages and files anyone may open: the sign-in page, and the import page the bookmark opens
// (it shows nothing of the dashboard; saving still needs the password or a session).
const SHARE_PATH = /^\/s\/([A-Za-z0-9_-]{8,40})\.([A-Za-z0-9_-]{16,40})\/?$/;
const PUBLIC_PATHS = new Set(['/login.html', '/login.js', '/styles.css', '/favicon.svg', '/import.html', '/import.js', '/api/login', '/api/logout', '/api/session', '/healthz']);

const sha256 = (s) => createHash('sha256').update(s).digest();
const same = (a, b) => timingSafeEqual(sha256(String(a)), sha256(String(b)));
const b64 = (s) => Buffer.from(s).toString('base64url');

/** `shareById(id)`: the share link with that id ({ id, name }), or null once it is turned off. */
export function createAuth({ username, password, hosted, secret, shareById = () => null }) {
  const ready = !!(username && password);
  // Hosted, the dashboard is always behind the sign-in (closed until it's set up). On your own computer it is
  // open unless both are set.
  const required = hosted || ready;
  const key = sha256(`social-pulse-session\0${secret || ''}\0${username}\0${password}`);
  const sign = (body) => createHmac('sha256', key).update(body).digest('base64url');
  const shareKey = sha256(`social-pulse-share\0${secret || ''}\0${password}`);
  const shareMac = (id) => createHmac('sha256', shareKey).update(id).digest('base64url').slice(0, 22);
  let bad = { count: 0, since: 0 };

  function readSession(req) {
    const raw = String(req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    if (!raw || !ready) return null;
    const [body, mac] = raw.split('.');
    if (!body || !mac || !same(sign(body), mac)) return null;
    try {
      const s = JSON.parse(Buffer.from(body, 'base64url').toString());
      if (!(s.exp > Date.now())) return null;
      if (s.r === 'owner') return { user: s.u, role: 'owner' };
      // A viewer's link must still be on: turning it off ends their session at once.
      const link = s.r === 'viewer' && shareById(s.s);
      return link ? { user: link.name, role: 'viewer', share: link.id } : null;
    } catch {
      return null;
    }
  }

  function setCookie(req, res, value, maxAgeS) {
    const secure = req.secure ? '; Secure' : '';
    res.append('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}${secure}`);
  }

  /** Puts req.user on every request (null when signed out), and keeps signed-out visitors to the public paths. */
  function gate(req, res, next) {
    if (!required) {
      req.user = { user: null, role: 'owner', open: true };
      return next();
    }
    req.user = readSession(req);
    if (req.user) {
      // A session cookie is sent with any request to this site; a change from another site's page is refused.
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin) {
        let host = null;
        try { host = new URL(req.headers.origin).host; } catch {}
        if (host !== req.headers.host) return res.status(403).json({ error: 'Refused: this request came from another site.' });
      }
      return next();
    }
    if (PUBLIC_PATHS.has(req.path) || SHARE_PATH.test(req.path)) return next();
    // Changes (imports, tags, refresh…) check the password themselves: the bookmark's import page sends it.
    if (req.path.startsWith('/api/') && req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Sign in needed', login: true });
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(401).end();
    res.redirect(302, `/login.html?next=${encodeURIComponent(req.originalUrl)}`);
  }

  async function login(req, res) {
    if (!ready) return res.status(503).json({ error: hosted ? 'Sign-in isn\'t set up on the server yet. In Render, open the service → Environment and add LOGIN_USERNAME (and REFRESH_PASSWORD if it isn\'t there).' : 'Sign-in is off on this computer: set LOGIN_USERNAME and REFRESH_PASSWORD in .env to turn it on.' });
    if (Date.now() - bad.since > BAD_LOGIN_WINDOW_MS) bad = { count: 0, since: Date.now() };
    if (bad.count >= MAX_BAD_LOGINS) return res.status(429).json({ error: 'Too many wrong sign-ins. Try again in 15 minutes.' });
    const u = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const p = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    // Both are always compared, so the time taken doesn't tell which one was wrong.
    const ok = [same(u.toLowerCase(), username.toLowerCase()), same(p, password)].every(Boolean);
    if (!ok) {
      bad.count += 1;
      await new Promise((r) => setTimeout(r, 400));
      return res.status(401).json({ error: 'Wrong username or password.' });
    }
    const body = b64(JSON.stringify({ u: username, r: 'owner', exp: Date.now() + SESSION_DAYS * 864e5 }));
    setCookie(req, res, `${body}.${sign(body)}`, SESSION_DAYS * 86400);
    res.json({ ok: true, user: username });
  }

  /** A new share link's id, and the path that opens it. */
  const newShareId = () => randomBytes(9).toString('base64url');
  const sharePath = (id) => `/s/${id}.${shareMac(id)}`;

  /** GET /s/<id>.<mac>: a view-only session for whoever opens the link. The owner, already signed in, stays the owner. */
  function openShare(req, res) {
    const m = SHARE_PATH.exec(req.path);
    const link = m && ready && same(shareMac(m[1]), m[2]) ? shareById(m[1]) : null;
    if (!link) return res.redirect(302, '/login.html?link=off');
    if (req.user?.role === 'owner') return res.redirect(302, '/');
    const body = b64(JSON.stringify({ u: link.name, r: 'viewer', s: link.id, exp: Date.now() + SESSION_DAYS * 864e5 }));
    setCookie(req, res, `${body}.${sign(body)}`, SESSION_DAYS * 86400);
    res.redirect(302, '/');
  }

  function logout(req, res) {
    setCookie(req, res, '', 0);
    res.json({ ok: true });
  }

  /** For the pages: is a sign-in needed, is it set up, and who is signed in. */
  function session(req, res) {
    const s = required ? readSession(req) : null;
    res.set('Cache-Control', 'no-store').json({ required, ready, user: s?.user || null, role: required ? s?.role || null : 'owner' });
  }

  /** Only the owner (or anyone, when sign-in is off on your own computer). */
  function ownerOnly(req, res, next) {
    if (!required || req.user?.role === 'owner') return next();
    res.status(403).json({ error: req.user ? "This is a view-only link: it can't change anything." : 'Sign in needed', login: !req.user });
  }

  return { required, ready, gate, login, logout, session, openShare, newShareId, sharePath, ownerOnly, SHARE_PATH };
}
