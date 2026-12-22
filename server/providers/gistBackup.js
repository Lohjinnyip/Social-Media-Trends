// Keeps a copy of the TikTok imports in a private GitHub Gist, so they survive restarts on hosts
// whose disk is wiped (Render's free plan wipes it on every restart, redeploy and sleep).
// Needs GITHUB_TOKEN with the "gist" permission. GIST_ID is optional: without it the gist is
// found by its description, or created on the first save.

// Monthly archive: one more private gist per month ("… archive · 2026-12"), with one file per day
// ("2026-12-17.json") holding that day's last save. The backup page reads only the newest 500 versions
// of the main gist, so days older than that are read from here. Days are never removed.

const FILE = 'tiktok-import.json';
// `name` (BACKUP_NAME, e.g. "local") keeps a second server's gists apart from the first's under one GitHub
// account: its titles read "Social Pulse (local): …", so neither finds, nor writes into, the other's.
const titles = (name) => {
  const who = name ? `Social Pulse (${name})` : 'Social Pulse';
  return {
    DESCRIPTION: `${who}: TikTok imports (backup kept by the dashboard)`,
    ARCHIVE: `${who}: TikTok imports archive · `,
    PICTURES: `${who}: card pictures (kept by the dashboard)`,
  };
};
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;

export function createGistBackup({ token, gistId, apiUrl, name } = {}) {
  if (!token) return null;
  const { DESCRIPTION, ARCHIVE, PICTURES } = titles(name);
  const API = apiUrl || 'https://api.github.com';
  let id = gistId || null;
  // Old versions never change, so each is fetched once. Only the last 12 read are kept (a day is a few MB in memory).
  const revisions = new Map();
  const remember = (key, value) => {
    if (revisions.size >= 12) revisions.delete(revisions.keys().next().value);
    revisions.set(key, value);
  };
  // 'YYYY-MM' → archive gist id.
  const months = new Map();
  const call = async (method, url, body) => {
    const res = await fetch(url.startsWith('http') ? url : API + url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'social-pulse-dashboard',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const err = new Error(`GitHub ${res.status}: ${(await res.json().catch(() => ({}))).message || res.statusText}`);
      // A rate limit says when it lifts: gist updates allow 100 an hour per GitHub account, shared by every
      // dashboard using that account. The store waits until then and tries again.
      const after = Number(res.headers.get('retry-after'));
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      if (after > 0) err.retryAt = Date.now() + after * 1000;
      else if ((res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0' && reset > 0) err.retryAt = reset * 1000;
      throw err;
    }
    return res;
  };

  async function findGist() {
    if (id) return id;
    for (let page = 1; page <= 10; page++) {
      const list = await (await call('GET', `/gists?per_page=100&page=${page}`)).json();
      const hit = list.find((g) => g.description === DESCRIPTION && g.files?.[FILE]);
      if (hit) return (id = hit.id);
      if (list.length < 100) break;
    }
    return null;
  }

  /** Every archived day, newest first: [{ day, raw }]. One listing of the user's gists, without their contents. */
  async function listArchive() {
    const out = [];
    for (let page = 1; page <= 10; page++) {
      const list = await (await call('GET', `/gists?per_page=100&page=${page}`)).json();
      for (const g of list) {
        const month = g.description?.startsWith(ARCHIVE) && g.description.slice(ARCHIVE.length);
        if (!/^\d{4}-\d{2}$/.test(month || '')) continue;
        // Two archives for one month (two servers saving at once) are both read; new days go to one of them.
        if (!months.has(month)) months.set(month, g.id);
        for (const f of Object.values(g.files || {})) {
          const day = f.filename?.match(DAY_FILE)?.[1];
          if (day?.startsWith(month) && !out.some((x) => x.day === day)) out.push({ day, raw: f.raw_url });
        }
      }
      if (list.length < 100) break;
    }
    return out.sort((a, b) => b.day.localeCompare(a.day));
  }

  // The card pictures' gist (server/pictures.js): its own gist, so the main backup stays small.
  let picturesId = null;
  // Its file names: GitHub refuses to remove a file the gist doesn't have.
  const pictureFiles = new Set();
  async function findPictures() {
    if (picturesId) return picturesId;
    for (let page = 1; page <= 10; page++) {
      const list = await (await call('GET', `/gists?per_page=100&page=${page}`)).json();
      const hit = list.find((g) => g.description === PICTURES);
      if (hit) {
        for (const n of Object.keys(hit.files || {})) pictureFiles.add(n);
        return (picturesId = hit.id);
      }
      if (list.length < 100) break;
    }
    return null;
  }

  return {
    pictures: {
      /** Every file of the pictures gist: { name: text }, or {} if there is none yet. */
      async load() {
        if (!(await findPictures())) return {};
        const gist = await (await call('GET', `/gists/${picturesId}`)).json();
        const out = {};
        for (const f of Object.values(gist.files || {})) {
          // Files over ~1 MB come back truncated; those are read from their raw address.
          out[f.filename] = f.truncated || f.content == null ? await (await call('GET', f.raw_url)).text() : f.content;
        }
        return out;
      },
      /** Writes files ({ name: text }) and removes others ({ name: null }) in one update, making the gist if needed. */
      async save(files) {
        const found = await findPictures();
        const body = Object.fromEntries(Object.entries(files)
          .filter(([k, v]) => v != null || (found && pictureFiles.has(k)))
          .map(([k, v]) => [k, v == null ? null : { content: v }]));
        if (!Object.keys(body).length) return;
        const done = () => { for (const [k, v] of Object.entries(body)) v ? pictureFiles.add(k) : pictureFiles.delete(k); };
        if (found) {
          (await call('PATCH', `/gists/${picturesId}`, { files: body })).body?.cancel();
          return done();
        }
        const created = await (await call('POST', '/gists', { description: PICTURES, public: false, files: body })).json();
        picturesId = created.id;
        done();
        console.log(`[pictures] created a private gist for the card pictures (${picturesId})`);
      },
    },
    /** The saved imports, or null if there is no backup yet. */
    async load() {
      return (await this.info())?.state ?? null;
    },
    /** The saved imports and when the gist was last saved, or null if there is no backup yet. */
    async info() {
      if (!(await findGist())) return null;
      const gist = await (await call('GET', `/gists/${id}`)).json();
      const f = gist.files?.[FILE];
      if (!f) return null;
      // Files over ~1 MB come back truncated; read those from their raw address.
      const text = f.truncated ? await (await call('GET', f.raw_url)).text() : f.content;
      return { state: JSON.parse(text || '{}'), savedAt: gist.updated_at };
    },
    /** Every saved version of the backup, newest first: [{ version, savedAt }]. GitHub keeps one per save. */
    async history() {
      if (!(await findGist())) return [];
      const out = [];
      for (let page = 1; page <= 5; page++) {
        const list = await (await call('GET', `/gists/${id}/commits?per_page=100&page=${page}`)).json();
        out.push(...list.map((c) => ({ version: c.version, savedAt: c.committed_at })));
        if (list.length < 100) break;
      }
      return out;
    },
    /** The imports as they were in one saved version. */
    async revision(version) {
      if (!/^[0-9a-f]{40}$/.test(version)) throw new Error('Unknown version');
      if (!revisions.has(version)) {
        if (!(await findGist())) return null;
        const gist = await (await call('GET', `/gists/${id}/${version}`)).json();
        const f = gist.files?.[FILE];
        const text = !f ? '{}' : f.truncated ? await (await call('GET', f.raw_url)).text() : f.content;
        remember(version, JSON.parse(text || '{}'));
      }
      return revisions.get(version);
    },
    archived: listArchive,
    /**
     * One archived day: { state, savedAt }. `raw` is from archived(); it names one version of the file.
     * keep: false reads it without keeping it (a whole day is megabytes; the history keeps only a digest).
     */
    async readArchived(raw, { keep = true } = {}) {
      if (revisions.has(raw)) return revisions.get(raw);
      const saved = await (await call('GET', raw)).json();
      const out = { state: saved.state || {}, savedAt: saved.savedAt || null };
      if (keep) remember(raw, out);
      return out;
    },
    /** Saves `state` as the given day (YYYY-MM-DD) in that month's archive, making the month's gist if needed. */
    async archiveDay(day, state, savedAt = new Date().toISOString()) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Bad day');
      const month = day.slice(0, 7);
      const files = { [`${day}.json`]: { content: JSON.stringify({ day, savedAt, state }) } };
      if (!months.has(month)) await listArchive();
      const gid = months.get(month);
      if (gid) {
        // GitHub answers with every file of the month; it isn't needed.
        return void (await call('PATCH', `/gists/${gid}`, { files })).body?.cancel();
      }
      const created = await (await call('POST', '/gists', { description: ARCHIVE + month, public: false, files })).json();
      months.set(month, created.id);
      console.log(`[tiktok import] started the archive for ${month} (gist ${created.id})`);
    },
    async save(state) {
      const files = { [FILE]: { content: JSON.stringify(state) } };
      if (await findGist()) return void (await call('PATCH', `/gists/${id}`, { files })).body?.cancel();
      const created = await (await call('POST', '/gists', { description: DESCRIPTION, public: false, files })).json();
      id = created.id;
      console.log(`[tiktok import] created a private backup gist (${id}). Optional: set GIST_ID=${id}`);
    },
    get id() { return id; },
  };
}
