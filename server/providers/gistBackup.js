// Keeps a copy of the TikTok imports in a private GitHub Gist, so they survive restarts on hosts
// whose disk is wiped (Render's free plan wipes it on every restart, redeploy and sleep).
// Needs GITHUB_TOKEN with the "gist" permission. GIST_ID is optional: without it the gist is
// found by its description, or created on the first save.

const API = 'https://api.github.com';
const FILE = 'tiktok-import.json';
const DESCRIPTION = 'Social Pulse: TikTok imports (backup kept by the dashboard)';

export function createGistBackup({ token, gistId } = {}) {
  if (!token) return null;
  let id = gistId || null;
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
    if (!res.ok) throw new Error(`GitHub ${res.status}: ${(await res.json().catch(() => ({}))).message || res.statusText}`);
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

  return {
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
    async save(state) {
      const files = { [FILE]: { content: JSON.stringify(state) } };
      if (await findGist()) return void (await call('PATCH', `/gists/${id}`, { files }));
      const created = await (await call('POST', '/gists', { description: DESCRIPTION, public: false, files })).json();
      id = created.id;
      console.log(`[tiktok import] created a private backup gist (${id}). Optional: set GIST_ID=${id}`);
    },
    get id() { return id; },
  };
}
