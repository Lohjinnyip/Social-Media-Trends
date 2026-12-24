const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const fmt = (n) => (n ? compact.format(n) : '0');

const MEDIA_HOSTS = ['tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'ibyteimg.com', 'muscdn.com', 'tiktokv.com', 'byteoversea.com', 'cdninstagram.com', 'fbcdn.net'];
function media(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    const h = u.hostname;
    const isIgPicture = h === 'www.instagram.com' && /^\/(p|reel|tv)\/[\w-]+\/media\/?$/.test(u.pathname);
    return isIgPicture || MEDIA_HOSTS.some((d) => h === d || h.endsWith('.' + d)) ? `/api/media?url=${encodeURIComponent(url)}` : url;
  } catch { return ''; }
}
// Song covers that failed to load (expired or removed on TikTok): shown as an icon from then on,
// so redrawing the list doesn't ask for them again.
const badCovers = new Set();
window.coverFailed = (img, icon) => {
  badCovers.add(img.getAttribute('src'));
  img.replaceWith(icon);
};
// Instagram post code from its link, e.g. instagram.com/p/DhGTdRXTZN_/ → DhGTdRXTZN_
const igCode = (v) => v.platform === 'instagram' && String(v.url || '').match(/instagram\.com\/(?:p|reel|tv)\/([\w-]+)/)?.[1];
// A picture link that doesn't expire, for Reels saved without one (or whose saved one has expired).
const igPicture = (v) => (igCode(v) ? `https://www.instagram.com/p/${igCode(v)}/media/?size=l` : '');
// A video file the dashboard can play itself (TikTok One imports and Instagram Reels).
const directVideo = (v) => (['tiktok', 'instagram', 'facebook'].includes(v.platform) && v.videoUrl ? v.videoUrl : '');

function ago(iso) {
  if (!iso) return '';
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 0) return 'in ' + until(iso);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
/**
 * When a video was posted. TikTok One imports carry no date, but a TikTok video's id starts with its
 * posting time (the id's top 32 bits are the Unix seconds). Null when unknown (Facebook hashtag results).
 */
function postedIso(v) {
  if (v.postedAt) return v.postedAt;
  const m = v.platform === 'tiktok' && /^tt_(\d{15,20})$/.exec(v.id || '');
  if (!m) return null;
  const ms = Number(BigInt(m[1]) >> 32n) * 1000;
  return ms > Date.UTC(2016, 0) && ms < Date.now() + 864e5 ? new Date(ms).toISOString() : null;
}
const POSTED_DAYS = { week: 7, month: 30 };
const POSTED_NAMES = { week: 'the past 7 days', month: 'the past 30 days' };
function until(iso) {
  const s = Math.max(0, (Date.parse(iso) - Date.now()) / 1000);
  if (s < 60) return `${Math.ceil(s)}s`;
  if (s < 3600) return `${Math.ceil(s / 60)}m`;
  const m = Math.round(s / 60);
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

// ── State ────────────────────────────────────────────────────────────
let state = null;
/**
 * An index of a list (by name, key, …), built once and reused until the list is replaced. Each update from the server
 * replaces the lists; setWatch only adds to or swaps entries of a new list before drawing, so its length tells.
 * With 500 saved videos and their 900 or so hashtags, looking each one up in the lists made every click on the
 * Watching tab take seconds on a phone.
 */
const lookups = new WeakMap();
function lookup(list, build) {
  let byBuild = lookups.get(list);
  if (!byBuild) lookups.set(list, (byBuild = new Map()));
  let c = byBuild.get(build);
  if (!c || c.n !== list.length) byBuild.set(build, (c = { n: list.length, value: build(list) }));
  return c.value;
}
const NONE = [];
const ui = { platform: 'all', sort: 'score', ttTag: '', soundKind: 'all', soundPlatform: 'all', tagPlatform: 'all', tagMove: 'all', lang: 'all', tab: 'social', newsView: 'latest', newsOutlet: 'all', watchPlatform: 'all', watchGroup: 'video', backupPlatform: 'tiktok' };
const seenNews = new Set();
let firstNewsLoad = true;
const freshNews = new Set();
let flashNews = new Set();

try {
  const saved = JSON.parse(localStorage.getItem('pulse-ui') || '{}');
  Object.assign(ui, saved);
  if (saved.theme) document.documentElement.dataset.theme = saved.theme;
  // Settings left over from the old Jobs tab.
  for (const k of ['jobSource', 'jobQuery', 'jobSort']) delete ui[k];
} catch {}
const saveUi = () => { try { localStorage.setItem('pulse-ui', JSON.stringify(ui)); } catch {} };

// ── Rendering ────────────────────────────────────────────────────────
const LABEL = { news: 'News', tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube', tiktokTrends: 'TikTok trends', searchTrends: 'Google Trends' };
const PLATFORMS = ['tiktok', 'instagram', 'facebook', 'youtube'];
// The two pages to import from each day (step 2 of the import pop-up).
const CC_PAGES = {
  insight: 'https://ads.tiktok.com/creative/inspiration/user-insight?region=row',
  hashtags: 'https://ads.tiktok.com/creative/creativeCenter/trends/hashtag?region=MY&period=7',
  // TikTok's songs cleared for business use. Creative Center (2026) no longer has a trending-songs chart.
  music: 'https://ads.tiktok.com/business/creativecenter/music/pc/en',
};

function statusChip(k) {
  const s = state.sources[k];
  const prov = state.providers[k === 'tiktokTrends' ? 'tiktok' : k];
  if (!s) return '';
  // TikTok comes from the free TikTok One / Creative Center import, not Apify, so don't prompt to connect it.
  if (!s.enabled && (k === 'tiktok' || k === 'tiktokTrends')) return '';
  if (!s.enabled) {
    return `<div class="src off" title="${esc(prov?.hint || '')}"><span class="dot"></span><b>${LABEL[k]}</b><span class="meta">not connected</span></div>`;
  }
  const cls = s.running ? 'running' : s.error && !s.updatedAt ? 'err' : 'ok';
  const meta = s.running
    ? 'fetching…'
    : `${s.updatedAt ? 'updated ' + ago(s.updatedAt) : 'waiting'}${s.nextAt ? ' · next in ' + until(s.nextAt) : ''}`;
  const title = [prov?.via, s.error].filter(Boolean).join('\n');
  return `<div class="src ${cls}" title="${esc(title)}"><span class="dot"></span><b>${LABEL[k]}</b><span class="meta">${meta}</span>${s.error ? '<span title="' + esc(s.error) + '">⚠️</span>' : ''}<button data-refresh="${k}" title="Refresh ${LABEL[k]} now">↻</button></div>`;
}

function importChip() {
  const latest = Object.values(state.trends?.imports || {}).map((x) => x.importedAt).sort().pop();
  return `<div class="src ${latest ? 'ok' : 'off'}" title="Lists you send from TikTok Creative Center with the bookmark"><span class="dot"></span><b>TikTok import</b><span class="meta">${latest ? 'imported ' + ago(latest) : 'not yet'}</span><button data-ttimport title="How to import from TikTok Creative Center">📥</button></div>`;
}

function importLabel(type) {
  const m = state.trends?.imports?.[type];
  if (!m) return '';
  return [m.region || 'region not shown', m.period && `${m.period} days`, m.pulls > 1 && `${m.pulls} pulls stacked`, `imported ${ago(m.importedAt)}`].filter(Boolean).join(' · ');
}

// ── Day-on-day movement and the daily-pull reminder ──
/** "2026-12-18": the day in Malaysia, which is when the daily lists turn over. */
const myDayOf = (iso = new Date()) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });
const fmtDay = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kuala_Lumpur' });
const moveBadge = (m) => (m === 'new' ? '<b class="mv new">NEW</b>' : m > 0 ? `<b class="mv up">▲${m}</b>` : m < 0 ? `<b class="mv down">▼${-m}</b>` : '');
const moveTitle = (m) => (m === 'new' ? 'New since the previous pull' : m > 0 ? `Up ${m} place${m === 1 ? '' : 's'} since the previous pull` : m < 0 ? `Down ${-m} place${m === -1 ? '' : 's'} since the previous pull` : '');
/** "vs 17 Dec: 12 new · 40 ▲ · 35 ▼ · 18 dropped", with the dropped names on hover. */
function moveSummary(type, tag) {
  const g = state.trends?.moves?.[type]?.[tag || ''];
  if (!g) return '';
  const parts = [g.new && `${g.new} new`, g.up && `${g.up} ▲`, g.down && `${g.down} ▼`, g.dropped && `${g.dropped} dropped`].filter(Boolean);
  const title = `Compared with the pull of ${fmtDay(g.since)}.${g.dropped ? `\nDropped off: ${g.droppedTop.join(', ')}${g.dropped > g.droppedTop.length ? ', …' : ''}` : ''}`;
  return `<span class="mvsum" title="${esc(title)}">vs ${esc(fmtDay(g.since))}: ${parts.join(' · ') || 'no change'}</span>`;
}
/** The New / Rising / Falling buttons: which items of the TikTok lists to show. */
const MOVE_FILTERS = { new: (h) => h.move === 'new', up: (h) => h.move > 0, down: (h) => h.move < 0 };
function byMove(list) {
  const f = MOVE_FILTERS[ui.tagMove];
  if (!f) return list;
  const out = list.filter(f);
  if (ui.tagMove === 'up') out.sort((a, b) => b.move - a.move);
  if (ui.tagMove === 'down') out.sort((a, b) => a.move - b.move);
  return out;
}

/** Which daily TikTok pulls haven't been done today (Malaysia time). Hidden until tomorrow with ✕. */
function renderReminder() {
  const el = $('#pullReminder');
  const today = myDayOf();
  const imp = state.trends?.imports || {};
  const when = (iso) => (iso ? `last updated ${fmtDay(iso)} (${ago(iso)})` : 'never pulled');
  const notMY = (r) => r && !/^(my|malaysia)$/i.test(String(r).trim());
  const items = [];
  const topics = imp.topics;
  if (!topics || myDayOf(topics.importedAt) !== today) {
    const tags = topics?.tags || [];
    const never = (state.trends?.categories || []).filter((c) => !tags.some((t) => t.tag === c));
    const title = [tags.length && `Last pulls: ${tags.map((t) => `${t.tag} ${fmtDay(t.at)}`).join(', ')}`, never.length && `Never pulled: ${never.join(', ')}`].filter(Boolean).join('\n');
    items.push({ name: 'TikTok One topics & videos', note: when(topics?.importedAt), url: CC_PAGES.insight, title });
  }
  const tags = imp.hashtags;
  if (!tags || myDayOf(tags.importedAt) !== today || notMY(tags.region)) {
    items.push({ name: 'Creative Center hashtags', note: notMY(tags?.region) && myDayOf(tags.importedAt) === today ? `saved with region ${tags.region}, not Malaysia` : when(tags?.importedAt), url: CC_PAGES.hashtags });
  }
  // The music library isn't a daily chart: flag a pull for another region, or one over a week old.
  const songs = imp.songs;
  if (!songs || notMY(songs.region) || Date.now() - Date.parse(songs.importedAt) > 7 * 864e5) {
    items.push({ name: 'Commercial Music Library', note: notMY(songs?.region) ? `saved with region ${songs.region}, not Malaysia` : when(songs?.importedAt), url: CC_PAGES.music });
  }
  // TikTok creators you follow (＋ Follow): pulled by hand on their page, so they're listed until pulled today.
  for (const c of follows().tiktok || []) {
    if (c.at && myDayOf(c.at) === today) continue;
    items.push({ name: `⭐ @${c.handle}`, note: c.at ? `last pulled ${fmtDay(c.at)} (${ago(c.at)})` : 'never pulled', url: `https://www.tiktok.com/@${encodeURIComponent(c.handle)}`, title: `${c.name || c.handle}: open their page and click the 📥 bookmark` });
  }
  const notes = watchNotes();
  const hidden = localStorage.getItem('pulse-remind-hide') === today;
  el.hidden = (!items.length && !notes.length) || hidden;
  if (el.hidden) return;
  el.innerHTML = (items.length ? `<div class="rrow"><b>📅 TikTok lists to update</b>${items.map((x) => `<span class="ri"${x.title ? ` title="${esc(x.title)}"` : ''}>${esc(x.name)} <span class="muted">· ${esc(x.note)}</span> <a href="${esc(x.url)}" target="_blank" rel="noopener">Open ↗</a></span>`).join('')}</div>` : '')
    + (notes.length ? `<div class="rrow"><b>👀 Watchlist</b>${notes.map((n) => `<button type="button" class="ri rlink" data-item="${n.kind}" data-key="${esc(n.key)}">${esc(n.text)}</button>`).join('')}</div>` : '')
    + '<button type="button" class="x" data-remind-hide title="Hide until tomorrow" aria-label="Hide until tomorrow">✕</button>';
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-remind-hide]')) return;
  try { localStorage.setItem('pulse-remind-hide', myDayOf()); } catch {}
  renderReminder();
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('#hashtags [data-move]');
  if (!b) return;
  ui.tagMove = b.dataset.move;
  saveUi();
  render();
});

// ── TikTok tags: the audience category each import was pulled for (e.g. "Games"), so lists don't mix ──
/** Every tag in the imported lists, newest pull first. */
function allTtTags() {
  const tags = Object.values(state.trends?.imports || {}).flatMap((m) => m.tags || []).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return [...new Set(tags.map((t) => t.tag))];
}
/** The chosen tag, or '' for all (also when the chosen tag is no longer in the lists). */
const ttTag = () => (ui.ttTag && allTtTags().includes(ui.ttTag) ? ui.ttTag : '');
function tagPicker() {
  const pick = ttTag();
  return `<div class="tags tag-pick"><button type="button" class="htag ${pick ? '' : 'on'}" data-tttag="">All tags</button>${
    allTtTags().map((t) => `<button type="button" class="htag ${pick === t ? 'on' : ''}" data-tttag="${esc(t)}">🏷 ${esc(t)}</button>`).join('')}</div>`;
}
function setTtTag(tag) {
  ui.ttTag = tag;
  saveUi();
  render();
}

// ── 🏷 Tags of every platform, and ⭐ followed creators ──
// TikTok: its pulls' tags (category, "Trending on TikTok", @creator). Instagram and Facebook: where the post came
// from ("#viralmalaysia", "@worldofbuzz"). YouTube: the chart's category ("Music", "Gaming").
const videoTags = (v) => (v.platform === 'tiktok' ? v.tags || [] : v.platform === 'youtube' ? (v.category ? [v.category] : []) : v.source ? [v.source] : []);
/** The non-TikTok tag chosen in the menu ("instagram|@worldofbuzz"), "followed", or '' (also when no video has it now). */
function vTag() {
  const t = ui.vTag || '';
  if (t === 'followed') return ['instagram', 'facebook', 'youtube', 'tiktok'].some((p) => (follows()[p] || []).length) ? t : '';
  const [p, tag] = [t.slice(0, t.indexOf('|')), t.slice(t.indexOf('|') + 1)];
  return p && (ui.platform === 'all' || ui.platform === p) && (state.videos?.[p] || []).some((v) => videoTags(v).includes(tag)) ? t : '';
}
/** Each platform's tags in the videos (most videos first), for the platforms in view. TikTok's come from its pulls. */
function tagGroups() {
  const shown = ui.platform === 'all' ? PLATFORMS : [ui.platform];
  return shown.map((p) => {
    if (p === 'tiktok') return { p, tags: allTtTags() };
    const n = new Map();
    for (const v of state.videos?.[p] || []) for (const t of videoTags(v)) n.set(t, (n.get(t) || 0) + 1);
    return { p, tags: [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t) };
  }).filter((g) => g.tags.length);
}
function pickVideoTag(val) {
  if (val.startsWith('tiktok|')) { ui.vTag = ''; return setTtTag(val.slice(7)); }
  ui.vTag = val;
  ui.ttTag = '';
  // A tag of one platform: show that platform (the TikTok tags keep the other platforms, as before).
  const p = val.includes('|') ? val.slice(0, val.indexOf('|')) : '';
  if (p && ui.platform !== p) {
    ui.platform = p;
    $('#platformFilter').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === p));
  }
  saveUi();
  render();
}

const follows = () => state.follows || {};
const ytChannel = (v) => /\/channel\/(UC[\w-]{22})/.exec(v.author?.url || '')?.[1] || null;
/** What ＋ Follow follows for a video's creator: { platform, id, name }, or null when it can't be followed. */
function followTarget(v) {
  const name = v.author?.name || v.author?.handle || '';
  if (v.platform === 'instagram') return /^[\w.]{1,30}$/.test(v.author?.handle || '') ? { platform: 'instagram', id: v.author.handle, name } : null;
  if (v.platform === 'facebook') {
    if (/^https:\/\/(www\.|m\.|web\.)?facebook\.com\//.test(v.author?.url || '')) return { platform: 'facebook', id: v.author.url, name };
    // Posts a page pull brought carry no page link, only where they came from ("@malaysiakini") and the page's name.
    const page = v.source?.startsWith('@') ? v.source.slice(1) : /^[\w.]{2,80}$/.test(v.author?.handle || '') ? v.author.handle : '';
    return page ? { platform: 'facebook', id: `https://www.facebook.com/${page}`, name } : null;
  }
  if (v.platform === 'youtube') return ytChannel(v) ? { platform: 'youtube', id: ytChannel(v), name } : null;
  if (v.platform === 'tiktok') {
    const h = String(v.author?.handle || '').replace(/^@/, '').toLowerCase();
    return /^[\w.]{2,30}$/.test(h) && h !== 'tiktok' ? { platform: 'tiktok', id: h, name } : null;
  }
  return null;
}
/** Is this video's creator followed? */
function isFollowed(v) {
  const f = follows();
  if (v.platform === 'instagram' || v.platform === 'facebook') {
    const keys = new Set((f[v.platform] || []).map(apAccountKey));
    return [v.author?.handle, v.author?.url, v.source?.startsWith('@') ? v.source : null].some((x) => x && keys.has(apAccountKey(x)));
  }
  if (v.platform === 'youtube') return (f.youtube || []).some((c) => c.id === ytChannel(v));
  if (v.platform === 'tiktok') {
    const h = String(v.author?.handle || '').toLowerCase();
    return (f.tiktok || []).some((c) => c.handle === h || v.tags?.includes(`@${c.handle}`));
  }
  return false;
}
function followBtn(v) {
  if (role === 'viewer') return '';
  const t = followTarget(v);
  if (!t) return '';
  const on = isFollowed(v);
  const how = { instagram: 'Adds them to your ⚙ Apify Instagram accounts: their posts come with each pull, at no extra cost (one total shared by your accounts).',
    facebook: 'Adds the page to your ⚙ Apify Facebook pages: its posts come with each pull, at no extra cost (one total shared by your pages).',
    youtube: 'Their newest uploads show here too, read with the chart every 2 hours (free).',
    tiktok: 'Lists them under "TikTok lists to update". To pull their videos, open their TikTok page and click the 📥 bookmark there (free).' }[t.platform];
  return `<button type="button" class="vfollow${on ? ' on' : ''}" data-follow-v="${esc(v.id)}" title="${on ? 'Following: click to stop' : esc(how)}">${on ? '★ Following' : '＋ Follow'}</button>`;
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-follow-v]');
  if (!b) return;
  e.preventDefault();
  const v = PLATFORMS.flatMap((p) => state.videos?.[p] || []).find((x) => x.id === b.dataset.followV)
    || (state.watch || []).map((w) => w.video).find((x) => x?.id === b.dataset.followV);
  const t = v && followTarget(v);
  if (!t) return;
  const on = !isFollowed(v);
  const who = t.platform === 'instagram' || t.platform === 'tiktok' ? `@${t.id}` : t.name;
  // Instagram and Facebook follows are the ⚙ Apify lists: one stray click shouldn't take an account out of them.
  if (!on && (t.platform === 'instagram' || t.platform === 'facebook')
    && !confirm(`Stop following ${who}?\n\nIt is taken out of your ⚙ Apify ${t.platform === 'instagram' ? 'Instagram accounts' : 'Facebook pages'}, so the next pulls no longer bring its posts.`)) return;
  if (followBusy) return;
  followBusy = true;
  // Shown at once (the server takes a second to answer), and put back if it says no.
  const before = state.follows;
  state.follows = withFollow(follows(), t, on);
  // The videos update that follows (YouTube reads the channel's uploads) shouldn't cover the message.
  quietUntil = Date.now() + 15_000;
  render();
  toast(!on ? `Stopped following ${who}.` : {
    instagram: `Following ${who}: their posts come with the next Instagram pull. Pick ⭐ Followed in the 🏷 menu to see only them.`,
    facebook: `Following ${who}: its posts come with the next Facebook pull. Pick ⭐ Followed in the 🏷 menu to see only them.`,
    youtube: `Following ${who}: their newest uploads show in a minute. Pick ⭐ Followed in the 🏷 menu to see only them.`,
    tiktok: `Following ${who}. To pull their videos, open their TikTok page and click the 📥 bookmark there.`,
  }[t.platform]);
  const r = await postWithPassword('/api/follow', { ...t, on }, on ? 'Follow' : 'Unfollow').finally(() => (followBusy = false));
  if (r?.ok) state.follows = r.follows;
  else {
    state.follows = before;
    if (!r?.cancelled) toast(r?.error || 'Could not reach server');
  }
  render();
});
let followBusy = false;
/** The follows with one creator added or taken out, as the server will have them. */
function withFollow(f, t, on) {
  const key = { instagram: apAccountKey, facebook: apAccountKey, youtube: (c) => c.id, tiktok: (c) => c.handle }[t.platform];
  const id = t.platform === 'instagram' || t.platform === 'facebook' ? apAccountKey(t.id) : t.id;
  const rest = (f[t.platform] || []).filter((x) => key(x) !== id);
  const entry = { instagram: t.id, facebook: t.id, youtube: { id: t.id, name: t.name }, tiktok: { handle: t.id, name: t.name, at: null } }[t.platform];
  return { ...f, [t.platform]: on ? [...rest, entry] : rest };
}

function renderStatus() {
  $('#status').innerHTML = ['tiktok', 'instagram', 'facebook', 'youtube', 'tiktokTrends'].map(statusChip).join('') + importChip() + ['searchTrends', 'news'].map(statusChip).join('');
}

function allVideos({ anyTime = false } = {}) {
  const v = state.videos;
  let list = ui.platform === 'all' ? PLATFORMS.flatMap((p) => v[p] || []) : [...(v[ui.platform] || [])];
  // A chosen TikTok tag shows only the TikTok videos pulled for it; other platforms are untouched.
  const tag = ttTag();
  if (tag) list = list.filter((x) => x.platform !== 'tiktok' || x.tags?.includes(tag));
  // ⭐ Followed: only the creators you follow. Another platform's tag narrows that platform the same way.
  const vt = vTag();
  if (vt === 'followed') list = list.filter(isFollowed);
  else if (vt) {
    const [p, t] = [vt.slice(0, vt.indexOf('|')), vt.slice(vt.indexOf('|') + 1)];
    list = list.filter((x) => x.platform !== p || videoTags(x).includes(t));
  }
  // 📅 Past 7 / 30 days: only videos posted since then. Undated ones (Facebook hashtag results) stay.
  const days = !anyTime && POSTED_DAYS[ui.posted];
  if (days) {
    const from = Date.now() - days * 864e5;
    list = list.filter((x) => { const t = postedIso(x); return !t || Date.parse(t) >= from; });
  }
  const sorters = {
    score: (a, b) => b.score - a.score,
    views: (a, b) => b.stats.views - a.stats.views,
    likes: (a, b) => b.stats.likes - a.stats.likes,
    newest: (a, b) => Date.parse(postedIso(b) || 0) - Date.parse(postedIso(a) || 0),
  };
  // Instagram's and Facebook's posts from earlier pulls (fromDay, added when the newest pull is short) go after
  // the newest pull's, newest day first; the sort applies within each day.
  const pulled = (x) => x.fromDay || '9999';
  return list.sort((a, b) => pulled(b).localeCompare(pulled(a)) || sorters[ui.sort](a, b));
}

function setupCard() {
  return `<div class="setup">
    <h3>Connect your video sources</h3>
    <p><b>YouTube (free):</b> create a free key in Google Cloud and set <code>YOUTUBE_API_KEY</code> in <code>.env</code> for YouTube's official Malaysia trending chart. Steps are in <code>README.md</code>.</p>
    <p><b>TikTok, Instagram, Facebook:</b> no official API lists “trending in Malaysia”, so these use <b>Apify</b> scrapers. One token covers all three, and the free plan includes $5/month.</p>
    <ol>
      <li>Create a free account at <a href="https://console.apify.com" target="_blank" rel="noopener"><u>console.apify.com</u></a> and copy your API token from <i>Settings → API &amp; Integrations</i>.</li>
      <li>Copy <code>.env.example</code> to <code>.env</code> and set <code>APIFY_TOKEN=…</code></li>
      <li>Restart with <code>npm start</code>. Videos, sounds and hashtags will appear after the first scrape (1–3 min).</li>
    </ol>
    <p>Meta Graph API is supported as an alternative for Instagram/Facebook. See <code>README.md</code>.</p>
  </div>`;
}

// ── Playing videos inside the dashboard ──────────────────────────────
// TikTok's and YouTube's official embed players, opened in a pop-up when a card is clicked.
function embedOf(v) {
  const tt = v.platform === 'tiktok' && String(v.id).match(/^tt_(\d{8,})$/);
  if (tt) return { src: `https://www.tiktok.com/player/v1/${tt[1]}?autoplay=1&music_info=1&description=1&rel=0`, tall: true };
  const yt = v.platform === 'youtube' && String(v.id).match(/^yt_([\w-]{6,})$/);
  if (yt) return { src: `https://www.youtube-nocookie.com/embed/${yt[1]}?autoplay=1&rel=0`, tall: !!v.isShort };
  const ig = igCode(v);
  if (ig) return { src: `https://www.instagram.com/p/${ig}/embed/`, tall: true };
  // Facebook's own players: the video player for videos and reels, the post viewer for news, photo and text posts.
  if (v.platform === 'facebook' && /^https:\/\/(www|m|web)\.facebook\.com\//.test(v.url || '')) {
    if (v.isVideo) return { src: `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(v.url)}&show_text=false&autoplay=true`, tall: /\/reel\//.test(v.url) };
    return { src: `https://www.facebook.com/plugins/post.php?href=${encodeURIComponent(v.url)}&show_text=true&width=350`, post: true };
  }
  return null;
}
function creatorUrl(v) {
  if (v.author?.url) return v.author.url;
  if (v.platform === 'tiktok' && v.author?.handle) return `https://www.tiktok.com/@${encodeURIComponent(v.author.handle)}`;
  return null;
}
const PLATFORM_NAMES = { tiktok: 'TikTok', youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook' };

function openVideo(v) {
  const e = embedOf(v);
  const dlg = $('#vidDialog');
  const who = v.author?.name || v.author?.handle || '';
  $('#vidFrame').className = e?.post ? 'post' : !e || e.tall ? 'tall' : 'wide';
  playIn(media(directVideo(v)), e, v.platform === 'tiktok' && v.fromCreativeCenter, PLATFORM_NAMES[v.platform]);
  $('#vidTitle').textContent = who ? `${who}${v.author?.handle && v.author.handle !== who ? ` · @${v.author.handle}` : ''}` : PLATFORM_NAMES[v.platform];
  const st = v.stats || {};
  $('#vidStats').textContent = [st.views && `▶ ${fmt(st.views)} views`, st.likes && `♥ ${fmt(st.likes)}`, st.comments && `💬 ${fmt(st.comments)}`, st.shares && `↗ ${fmt(st.shares)}`].filter(Boolean).join(' · ');
  showVideoDetails(v);
  $('#vidOpen').href = v.url;
  $('#vidOpen').textContent = `Open on ${PLATFORM_NAMES[v.platform]} ↗`;
  vidNowId = v.id;
  showVidSave();
  const cu = creatorUrl(v);
  $('#vidCreator').hidden = !cu;
  if (cu) $('#vidCreator').href = cu;
  dlg.showModal();
}
// Imported TikTok One videos come with a link to the video file, played here directly (through /api/media).
// TikTok's own embed player is the fallback: it refuses some browsers, and the file link expires after about a day.
function playIn(direct, e, imported, platform = 'TikTok') {
  const vid = $('#vidVideo');
  const frame = $('#vidFrame');
  const note = (text) => { $('#vidNote').textContent = text; $('#vidNote').hidden = !text; };
  const embed = () => {
    vid.hidden = true;
    vid.removeAttribute('src');
    frame.hidden = !e;
    frame.src = e ? e.src : 'about:blank';
  };
  vid.onerror = null;
  note('');
  if (!direct) {
    if (imported) note("This video came from an older pull without the video file, so this is TikTok's own player, which refuses some videos. Pull the list again with the new bookmark to play it here.");
    return embed();
  }
  frame.hidden = true;
  frame.src = 'about:blank';
  vid.hidden = false;
  vid.onerror = () => {
    vid.onerror = null;
    note(e ? `The saved video link has expired, so this is ${platform}'s own player. Pull again to play it here.` : `The saved video link has expired. Use "Open on ${platform}".`);
    embed();
  };
  vid.src = direct;
  vid.play().catch(() => {});
}

// The side panel of the video pop-up: caption, hashtags, sound and creator, each with a copy button.
let vidCopy = {};
function showVideoDetails(v) {
  const caption = v.caption && v.caption !== 'Top video on TikTok Creative Center' ? v.caption : '';
  // Hashtags as written in the caption (keeps their capitals), else the saved list.
  const seen = new Set();
  const tags = [...(caption.match(/#[\p{L}\p{N}_]+/gu) || []).map((h) => h.slice(1)), ...(v.hashtags || [])]
    .filter((t) => !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
  const s = v.sound?.title ? v.sound : null;
  const sound = s ? [s.title, s.author].filter(Boolean).join(' - ') : '';
  // A handle gets an "@"; a YouTube channel name (with spaces) doesn't.
  const handle = v.author?.handle && !/\s/.test(v.author.handle) ? v.author.handle : '';
  const creator = handle ? `@${handle}` : v.author?.name || v.author?.handle || '';
  const creatorName = handle && v.author.name && v.author.name !== handle ? ` · ${v.author.name}` : '';
  vidCopy = {
    caption,
    tags: tags.map((t) => '#' + t).join(' '),
    sound,
    creator,
    all: [caption && `Caption: ${caption}`, tags.length && `Hashtags: ${tags.map((t) => '#' + t).join(' ')}`, sound && `Sound: ${sound}`, creator && `Creator: ${creator}`, v.url && `Link: ${v.url}`].filter(Boolean).join('\n\n'),
  };
  // A long caption folds to a few lines; "Show more" opens the rest.
  const cap = $('#vsCaption');
  cap.textContent = caption || 'No caption.';
  cap.classList.remove('open');
  $('#vsCapMore').hidden = !(caption.length > 160 || caption.split('\n').length > 4);
  $('#vsCapMore').textContent = 'Show more';
  // Trending hashtags first, then the rest in caption order; past the first few, behind "Show more".
  const SHOW_TAGS = 6;
  const rows = tags.map((t, i) => ({ t, i, pop: tagPopularity(t) }))
    .sort((a, b) => b.pop.hot - a.pop.hot || (b.pop.lines.length > 0) - (a.pop.lines.length > 0) || a.i - b.i);
  const quiet = rows.filter((r) => !r.pop.lines.length).length;
  $('#vsTagCount').textContent = tags.length ? `· ${tags.length}` : '';
  $('#vsTags').innerHTML = tags.length
    ? rows.map(({ t, pop }, k) => `<div class="vs-tag"${k >= SHOW_TAGS ? ' data-more hidden' : ''}>`
        + `<div class="vs-tag-top"><button type="button" class="htag${pop.hot ? ' official' : ''}" data-copy-text="#${esc(t)}" title="Copy #${esc(t)}">#${esc(t)}</button>`
        + `<button type="button" class="vs-ic" data-item="tag" data-key="${esc(t)}" title="History and ☆ Watch for #${esc(t)}" aria-label="History of #${esc(t)}">📈</button>`
        + `<a class="vs-ic" href="https://www.tiktok.com/tag/${encodeURIComponent(t)}" target="_blank" rel="noopener" title="#${esc(t)} on TikTok" aria-label="#${esc(t)} on TikTok">↗</a></div>`
        + (pop.lines.length ? `<div class="vs-pop">${pop.lines.map(esc).join('<br>')}</div>` : '')
        + '</div>').join('')
      + (rows.length > SHOW_TAGS ? `<button type="button" class="vs-more" data-more-tags>Show ${rows.length - SHOW_TAGS} more</button>` : '')
      + (quiet ? `<p class="muted vs-note">${quiet === tags.length ? 'None of these are' : `${quiet} of these aren't`} in your trend lists.</p>` : '')
    : '<span class="muted">No hashtags in the caption.</span>';
  $('#vsSound').innerHTML = s
    ? `<p class="vs-text">♪ <b>${esc(s.title)}</b>${s.author ? ` · ${esc(s.author)}` : ''}${s.original ? ' <span class="tag orig">Original / SFX</span>' : ''}</p>${soundPopularity(s) ? `<p class="vs-pop">${esc(soundPopularity(s))}</p>` : ''}${safeLink(s.url) ? `<a class="vs-link" href="${esc(s.url)}" target="_blank" rel="noopener">Open sound on ${PLATFORM_NAMES[v.platform]} ↗</a>` : ''}`
    : `<p class="muted vs-text">${v.platform === 'tiktok'
      ? "TikTok One doesn't share the sound. To copy it, open the video on TikTok and tap the sound name."
      : 'No sound information for this video.'}</p>`;
  $('#vsCreator').textContent = creator ? creator + creatorName : 'Unknown';
  document.querySelectorAll('#vidDialog [data-copy]').forEach((b) => (b.hidden = !vidCopy[b.dataset.copy]));
}
const safeLink = (u) => /^https:\/\//i.test(u || '');
// How popular a hashtag is, from the lists already pulled: Creative Center's trending hashtags,
// TikTok One's topics (per audience tag) and the videos on the dashboard. `hot`: in a trend list.
function tagPopularity(name) {
  const n = name.toLowerCase();
  const same = (h) => (h.name || '').toLowerCase() === n;
  const views = (h) => (h.views ? ` · ${fmt(h.views)} views` : h.posts ? ` · ${fmt(h.posts)} posts` : '');
  const lines = [];
  for (const h of (state.trends.hashtags || []).filter(same)) lines.push(`🔥 #${h.listRank || h.rank} trending hashtag${h.tag ? ` in ${h.tag}` : ''}${views(h)}`);
  for (const h of (state.trends.topics || []).filter(same)) lines.push(`🔥 #${h.listRank || h.rank} TikTok One topic${h.tag ? ` in ${h.tag}` : ''}${views(h)}`);
  const hot = lines.length > 0;
  const d = (state.hashtags || []).find(same);
  if (d?.videos) lines.push(`In ${d.videos} dashboard video${d.videos === 1 ? '' : 's'}${d.views ? ` · ${fmt(d.views)} views` : ''}`);
  return { hot, lines };
}
// A sound's place in the pulled sound lists (Creative Center's popular songs, YouTube music).
function soundPopularity(s) {
  const t = (s.title || '').toLowerCase();
  const hit = (state.sounds || []).find((x) => (s.id && String(x.id) === String(s.id)) || (t && (x.title || '').toLowerCase() === t));
  if (!hit) return '';
  return [`🔥 #${hit.rank} trending sound`, hit.videos && `in ${hit.videos} dashboard video${hit.videos === 1 ? '' : 's'}`, hit.totalViews && `${fmt(hit.totalViews)} views`].filter(Boolean).join(' · ');
}
async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Older browsers, or clipboard blocked: copy through a hidden text box.
    const t = Object.assign(document.createElement('textarea'), { value: text });
    btn.closest('dialog, body').append(t);
    t.select();
    document.execCommand('copy');
    t.remove();
  }
  const was = btn.innerHTML;
  btn.classList.add('copied');
  btn.textContent = '✓ Copied';
  setTimeout(() => { btn.innerHTML = was; btn.classList.remove('copied'); }, 1200);
}
$('#vidDialog').addEventListener('click', (e) => {
  if (e.target.closest('[data-more-tags]')) {
    $('#vsTags').querySelectorAll('[data-more]').forEach((r) => (r.hidden = false));
    return e.target.closest('[data-more-tags]').remove();
  }
  if (e.target.closest('#vsCapMore')) {
    const open = $('#vsCaption').classList.toggle('open');
    $('#vsCapMore').textContent = open ? 'Show less' : 'Show more';
    return;
  }
  const b = e.target.closest('[data-copy], [data-copy-text]');
  if (!b || b.classList.contains('copied')) return;
  copyText(b.dataset.copyText || vidCopy[b.dataset.copy] || '', b);
});
$('#vidClose').addEventListener('click', () => $('#vidDialog').close());
// Stop the video when the pop-up closes (button, Esc or clicking outside it).
$('#vidDialog').addEventListener('close', () => {
  $('#vidFrame').src = 'about:blank';
  const vid = $('#vidVideo');
  vid.onerror = null;
  vid.pause();
  vid.removeAttribute('src');
  vid.load();
});
$('#vidDialog').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-play]');
  // Ctrl/Shift/middle-click still opens the platform in a new tab.
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
  const v = findVideo(a.dataset.play);
  if (!v || !(embedOf(v) || directVideo(v))) return;
  e.preventDefault();
  openVideo(v);
});

/** A video by id: in the current lists, else its saved copy (Watching tab). */
const byId = (list) => new Map(list.map((x) => [x.id, x]).reverse());
const liveVideo = (id) => { for (const p of PLATFORMS) { const v = lookup(state.videos?.[p] || NONE, byId).get(id); if (v) return v; } };
function findVideo(id) {
  const live = liveVideo(id);
  if (live) return live;
  const w = savedVideo(id);
  if (w?.video) return { ...w.video, id: w.key, stats: w.video.stats || {} };
  // A video from the day shown in the 📦 Backup tab.
  return lookup(bk.all, byId).get(id) || null;
}
/**
 * A video card. `saved` is its entry in the watchlist when drawn in the Watching tab ({ at, live }).
 * `opts` (the 📦 Backup tab): rank (the place shown), foot (the footer's text), faded (why it's faded).
 */
/** "Today", "Yesterday" or "Sat 19 Dec": the day an earlier pull was made. */
function pulledOn(day) {
  const kl = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });
  if (day === kl(new Date())) return 'Today';
  if (day === kl(new Date(Date.now() - 864e5))) return 'Yesterday';
  return new Date(`${day}T12:00:00+08:00`).toLocaleDateString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', weekday: 'short', day: 'numeric', month: 'short' });
}
function videoCard(v, i, saved, opts = {}) {
  const s = v.sound;
  const on = watching('video', v.id);
  const saveBtn = `<button type="button" class="vsave${on ? ' on' : ''}" data-save-video="${esc(v.id)}" title="${on ? 'Saved in 👀 Watching: click to remove it' : 'Keep this video in 👀 Watching, even after it drops out of the trending lists'}">${on ? '★ Saved' : '☆ Save'}</button>`;
  const when = opts.foot ? opts.foot : saved
    ? `<span title="${saved.live ? 'Still in the trending videos: these are its newest numbers' : 'No longer in the trending videos: these are its numbers from when it was saved'}">Saved ${ago(saved.at) || ''}${saved.live ? ' · 🔥 trending' : ''}</span>`
    : v.fromDay
      ? `<span class="from-day" title="From the ${esc(pulledOn(v.fromDay))} pull: the newest pull brought fewer than 100, so the last few days' posts fill the list. Its numbers are from then.">📅 ${esc(pulledOn(v.fromDay))}</span><span>${ago(postedIso(v))}</span>`
      : `<span>${ago(postedIso(v))}</span>${v.velocity ? `<span class="velocity">🔥 ${fmt(v.velocity)}/hr</span>` : ''}`;
  const soundHtml = s
    ? `<a class="soundchip ${s.original ? 'original' : ''}" href="${esc(s.url || v.url)}" target="_blank" rel="noopener" title="${esc(s.title)}${s.author ? ' · ' + esc(s.author) : ''}">${s.original ? '🎙' : '♪'} <span>${esc(s.title)}${s.author ? ' · ' + esc(s.author) : ''}</span></a>`
    : '';
  // pic: the server's own small copy (Instagram and Facebook), which outlives the CDN link; that link is then the fallback.
  const thumb = v.pic || media(v.thumbnail) || media(igPicture(v));
  const thumbFallback = v.pic ? v.thumbnail || igPicture(v) || '' : v.thumbnailFallback || (v.thumbnail && igPicture(v) !== v.thumbnail ? igPicture(v) : '');
  return `<article class="vcard${opts.faded ? ' faded' : ''}"${opts.faded ? ` title="${esc(opts.faded)}"` : ''}>
    <a class="thumb" href="${esc(v.url)}" target="_blank" rel="noopener"${embedOf(v) || directVideo(v) ? ` data-play="${esc(v.id)}" title="Play here (Ctrl+click opens ${PLATFORM_NAMES[v.platform]})"` : ''}>
      ${thumb ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(thumb)}" data-fb="${esc(media(thumbFallback))}" alt="" onerror="if (this.dataset.fb) { this.src = this.dataset.fb; this.dataset.fb = ''; } else this.remove()">` : ''}
      ${!thumb && v.caption ? `<span class="textpost">${esc(v.caption.slice(0, 400))}</span>` : '<span class="noimg">▶</span>'}
      ${thumb && v.caption ? `<span class="textpost fb-text">${esc(v.caption.slice(0, 400))}</span>` : ''}
      ${saved ? '' : `<span class="rank">#${opts.rank ?? i + 1}</span>`}
      <span class="pbadge ${v.platform}">${{ instagram: 'IG', facebook: 'FB', youtube: v.isShort ? 'YT Shorts' : 'YouTube', tiktok: 'TikTok' }[v.platform]}</span>
      <div class="overlay-stats">
        ${v.stats.views ? `<span>▶ ${fmt(v.stats.views)}</span>` : ''}
        <span>♥ ${fmt(v.stats.likes)}</span>
        <span>💬 ${fmt(v.stats.comments)}</span>
        ${v.stats.shares ? `<span>↗ ${fmt(v.stats.shares)}</span>` : ''}
      </div>
    </a>
    <div class="vbody">
      <div class="author"><span class="aname">${creatorUrl(v) ? `<a href="${esc(creatorUrl(v))}" target="_blank" rel="noopener" title="Creator's page">${esc(v.author?.name || v.author?.handle)}</a>` : esc(v.author?.name || v.author?.handle || 'Unknown')}${v.author?.handle && v.author.handle !== v.author.name ? ` <span class="muted">@${esc(v.author.handle)}</span>` : ''}</span>${opts.foot ? '' : followBtn(v)}</div>
      <div class="caption" title="${esc(v.caption)}">${esc(v.caption) || '<i>No caption</i>'}</div>
      ${!v.keyword && v.platform !== 'tiktok' && videoTags(v).length ? `<div class="vkw" title="${v.platform === 'youtube' ? "YouTube's category for it" : 'Where the pull found it'}">🏷 ${esc(videoTags(v)[0])}</div>` : ''}
      ${v.keyword ? `<div class="vkw" title="TikTok One showed it for the keyword “${esc(v.keyword)}”${v.tags?.length ? ` (${esc(v.tags.join(', '))})` : ''}">🔑 ${esc(v.keyword)}${v.tags?.length ? ` · 🏷 ${esc(v.tags[0])}` : ''}</div>` : ''}
      ${soundHtml}
      <div class="vfoot">${when}${saveBtn}</div>
    </div>
  </article>`;
}

/**
 * What "Remove" takes off the dashboard: with a TikTok tag chosen, that tag's TikTok videos only
 * (the tag doesn't apply to other platforms); otherwise every video in the chosen platform tab.
 */
function removable() {
  const tag = ttTag();
  const list = tag ? allVideos().filter((v) => v.platform === 'tiktok') : allVideos();
  const where = tag ? `TikTok videos tagged "${tag}"` : ui.platform === 'all' ? 'videos (all platforms)' : `${PLATFORM_NAMES[ui.platform]} videos`;
  return { list, where: POSTED_DAYS[ui.posted] ? `${where} posted in ${POSTED_NAMES[ui.posted]}` : where };
}

function renderVideos() {
  const rm = removable();
  $('#removeVideos').hidden = !rm.list.length;
  $('#removeVideos').textContent = `🧹 Remove ${rm.list.length}`;
  $('#removeVideos').title = `Take these ${rm.list.length} ${rm.where} off the dashboard. They stay saved in the backup. Needs the refresh password.`;
  $('#restoreVideos').hidden = !state.removedVideos;
  $('#restoreVideos').textContent = `↩ Restore ${state.removedVideos || ''}`;
  // 🏷 Every platform's tags (the ones in view), and ⭐ Followed when anyone is followed.
  const groups = tagGroups();
  const f = follows();
  const anyFollowed = ['instagram', 'facebook', 'youtube', 'tiktok'].some((p) => (f[p] || []).length);
  $('#ttTagSel').hidden = !groups.length && !anyFollowed;
  $('#ttTagSel').innerHTML = `<option value="">🏷 All tags</option>${anyFollowed ? '<option value="followed">⭐ Followed creators</option>' : ''}${
    groups.map((g) => `<optgroup label="${esc(PLATFORM_NAMES[g.p])}">${g.tags.map((t) => `<option value="${esc(`${g.p}|${t}`)}">🏷 ${esc(t)}</option>`).join('')}</optgroup>`).join('')}`;
  $('#ttTagSel').value = ttTag() ? `tiktok|${ttTag()}` : vTag();
  $('#ttTagSel').classList.toggle('on', !!(ttTag() || vTag()));
  $('#untagBtn').hidden = !ttTag();
  $('#untagBtn').title = `Take the tag "${ttTag()}" off its pulls (videos, topics, hashtags, songs). Nothing is deleted. Needs the refresh password.`;
  const anyConnected = PLATFORMS.some((k) => state.providers[k]?.connected);
  const list = allVideos();
  const total = POSTED_DAYS[ui.posted] ? allVideos({ anyTime: true }).length : list.length;
  $('#videoCount').textContent = total > list.length ? `· ${list.length} of ${total}` : list.length ? `· ${list.length}` : '';
  $('#postedSel').classList.toggle('on', !!POSTED_DAYS[ui.posted]);
  // Imported TikTok videos show even when no video source is connected.
  if (!anyConnected && !total) return ($('#videos').innerHTML = setupCard());
  if (!list.length && total) {
    return ($('#videos').innerHTML = `<div class="empty" style="grid-column:1/-1">None of these ${total} videos were posted in ${POSTED_NAMES[ui.posted]}.<br><button type="button" class="btn" data-posted-any>📅 Show any time</button></div>`);
  }
  if (!list.length && vTag() === 'followed') {
    const where = ui.platform === 'all' ? '' : ` on ${PLATFORM_NAMES[ui.platform]}`;
    return ($('#videos').innerHTML = `<div class="empty" style="grid-column:1/-1">No videos from creators you follow${esc(where)} right now.<br>Press <b>＋ Follow</b> on a card to follow one. Instagram and Facebook posts come with the next pull; TikTok videos when you click 📥 on the creator's TikTok page.<br><button type="button" class="btn" data-tag-all>🏷 Show all</button></div>`);
  }
  if (!list.length) {
    const platforms = ui.platform === 'all' ? PLATFORMS : [ui.platform];
    const running = platforms.some((k) => state.sources[k].running);
    const errors = platforms.map((k) => state.sources[k].error && `${LABEL[k]}: ${state.sources[k].error}`).filter(Boolean);
    const notConn = platforms.filter((k) => k !== 'tiktok' && !state.providers[k].connected).map((k) => `${LABEL[k]}: ${state.providers[k].hint}`);
    if (running) return ($('#videos').innerHTML = Array(8).fill('<div class="skeleton"></div>').join(''));
    return ($('#videos').innerHTML = `<div class="empty" style="grid-column:1/-1">No videos yet.<br>${[...errors, ...notConn].map(esc).join('<br>')}</div>`);
  }
  $('#videos').innerHTML = list.slice(0, 120).map((v, i) => videoCard(v, i)).join('');
}

// ── Platform buttons for the Sounds and Hashtags panels ──
/** Fills a panel's All / TikTok / Instagram / Facebook / YouTube buttons. Empty platforms are dimmed; `what` names the count shown on hover. */
function platformSeg(el, key, counts, what = '') {
  el.innerHTML = ['all', ...PLATFORMS].map((p) => `<button type="button" data-v="${p}" class="${ui[key] === p ? 'on' : ''}${p !== 'all' && !counts[p] ? ' none' : ''}"${what ? ` title="${counts[p] || 0} ${what}"` : ''}>${p === 'all' ? 'All' : PLATFORM_NAMES[p]}</button>`).join('');
}
/** Why a platform has nothing in a panel. */
function platformEmpty(p, what) {
  const name = PLATFORM_NAMES[p];
  if (p === 'tiktok') return `No TikTok ${what} yet. They come from your TikTok pulls.`;
  return state.providers[p]?.connected ? `No ${name} ${what} in the current videos.` : `${name} isn't connected, so there are no ${name} ${what} yet.`;
}
/** A list item's video count (and views) on one platform, or on all of them. */
const onPlatform = (x, p) => (p === 'all' ? { videos: x.videos || 0, views: x.totalViews ?? x.views ?? 0 } : { videos: x.byPlatform?.[p]?.videos || 0, views: x.byPlatform?.[p]?.views || 0 });
const byPlatformCount = (list, p) => (p === 'all' ? list : [...list].sort((a, b) => onPlatform(b, p).videos - onPlatform(a, p).videos));
// ── "Show all" buttons: lists show their top part until opened (until the page is reloaded) ──
const opened = new Set();
const capped = (key, list, max) => (opened.has(key) ? list : list.slice(0, max));
const moreBtn = (key, total, max) => (total > max
  ? `<button type="button" class="morebtn" data-more="${esc(key)}">${opened.has(key) ? 'Show less' : `Show all ${total} (+${total - max})`}</button>`
  : '');
document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-more]');
  if (!b) return;
  const key = b.dataset.more;
  if (opened.has(key)) opened.delete(key);
  else opened.add(key);
  render();
});

for (const [sel, key] of [['#soundPlatform', 'soundPlatform'], ['#tagPlatform', 'tagPlatform'], ['#watchPlatform', 'watchPlatform']]) {
  $(sel).addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    ui[key] = b.dataset.v;
    saveUi();
    render();
  });
}

function renderSounds() {
  const p = ui.soundPlatform;
  const ofKind = state.sounds.filter((s) => ui.soundKind === 'all' || s.kind === ui.soundKind);
  platformSeg($('#soundPlatform'), 'soundPlatform', Object.fromEntries(['all', ...PLATFORMS].map((x) => [x, x === 'all' ? ofKind.length : ofKind.filter((s) => s.platforms?.includes(x)).length])), 'sounds');
  const list = byPlatformCount(p === 'all' ? ofKind : ofKind.filter((s) => s.platforms?.includes(p)), p);
  if (!list.length && p !== 'all') {
    $('#sounds').innerHTML = `<div class="empty">${esc(platformEmpty(p, 'sounds'))}</div>`;
    return;
  }
  if (!list.length) {
    $('#sounds').innerHTML = `<div class="empty">${['tiktok', 'instagram', 'youtube'].some((k) => state.providers[k].connected) ? 'Sounds appear after the first refresh.' : 'Connect YouTube (free) for Malaysia\'s trending music, or TikTok/Instagram for the sounds used in trending videos.'}</div>`;
    return;
  }
  const playing = $('#player').dataset.src;
  const moreKey = `sounds:${p}:${ui.soundKind}`;
  $('#sounds').innerHTML = capped(moreKey, list, 60).map((s, i) => {
    // With a platform chosen, the counts are that platform's videos only.
    const on = onPlatform(s, p);
    const audio = media(s.audioUrl);
    const link = s.url || s.examples?.[0]?.url || '#';
    return `<div class="srow">
      <span class="n">${i + 1}</span>
      <a class="scover" href="${esc(link)}" target="_blank" rel="noopener">${s.cover && !badCovers.has(media(s.cover)) ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(media(s.cover))}" alt="" onerror="coverFailed(this, '${s.original ? '🎙' : '♪'}')">` : s.original ? '🎙' : '♪'}</a>
      <div style="min-width:0">
        <a class="stitle" href="${esc(link)}" target="_blank" rel="noopener" title="${esc(s.title)}">${esc(s.title)}</a>
        <div class="smeta">
          ${s.trendRank ? `<span class="tag hot">${s.creativeCenter ? 'TT' : 'MY'} #${s.trendRank}</span>` : ''}
          ${s.ytRank ? `<span class="tag hot">YT MY #${s.ytRank}</span>` : ''}
          ${s.move === 'new' ? '<span class="tag mvnew" title="New in the music library since the previous pull">NEW</span>' : ''}
          ${s.original ? '<span class="tag orig">Original / SFX</span>' : ''}
          ${(s.platforms || []).map((p) => `<span class="tag ${{ instagram: 'ig', youtube: 'yt', tiktok: 'tt' }[p]}">${{ instagram: 'IG', youtube: 'YT', tiktok: 'TT' }[p]}</span>`).join('')}
          ${esc(s.author || '')}
        </div>
        <div class="smeta">${on.videos ? `${on.videos} trending video${on.videos > 1 ? 's' : ''}${on.views ? ' · ' + fmt(on.views) + ' views' : ''}` : s.ytRank ? `Trending music video · ${fmt(s.totalViews)} views` : s.creativeCenter ? `TikTok Creative Center${s.commercial ? ' · OK for business use' : ''}` : 'Trending on TikTok Explore'}</div>
      </div>
      <div class="sacts">
        <button type="button" class="star${watching('sound', s.key) ? ' on' : ''}" data-watch-sound="${esc(s.key)}" title="${watching('sound', s.key) ? 'Watching: click to unpin' : 'Watch this sound'}" aria-label="${watching('sound', s.key) ? 'Unpin' : 'Watch'}">${watching('sound', s.key) ? '★' : '☆'}</button>
        ${s.histKey ? `<button type="button" class="star" data-item="sound" data-key="${esc(s.key)}" title="Its place day by day" aria-label="History">📈</button>` : ''}
        ${audio ? `<button class="play ${playing === audio ? 'on' : ''}" data-audio="${esc(audio)}" aria-label="Preview">${playing === audio ? '❚❚' : '▶'}</button>` : ''}
      </div>
    </div>`;
  }).join('') + moreBtn(moreKey, list.length, 60);
}

function renderHashtags() {
  // TikTok's own lists (trending hashtags, TikTok One topics, creators) show under All and TikTok;
  // "In current trending videos" is filtered to the chosen platform's videos.
  const p = ui.tagPlatform;
  const tiktokToo = p === 'all' || p === 'tiktok';
  const allDerived = state.hashtags || [];
  const fromVideos = (x) => allDerived.filter((h) => h.platforms?.includes(x)).length;
  platformSeg($('#tagPlatform'), 'tagPlatform', {
    all: 1,
    tiktok: (state.trends.hashtags?.length || 0) + (state.trends.topics?.length || 0) + (state.trends.creators?.length || 0) + fromVideos('tiktok'),
    instagram: fromVideos('instagram'), facebook: fromVideos('facebook'), youtube: fromVideos('youtube'),
  });
  const official = tiktokToo ? state.trends.hashtags || [] : [];
  const creators = tiktokToo ? state.trends.creators || [] : [];
  const derived = byPlatformCount(p === 'all' ? allDerived : allDerived.filter((h) => h.platforms?.includes(p)), p);
  let html = '';
  const tagList = (key, list, max = 30) => `<div class="tags">${capped(key, list, max).map((h) =>
    `<a class="htag official${watching('tag', h.name) ? ' watched' : ''}" target="_blank" rel="noopener" data-item="tag" data-key="${esc(h.name)}" title="${esc([h.category, moveTitle(h.move), 'Click for its history and ☆ Watch · Ctrl+click opens TikTok'].filter(Boolean).join(' · '))}" href="https://www.tiktok.com/tag/${encodeURIComponent(h.name)}">${watching('tag', h.name) ? '<i class="star-on">★</i>' : ''}#${esc(h.name)}${moveBadge(h.move)}${h.posts ? `<small>${fmt(h.posts)} posts</small>` : h.views ? `<small>${fmt(h.views)} views</small>` : ''}</a>`).join('')}${moreBtn(key, list.length, max)}</div>`;
  // Tagged imports (TikTok One's audience categories) get one group per tag, or only the chosen tag.
  const tagged = (title, list, type) => {
    const tags = state.trends.imports?.[type]?.tags || [];
    if (!tags.length) {
      const shown = byMove(list);
      const sum = moveSummary(type, '');
      return `<div class="subhead">${title} · ${esc(importLabel(type))}</div>${sum ? `<div class="mvline">${sum}</div>` : ''}${shown.length ? tagList(`${type}:${ui.tagMove}`, shown, state.trends.imports?.[type]?.pulls > 1 ? 60 : 30) : '<div class="muted mvline">None.</div>'}`;
    }
    const pick = ttTag();
    const groups = pick ? tags.filter((t) => t.tag === pick) : [...tags, { tag: null }];
    return `<div class="subhead">${title} · ${esc(importLabel(type))}</div>${tagPicker()}` + groups.map((g) => {
      const items = byMove(list.filter((h) => (h.tag || null) === g.tag));
      const sum = moveSummary(type, g.tag);
      return items.length ? `<div class="tag-head">🏷 ${esc(g.tag || 'No tag')}${g.at ? ` · pulled ${esc(ago(g.at))}` : ''}${sum ? ` · ${sum}` : ''}</div>${tagList(`${type}:${g.tag || ''}:${ui.tagMove}`, items, pick ? 60 : 15)}` : '';
    }).join('');
  };
  // New / Rising / Falling, once there's an earlier pull to compare with.
  const movable = [...official, ...(tiktokToo ? state.trends.topics || [] : [])];
  if (movable.some((h) => h.move !== undefined)) {
    const n = (k) => movable.filter(MOVE_FILTERS[k]).length;
    html += `<div class="seg small mvseg" role="group" aria-label="Movement since the previous pull">${[['all', 'All'], ['new', `New ${n('new')}`], ['up', `Rising ${n('up')}`], ['down', `Falling ${n('down')}`]].map(([k, label]) =>
      `<button type="button" data-move="${k}" class="${(MOVE_FILTERS[ui.tagMove] ? ui.tagMove : 'all') === k ? 'on' : ''}">${label}</button>`).join('')}</div>`;
  } else if (ui.tagMove !== 'all') ui.tagMove = 'all';
  if (official.length) {
    const fromApi = state.providers.tiktok.connected && state.sources.tiktokTrends?.updatedAt;
    html += fromApi ? `<div class="subhead">TikTok trending hashtags · Malaysia, 7 days</div>${tagList('hashtags', official)}` : tagged('TikTok trending hashtags', official, 'hashtags');
  }
  const topics = tiktokToo ? state.trends.topics || [] : [];
  if (topics.length) html += tagged('TikTok One trending topics', topics, 'topics');
  if (creators.length) {
    html += `<div class="subhead">TikTok creators · ${esc(importLabel('creators'))}</div><div class="tags">${capped('creators', creators, 20).map((c) =>
      `<a class="htag official" target="_blank" rel="noopener" href="${esc(c.url)}" title="${esc(c.handle ? '@' + c.handle : c.name)}">${esc(c.name)}${c.followers ? `<small>${fmt(c.followers)}</small>` : ''}</a>`).join('')}${moreBtn('creators', creators.length, 20)}</div>`;
  }
  if (derived.length) {
    // Which videos were counted: YouTube's chart, TikTok pulls, … (the number on a chip is how many use the tag).
    const from = (p === 'all' ? [...new Set(derived.flatMap((h) => h.platforms || []))] : [p]).map((x) => (x === 'tiktok' ? 'TikTok pulls' : x === 'youtube' ? 'YouTube trending chart (up to 200)' : PLATFORM_NAMES[x] || x));
    html += `<div class="subhead">In current trending videos${from.length ? ` · ${esc(from.join(' + '))}` : ''}</div><div class="tags">${capped(`derived:${p}`, derived, 30).map((h) => {
      // With a platform chosen, the number is how many of that platform's videos use the tag.
      const on = onPlatform(h, p);
      return `<button type="button" class="htag${watching('tag', h.name) ? ' watched' : ''}" data-item="tag" data-key="${esc(h.name)}" title="Used in ${on.videos} video${on.videos === 1 ? '' : 's'}${on.views ? ` · ${fmt(on.views)} views` : ''}${h.platforms?.length ? ` · ${esc(h.platforms.map((x) => PLATFORM_NAMES[x] || x).join(', '))}` : ''} · Click to ☆ Watch">${watching('tag', h.name) ? '<i class="star-on">★</i>' : ''}#${esc(h.name)}<small>${on.videos}</small></button>`;
    }).join('')}${moreBtn(`derived:${p}`, derived.length, 30)}</div>`;
  }
  if (!html && p !== 'all') {
    $('#hashtags').innerHTML = `<div class="empty">${esc(platformEmpty(p, 'hashtags'))}</div>`;
    return;
  }
  if (tiktokToo && !state.providers.tiktok.connected) {
    html += `<div class="subhead">TikTok · free import from Creative Center</div><div class="cc-links">
      <button class="htag official" data-ttimport>📥 How to import TikTok trends</button>
      <a class="htag" target="_blank" rel="noopener" href="${CC_PAGES.hashtags}">Open Creative Center ↗</a></div>`;
  }
  $('#hashtags').innerHTML = html || '<div class="empty">Hashtags appear once social sources are connected.</div>';
}

function renderSearchTrends() {
  const items = state.searchTrends || [];
  if (!items.length) {
    $('#searchTrends').innerHTML = `<li class="empty" style="display:block">${esc(state.sources.searchTrends?.error || 'Loading…')}</li>`;
    return;
  }
  $('#searchTrends').innerHTML = items.slice(0, 20).map((t) => `<li>
    <div style="min-width:0"><a class="q" href="${esc(t.searchUrl)}" target="_blank" rel="noopener">${esc(t.query)}</a>
      ${t.news[0] ? `<a class="ctx" href="${esc(t.news[0].url)}" target="_blank" rel="noopener" title="${esc(t.news[0].title)}">${esc(t.news[0].source || '')}: ${esc(t.news[0].title)}</a>` : ''}</div>
    <span class="traffic">${esc(t.traffic)}</span>
  </li>`).join('');
}

// Google News names the same outlet a few ways; these become one.
const OUTLET_ALIAS = { 'NST Online': 'New Straits Times', 'The Star Online': 'The Star', 'FMT': 'Free Malaysia Today', 'Kosmo Online': 'Kosmo', 'Malaysiakini.com': 'Malaysiakini', 'Berita Harian Online': 'Berita Harian', 'Bernama.com': 'Bernama' };
const outletOf = (n) => OUTLET_ALIAS[n.source] || n.source || 'Unknown';
// Fixed colours for the outlets that come up most; others get one from the palette, always the same for the same name.
const OUTLET_COLOR = {
  'Free Malaysia Today': '#e8542f', 'Malay Mail': '#1f8fd6', 'New Straits Times': '#2563c9', 'Bernama': '#d4a21a',
  'The Star': '#d9263c', 'Malaysiakini': '#16a37b', 'Harian Metro': '#e0742a', 'Berita Harian': '#2a9d8f',
  'Astro Awani': '#9b4dca', 'Utusan Malaysia': '#c0392b', 'Sinar Harian': '#e8b31a', 'The Edge Malaysia': '#3c7d3a',
  'CNA': '#b5223b', 'Reuters': '#f27b19', 'The Sun Malaysia': '#f2a516',
};
const OUTLET_PALETTE = ['#e8542f', '#1f8fd6', '#16a37b', '#9b4dca', '#d4a21a', '#d9356f', '#2a9d8f', '#6b7fd7', '#c26a2c', '#5a9e3b'];
function outletColor(name) {
  if (OUTLET_COLOR[name]) return OUTLET_COLOR[name];
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return OUTLET_PALETTE[h % OUTLET_PALETTE.length];
}
const viaNote = (n) => (/^Google News/.test(n.feed || '') ? ` · found through ${n.feed}` : '');
const outletTag = (name, n) => `<span class="outlet" style="--oc:${outletColor(name)}" title="Published by ${esc(name)}${n ? esc(viaNote(n)) : ''}">${esc(name)}</span>`;
const OTHERS = '__others';
const NEWS_SHOWN = 48;
const PER_OUTLET = 6;

function renderNews() {
  const all = state.news.filter((n) => ui.lang === 'all' || n.lang === ui.lang);
  if (!all.length) {
    const s = state.sources.news;
    $('#newsCount').textContent = '';
    $('#newsOutlets').innerHTML = '';
    $('#news').className = 'news-wrap';
    $('#news').innerHTML = `<div class="empty">${s.running || !s.updatedAt ? 'Loading headlines…' : esc(s.error || 'No headlines')}</div>`;
    return;
  }
  // Outlets with one headline share an "Other outlets" chip, so the row stays short.
  const counts = new Map();
  for (const n of all) counts.set(outletOf(n), (counts.get(outletOf(n)) || 0) + 1);
  const main = [...counts].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const others = [...counts].filter(([, c]) => c < 2).map(([k]) => k);
  const isOther = (n) => others.includes(outletOf(n));
  if (ui.newsOutlet !== 'all' && ui.newsOutlet !== OTHERS && !counts.has(ui.newsOutlet)) ui.newsOutlet = 'all';
  if (ui.newsOutlet === OTHERS && !others.length) ui.newsOutlet = 'all';
  const chip = (key, label, n, color) => `<button type="button" class="chip${ui.newsOutlet === key ? ' on' : ''}" data-outlet="${esc(key)}"${color ? ` style="--oc:${color}"` : ''}>${color ? '<i class="odot"></i>' : ''}${esc(label)} <small>${n}</small></button>`;
  $('#newsOutlets').innerHTML = chip('all', 'All outlets', all.length)
    + main.map(([k, c]) => chip(k, k, c, outletColor(k))).join('')
    + (others.length ? chip(OTHERS, 'Other outlets', others.length) : '');

  const items = ui.newsOutlet === 'all' ? all : all.filter((n) => (ui.newsOutlet === OTHERS ? isOther(n) : outletOf(n) === ui.newsOutlet));
  $('#newsCount').textContent = items.length !== all.length ? `· ${items.length} of ${all.length} headlines` : `· ${all.length} headlines from ${counts.size} outlet${counts.size === 1 ? '' : 's'}`;

  if (ui.newsView === 'outlet') {
    // One column per outlet, busiest first; singletons go together at the end.
    const groups = new Map();
    for (const n of items) {
      const g = isOther(n) ? OTHERS : outletOf(n);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(n);
    }
    const order = [...groups.keys()].sort((a, b) => (a === OTHERS) - (b === OTHERS) || groups.get(b).length - groups.get(a).length);
    $('#news').className = 'news-outlet-grid';
    $('#news').innerHTML = order.map((g) => {
      const list = groups.get(g);
      const name = g === OTHERS ? 'Other outlets' : g;
      return `<section class="ogroup" style="--oc:${g === OTHERS ? 'var(--muted)' : outletColor(g)}">
        <h3><i class="odot"></i>${esc(name)} <small>${list.length}</small></h3>
        <ul>${list.slice(0, PER_OUTLET).map((n) => `<li class="${flashNews.has(n.id) ? 'fresh' : ''}"><a href="${esc(n.url)}" target="_blank" rel="noopener">
          <span class="ntitle">${freshNews.has(n.id) ? '<span class="new">NEW</span>' : ''}${esc(n.title)}</span>
          <span class="nmeta">${g === OTHERS ? `${outletTag(outletOf(n), n)} · ` : ''}${n.publishedAt ? ago(n.publishedAt) : 'time not given'}</span>
        </a></li>`).join('')}</ul>
        ${list.length > PER_OUTLET ? `<button type="button" class="morebtn" data-outlet-all="${esc(g)}">All ${list.length} from ${esc(name)}</button>` : ''}
      </section>`;
    }).join('');
  } else {
    $('#news').className = 'news-wrap';
    $('#news').innerHTML = `<ul class="news-cards">${capped('news', items, NEWS_SHOWN).map((n) => {
      const name = outletOf(n);
      return `<li class="${flashNews.has(n.id) ? 'fresh' : ''}" style="--oc:${outletColor(name)}"><a href="${esc(n.url)}" target="_blank" rel="noopener" class="${n.image ? '' : 'noimg'}">
        <div>
          <div class="nmeta">${outletTag(name, n)} · ${n.publishedAt ? ago(n.publishedAt) : 'time not given'}</div>
          <div class="ntitle">${freshNews.has(n.id) ? '<span class="new">NEW</span>' : ''}${esc(n.title)}</div>
        </div>
        ${n.image ? `<img class="nimg" loading="lazy" referrerpolicy="no-referrer" src="${esc(n.image)}" alt="" onerror="this.parentElement.classList.add('noimg');this.remove()">` : ''}
      </a></li>`;
    }).join('')}</ul>${moreBtn('news', items.length, NEWS_SHOWN)}`;
  }
  flashNews = new Set();
}

function trackNewNews() {
  let added = 0;
  for (const n of state.news) {
    if (!seenNews.has(n.id)) {
      seenNews.add(n.id);
      if (!firstNewsLoad) { freshNews.add(n.id); flashNews.add(n.id); added++; }
    }
  }
  if (state.news.length) firstNewsLoad = false;
  if (added) {
    toast(`📰 ${added} new headline${added > 1 ? 's' : ''}`);
    setTimeout(() => freshNews.clear(), 10 * 60_000);
  }
}

function render() {
  if (!state) return;
  if (ui.tab === 'backup') renderBackup();
  renderStatus();
  renderReminder();
  renderWatch();
  renderVideos();
  loadWeekly();
  renderSounds();
  renderHashtags();
  renderSearchTrends();
  renderNews();
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 3500);
}

// ── Live connection ──────────────────────────────────────────────────
// The stream only says "changed"; the page then downloads the (compressed) state.
// A tab in the background waits until it's looked at again, so it downloads once, not every few minutes.
const sync = { want: 0, have: 0, loading: false };
async function loadState() {
  if (sync.loading || document.hidden || sync.have >= sync.want) return;
  sync.loading = true;
  const target = sync.want;
  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    // Signed out (or the session ended): to the sign-in page, and back here after.
    if (res.status === 401) return toLogin();
    if (!res.ok) throw new Error(res.status);
    const next = await res.json();
    const prevVideos = state ? Object.values(state.videos).flat().length : null;
    state = next;
    sync.have = target;
    trackNewNews();
    const nowVideos = Object.values(state.videos).flat().length;
    // Not right after Remove / Restore, whose own message says what changed.
    if (prevVideos !== null && nowVideos && prevVideos !== nowVideos && !(Date.now() - removedAt < 5000) && Date.now() > quietUntil) toast(`🎬 Trending videos updated (${nowVideos})`);
    render();
  } catch {
    // Try again in 10 s (or with the next notice).
    sync.loading = false;
    setTimeout(loadState, 10_000);
    return;
  }
  sync.loading = false;
  // Another change came in while this one downloaded.
  if (sync.have < sync.want) loadState();
}
document.addEventListener('visibilitychange', loadState);

function connect() {
  const es = new EventSource('/api/stream?v=2');
  const live = $('#live');
  es.addEventListener('changed', () => {
    // Versions restart when the server does, so any notice means "fetch again".
    sync.want += 1;
    loadState();
  });
  es.onopen = () => { live.className = 'live'; live.querySelector('span').textContent = 'Live'; };
  es.onerror = () => {
    live.className = 'live off';
    live.querySelector('span').textContent = 'Reconnecting…';
    // The browser gives up when the server refuses the stream (signed out, a share link turned off) or answers
    // with an error page (Render while it wakes up). Ask for the state (a refused one goes to the sign-in page)
    // and connect again in 10 s.
    if (es.readyState !== EventSource.CLOSED) return;
    setTimeout(() => { sync.want += 1; loadState(); connect(); }, 10_000);
  };
}

// ── Controls ─────────────────────────────────────────────────────────
function bindSeg(sel, key) {
  const el = $(sel);
  const sync = () => el.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === ui[key]));
  sync();
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    ui[key] = b.dataset.v;
    saveUi();
    sync();
    render();
  });
}
bindSeg('#platformFilter', 'platform');
bindSeg('#soundFilter', 'soundKind');
bindSeg('#langFilter', 'lang');
bindSeg('#newsView', 'newsView');
bindSeg('#watchGroup', 'watchGroup');
$('#newsOutlets').addEventListener('click', (e) => {
  const b = e.target.closest('[data-outlet]');
  if (!b) return;
  ui.newsOutlet = b.dataset.outlet;
  saveUi();
  renderNews();
});
// "All 25 from …" under an outlet's column: that outlet's headlines, newest first.
$('#news').addEventListener('click', (e) => {
  const b = e.target.closest('[data-outlet-all]');
  if (!b) return;
  ui.newsOutlet = b.dataset.outletAll;
  ui.newsView = 'latest';
  saveUi();
  $('#newsView').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.v === 'latest'));
  renderNews();
  $('.news-panel').scrollIntoView({ block: 'start', behavior: 'smooth' });
});
$('#sortBy').value = ui.sort;
$('#sortBy').addEventListener('change', (e) => { ui.sort = e.target.value; saveUi(); render(); });
const setPosted = (v) => { ui.posted = POSTED_DAYS[v] ? v : 'any'; $('#postedSel').value = ui.posted; saveUi(); render(); };
$('#postedSel').value = POSTED_DAYS[ui.posted] ? ui.posted : 'any';
$('#postedSel').addEventListener('change', (e) => setPosted(e.target.value));
$('#videos').addEventListener('click', (e) => {
  if (e.target.closest('[data-posted-any]')) setPosted('any');
  if (e.target.closest('[data-tag-all]')) pickVideoTag('');
});
$('#ttTagSel').addEventListener('change', (e) => pickVideoTag(e.target.value));
$('#hashtags').addEventListener('click', (e) => { const b = e.target.closest('[data-tttag]'); if (b) setTtTag(b.dataset.tttag); });

// ── 📦 Backup tab: what the backup (a private GitHub Gist) holds, day by day ──
// Today comes from the server's own copy (no call to GitHub, so it opens at once); GitHub is read only when
// "📅 Earlier days" is pressed (the list of days) and when one of them is picked (that day).
const bk = { data: null, day: '', at: 0, busy: false, error: '', days: null, daysBusy: false, vids: {}, all: [] };
async function loadBackup(day = bk.day) {
  bk.busy = true;
  bk.error = '';
  renderBackup();
  try {
    const r = await fetch(`/api/import/backup${day ? `?day=${encodeURIComponent(day)}` : ''}`);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `The server answered ${r.status}.`);
    bk.data = d;
    bk.day = day;
    bk.at = Date.now();
    // Each platform's videos, made once per day loaded (cards, play and ☆ Save look them up here).
    bk.vids = Object.fromEntries(PLATFORMS.map((p) => [p, p === 'tiktok' ? d.lists?.videos?.items || [] : (d.platforms?.[p]?.videos || []).map((v) => ({ ...v, platform: p }))]));
    bk.all = Object.values(bk.vids).flat();
  } catch (e) {
    bk.error = e.message || 'Could not reach the server.';
  }
  bk.busy = false;
  renderBackup();
}
async function loadBackupDays() {
  bk.daysBusy = true;
  renderBackup();
  try {
    const r = await fetch('/api/import/backup/days');
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `The server answered ${r.status}.`);
    bk.days = d.days || [];
  } catch (e) {
    toast(e.message || 'Could not read the earlier days.');
  }
  bk.daysBusy = false;
  renderBackup();
}
const MY_DAY = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });
/** "Today · 21 Dec 2026", "Yesterday · 20 Dec 2026", "Sat, 19 Dec 2026". */
function bkDayLabel(day) {
  const date = new Date(`${day}T12:00:00+08:00`);
  const nice = date.toLocaleDateString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', year: 'numeric' });
  if (day === MY_DAY(new Date())) return `Today · ${nice}`;
  if (day === MY_DAY(new Date(Date.now() - 864e5))) return `Yesterday · ${nice}`;
  return `${date.toLocaleDateString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', weekday: 'short' })}, ${nice}`;
}
const bkClock = (iso) => new Date(iso).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
/** How many things a platform has that day: TikTok's lists, or the videos (and YouTube's music chart). */
function bkCount(p) {
  const d = bk.data;
  if (!d) return 0;
  if (p === 'tiktok') return Object.values(d.lists || {}).reduce((n, l) => n + (l.items?.length || 0), 0);
  return (d.platforms?.[p]?.videos?.length || 0) + (d.platforms?.[p]?.music?.length || 0);
}
/** The footer and place of a backup card: TikTok's tag and pull, or the best place reached that day. */
function bkCardOpts(v, i, p) {
  if (p === 'tiktok') {
    return {
      rank: v.rank ?? i + 1,
      foot: `<span title="${esc(v.pulledAt ? `Pulled ${bkClock(v.pulledAt)}` : '')}">${v.tag ? `🏷 ${esc(v.tag)}` : 'TikTok pull'}${v.keyword ? ` · 🔑 ${esc(v.keyword)}` : ''}${v.pulledAt ? ` · ${ago(v.pulledAt)}` : ''}</span>`,
      faded: v.removed ? 'Removed from the dashboard with 🧹. Still kept in the backup.' : '',
    };
  }
  const moved = v.lastRank && v.lastRank !== v.rank ? ` · last #${v.lastRank}` : '';
  return { rank: v.rank ?? i + 1, foot: `<span title="The best place it reached that day${moved ? ', and its place in the last pull' : ''}">Best #${v.rank ?? i + 1}${moved}${v.postedAt ? ` · ${ago(v.postedAt)}` : ''}</span>` };
}
const bkChips = (key, items) => `<div class="tags">${capped(key, items, 30).map((h) =>
  `<a class="htag official${watching('tag', h.name) ? ' watched' : ''}" target="_blank" rel="noopener" data-item="tag" data-key="${esc(h.name)}" title="${esc([h.category !== h.name && h.category, 'Click for its history and ☆ Watch · Ctrl+click opens TikTok'].filter(Boolean).join(' · '))}" href="https://www.tiktok.com/tag/${encodeURIComponent(h.name)}">${watching('tag', h.name) ? '<i class="star-on">★</i>' : ''}#${esc(h.name)}${h.posts ? `<small>${fmt(h.posts)} posts</small>` : h.views ? `<small>${fmt(h.views)} views</small>` : ''}</a>`).join('')}${moreBtn(key, items.length, 30)}</div>`;
/**
 * Topics or hashtags: one group per TikTok One category (tag) when the day has several.
 * Each group is folded to one line (its name, count and top three) until clicked; it stays open
 * through live updates until the page is reloaded (the `opened` set, like "Show all").
 */
function bkTagged(type, items) {
  const tags = [...new Set(items.map((h) => h.tag || ''))];
  if (tags.length < 2) return bkChips(`bk:${type}:${bk.day}`, items);
  return `<div class="bk-folds">${tags.map((t) => {
    const list = items.filter((h) => (h.tag || '') === t);
    const key = `bk:${type}:${bk.day}:${t}`;
    const top = list.slice(0, 3).map((h) => `#${esc(h.name)}`).join(' · ');
    return `<details class="bk-fold" data-fold="${esc(key)}"${opened.has(`fold:${key}`) ? ' open' : ''}>
      <summary><b>🏷 ${esc(t || 'No tag')}</b> <span class="muted">· ${list.length}</span><span class="bk-top">${top}</span></summary>
      ${bkChips(key, list)}</details>`;
  }).join('')}</div>`;
}
// Remembers which category groups are open (toggle doesn't bubble, so it's caught on the way down).
document.addEventListener('toggle', (e) => {
  const key = e.target?.dataset?.fold;
  if (!key) return;
  if (e.target.open) opened.add(`fold:${key}`);
  else opened.delete(`fold:${key}`);
}, true);
/** Songs, YouTube's music chart and creators: rows like the Sounds panel. */
const bkRows = (key, items, row) => `<div class="sound-list bk-list">${capped(key, items, 20).map(row).join('')}${moreBtn(key, items.length, 20)}</div>`;
const bkSong = (s, i) => {
  const link = s.url || '#';
  return `<div class="srow">
    <span class="n">${s.rank ?? i + 1}</span>
    <a class="scover" href="${esc(link)}" target="_blank" rel="noopener">${s.cover ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(media(s.cover))}" alt="" onerror="this.remove()">` : '♪'}</a>
    <div style="min-width:0"><a class="stitle" href="${esc(link)}" target="_blank" rel="noopener" title="${esc(s.title)}">${esc(s.title)}</a>
      <div class="smeta">${esc(s.author || '')}${s.views ? ` · ${fmt(s.views)} views` : ''}${s.tag ? ` · 🏷 ${esc(s.tag)}` : ''}</div></div>
    <span></span>
  </div>`;
};
const bkCreator = (c, i) => `<div class="srow">
    <span class="n">${c.rank ?? i + 1}</span>
    <a class="scover" href="${esc(c.url || '#')}" target="_blank" rel="noopener">${c.avatar ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(media(c.avatar))}" alt="" onerror="this.remove()">` : '👤'}</a>
    <div style="min-width:0"><a class="stitle" href="${esc(c.url || '#')}" target="_blank" rel="noopener">${esc(c.name || c.handle || '')}</a>
      <div class="smeta">${c.handle ? `@${esc(c.handle)}` : ''}${c.followers ? ` · ${fmt(c.followers)} followers` : ''}${c.likes ? ` · ${fmt(c.likes)} likes` : ''}</div></div>
    <span></span>
  </div>`;
function renderBackup() {
  const d = bk.data;
  const p = PLATFORMS.includes(ui.backupPlatform) ? ui.backupPlatform : 'tiktok';
  $('#backupPlatform').innerHTML = PLATFORMS.map((x) => {
    const n = bkCount(x);
    return `<button type="button" data-v="${x}" class="${p === x ? 'on' : ''}${d && !n ? ' none' : ''}">${PLATFORM_NAMES[x]}${d ? ` <small>${fmt(n)}</small>` : ''}</button>`;
  }).join('');
  // The day: "📅 Earlier days" asks GitHub for the list of days; then a menu.
  $('#backupEarlier').hidden = !!bk.days;
  $('#backupEarlier').disabled = bk.daysBusy;
  $('#backupEarlier').textContent = bk.daysBusy ? 'Reading the backup…' : '📅 Earlier days';
  $('#backupDay').hidden = !bk.days;
  if (bk.days) {
    const today = MY_DAY(new Date());
    const months = [];
    for (const x of bk.days.filter((x) => x.day !== today)) {
      const m = x.day.slice(0, 7);
      if (months.at(-1)?.m !== m) months.push({ m, opts: [] });
      months.at(-1).opts.push(`<option value="${esc(x.day)}">${esc(bkDayLabel(x.day))}</option>`);
    }
    const monthName = (m) => new Date(`${m}-15T12:00:00+08:00`).toLocaleDateString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', month: 'long', year: 'numeric' });
    const html = `<option value="">${esc(bkDayLabel(today))} (latest)</option>${months.map(({ m, opts }) => `<optgroup label="${esc(monthName(m))}">${opts.join('')}</optgroup>`).join('')}`;
    if ($('#backupDay').dataset.html !== html) {
      $('#backupDay').innerHTML = html;
      $('#backupDay').dataset.html = html;
    }
    $('#backupDay').value = bk.day;
  }
  $('#backupDownload').disabled = !d;
  // Where the data comes from.
  const st = d || {};
  const saving = st.status === 'saving' ? ' Saving the newest changes to it now.' : st.status === 'failed' ? ' ⚠ The last copy to GitHub failed; it is tried again by itself.' : '';
  $('#backupStatus').innerHTML = bk.error
    ? `<span class="down">⚠ ${esc(bk.error)}</span>`
    : !d ? 'Loading…'
    : st.source === 'gist'
      ? `📅 <b>${esc(bkDayLabel(d.day))}</b>, as the backup kept it at the end of that day${d.savedAt ? ` (last saved ${esc(bkClock(d.savedAt))})` : ''}. <button type="button" class="linkbtn" id="backupToday">Back to today</button>`
      : st.status === 'off'
        ? 'No backup is set up (GITHUB_TOKEN is not set): this is only what this server has today.'
        : `✓ Backed up to your private GitHub Gist${st.lastBackup ? `, last copied ${esc(bkClock(st.lastBackup))}` : ''}.${saving} Showing today. Press <b>📅 Earlier days</b> to look at an older day (read from the backup).`;
  if (!d) {
    $('#backupVideoCount').textContent = '';
    $('#backupVideos').innerHTML = bk.busy ? Array(8).fill('<div class="skeleton"></div>').join('') : '';
    $('#backupVideosMore').innerHTML = '';
    $('#backupLists').innerHTML = '';
    return;
  }
  $('#view-backup main').style.opacity = bk.busy ? '.5' : '';
  // Videos: the dashboard's cards (play, ☆ Save), 48 at a time.
  const vids = bk.vids[p] || [];
  const key = `bk:videos:${p}:${bk.day}`;
  $('#backupVideoCount').textContent = vids.length ? `· ${vids.length}` : '';
  $('#backupVideos').innerHTML = vids.length
    ? capped(key, vids, 48).map((v, i) => videoCard(v, i, null, bkCardOpts(v, i, p))).join('')
    : `<div class="empty" style="grid-column:1/-1">${esc({
      tiktok: 'No TikTok videos were imported that day.',
      instagram: 'No Instagram posts were kept that day. Instagram is pulled through Apify on the days set in ⚙ Apify.',
      facebook: 'No Facebook posts were kept that day. Facebook is pulled through Apify on the days set in ⚙ Apify.',
      youtube: 'No YouTube videos were kept that day. YouTube is read every 30 minutes while the dashboard is running.',
    }[p])} Days before 21 Dec 2026 only have TikTok, and Instagram and Facebook on the day of a pull.</div>`;
  $('#backupVideosMore').innerHTML = moreBtn(key, vids.length, 48);
  // Lists: TikTok's topics, hashtags, songs and creators; YouTube's music chart.
  const panel = (title, n, body) => `<div class="panel"><div class="panel-head"><h2>${title} <span class="muted">· ${n}</span></h2></div>${body}</div>`;
  const L = d.lists || {};
  const lists = p === 'tiktok'
    ? [
      L.topics?.items?.length && panel('📈 Trending topics', L.topics.items.length, bkTagged('topics', L.topics.items)),
      L.hashtags?.items?.length && panel('# Hashtags', L.hashtags.items.length, bkTagged('hashtags', L.hashtags.items)),
      L.songs?.items?.length && panel('♪ Songs', L.songs.items.length, bkRows(`bk:songs:${bk.day}`, L.songs.items, bkSong)),
      L.creators?.items?.length && panel('👤 Creators', L.creators.items.length, bkRows(`bk:creators:${bk.day}`, L.creators.items, bkCreator)),
    ]
    : p === 'youtube' && d.platforms?.youtube?.music?.length
      ? [panel('🎵 Music chart', d.platforms.youtube.music.length, bkRows(`bk:music:${bk.day}`, d.platforms.youtube.music, bkSong))]
      : [];
  $('#backupLists').innerHTML = `<div class="bk-lists">${lists.filter(Boolean).join('')}</div>`;
}
$('#backupPlatform').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-v]');
  if (!b) return;
  ui.backupPlatform = b.dataset.v;
  saveUi();
  renderBackup();
});
$('#backupEarlier').addEventListener('click', loadBackupDays);
$('#backupDay').addEventListener('change', (e) => loadBackup(e.target.value));
$('#view-backup').addEventListener('click', (e) => { if (e.target.closest('#backupToday')) loadBackup(''); });
$('#backupDownload').addEventListener('click', () => {
  const d = bk.data;
  if (!d) return;
  const blob = new Blob([JSON.stringify({ day: d.day, tiktok: d.lists, ...d.platforms }, null, 2)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `social-pulse-backup-${d.day}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
// Links to the backup (the TikTok import pop-up) open this tab.
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-go-tab]');
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  a.closest('dialog')?.close();
  showTab(a.dataset.goTab);
});

function showTab(tab) {
  ui.tab = tab;
  saveUi();
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  $('#view-social').hidden = tab !== 'social';
  $('#view-trends').hidden = tab !== 'trends';
  $('#view-watch').hidden = tab !== 'watch';
  $('#view-backup').hidden = tab !== 'backup';
  history.replaceState(null, '', `#tab=${tab}`);
  // The backup is read when the tab is opened (today again if it was read over a minute ago).
  if (tab === 'backup') {
    if (!bk.busy && (!bk.data || (!bk.day && Date.now() - bk.at > 60_000))) loadBackup();
    else renderBackup();
  }
}
$('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); });
const hashTab = location.hash.match(/tab=(\w+)/)?.[1];
// An old link or saved setting may still say "jobs": that tab is gone, so it opens Videos.
showTab(['trends', 'watch', 'backup'].includes(hashTab || ui.tab) ? hashTab || ui.tab : 'social');

/**
 * Posts to an action that needs the refresh password, asking for it when needed.
 * `action` names the dialog's button. Returns the answer, null if the server can't be reached, or { cancelled: true }.
 */
async function postWithPassword(url, body = {}, action = 'Refresh') {
  const send = () => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, password: refreshPassword }),
  }).then(async (res) => ({ status: res.status, ...(await res.json()) })).catch(() => null);

  let r = await send();
  while (r?.status === 401) {
    const error = refreshPassword ? r.error : '';
    refreshPassword = '';
    const entered = await askPassword(error, action);
    if (!entered) return { cancelled: true };
    refreshPassword = entered;
    r = await send();
  }
  return r;
}

async function triggerRefresh(source) {
  const r = await postWithPassword(`/api/refresh/${source}`);
  if (r?.cancelled) return;
  if (!r) return toast('Could not reach server');
  if (r.error) return toast(r.error);
  if (r.started?.length) toast(`Refreshing ${r.started.map((s) => LABEL[s]).join(', ')}…`);
  else toast('Already up to date. Paid sources can be refreshed manually every 2 min.');
}
// Kept in memory only, so it is asked for once per page load.
let refreshPassword = '';
function askPassword(error, action = 'Refresh') {
  const dlg = $('#pwDialog');
  if (dlg.open) return Promise.resolve('');
  const input = $('#pwInput');
  input.value = '';
  $('#pwOk').textContent = action;
  $('#pwError').textContent = error;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok' ? input.value.trim() : ''), { once: true });
  });
}
$('#pwCancel').addEventListener('click', () => $('#pwDialog').close());

// ── Pull all: TikTok, Instagram, Facebook, YouTube (and news), each with a tick box ──
// TikTok One needs your own TikTok login, so the server can't pull it: this opens it, and the bookmark
// there pulls every category you choose. The others are pulled by the server, when connected.
const PULL_ROWS = [
  { key: 'tiktok', name: 'TikTok' },
  { key: 'instagram', name: 'Instagram' },
  { key: 'facebook', name: 'Facebook' },
  { key: 'youtube', name: 'YouTube' },
  { key: 'news', name: 'News & Google Trends' },
];
const pullOn = (key) => key === 'tiktok' || key === 'news' || !!state.providers[key]?.connected;
function pullNote(key) {
  const p = state.providers[key];
  if (key === 'tiktok') {
    return `Opens TikTok One in a new tab. Click <b>📥 Send to Social Pulse</b> there: it pulls each category you pulled before, one after another.
      Also once a day, one click each: <a href="${esc(CC_PAGES.hashtags)}" target="_blank" rel="noopener">Creative Center hashtags ↗</a> · <a href="${esc(CC_PAGES.music)}" target="_blank" rel="noopener">Music library ↗</a> (weekly).${p?.connected ? ' TikTok videos also come through Apify (paid).' : ''}`;
  }
  if (key === 'news') return 'Malaysian news and Google Trends, pulled by the server (free).';
  if (key === 'youtube') return p?.connected ? "Malaysia's trending chart and music, pulled by the server (free)." : esc(p?.hint || 'Not connected.');
  return p?.connected ? `Trending ${LABEL[key]} videos, pulled by the server (${esc(p.via)}).` : `<b>Not connected.</b> ${esc(p?.hint || '')} It's a paid service (Apify), so it's off until you set it up.`;
}
$('#refreshAll').addEventListener('click', () => {
  const picks = ui.pull || {};
  $('#pullList').innerHTML = PULL_ROWS.map(({ key, name }) => {
    const on = pullOn(key);
    const checked = on && picks[key] !== false;
    const d = state.sources[key];
    const when = key === 'tiktok' ? state.trends?.imports?.topics?.importedAt : d?.updatedAt;
    return `<label class="pull-row${on ? '' : ' off'}"><input type="checkbox" value="${key}"${checked ? ' checked' : ''}${on ? '' : ' disabled'}>
      <span><b>${name}</b>${when ? ` <small class="muted">· last ${esc(ago(when))}</small>` : ''}<br><small class="muted">${pullNote(key)}</small></span></label>`;
  }).join('');
  $('#pullDialog').showModal();
});
$('#pullClose').addEventListener('click', () => $('#pullDialog').close());
$('#pullGo').addEventListener('click', async () => {
  const chosen = new Set([...document.querySelectorAll('#pullList input:checked')].map((i) => i.value));
  ui.pull = Object.fromEntries(PULL_ROWS.filter((r) => pullOn(r.key)).map((r) => [r.key, chosen.has(r.key)]));
  saveUi();
  if (!chosen.size) return toast('Nothing ticked.');
  // Opened first, while the click still counts (browsers block tabs opened later).
  if (chosen.has('tiktok')) window.open(CC_PAGES.insight, '_blank', 'noopener');
  $('#pullDialog').close();
  const server = [...chosen].flatMap((k) => (k === 'news' ? ['news', 'searchTrends'] : k === 'tiktok' ? (state.providers.tiktok?.connected ? ['tiktok', 'tiktokTrends'] : []) : [k]));
  const started = [];
  for (const s of server) {
    const r = await postWithPassword(`/api/refresh/${s}`);
    if (r?.cancelled) return;
    if (!r) return toast('Could not reach server');
    if (r.error) return toast(r.error);
    started.push(...(r.started || []));
  }
  const names = [...new Set(started.map((s) => LABEL[s]))];
  toast([names.length && `Pulling ${names.join(', ')}…`, chosen.has('tiktok') && 'TikTok One opened: click the bookmark there'].filter(Boolean).join(' · ') || 'Already up to date.');
});

// ── Removing videos from the dashboard (they stay in the saved JSON and the backup) ──
let removedAt = 0;
// Until then, a videos update makes no "Trending videos updated" message (an action's own message is showing).
let quietUntil = 0;
$('#removeVideos').addEventListener('click', async () => {
  const { list, where } = removable();
  if (!list.length) return;
  if (!confirm(`Remove ${list.length} ${where} from the dashboard?\n\nThey stay saved in the backup (JSON). If a later pull brings the same video again, it shows again. "Restore" brings back everything you removed.`)) return;
  removedAt = Date.now();
  const r = await postWithPassword('/api/videos/hide', { ids: list.map((v) => v.id) }, 'Remove');
  removedAt = Date.now();
  if (r?.cancelled) return;
  if (!r) return toast('Could not reach server');
  toast(r.error || `Removed ${r.removed} video${r.removed === 1 ? '' : 's'} from the dashboard. Still saved in the backup.`);
});
$('#untagBtn').addEventListener('click', async () => {
  const tag = ttTag();
  if (!tag || !confirm(`Remove the tag "${tag}"?\n\nIts pulls (videos, topics, hashtags or songs) stay, just without a tag. Untagged pulls are replaced by your next untagged pull of the same list, so they may go after that.`)) return;
  const r = await postWithPassword('/api/import/tiktok/untag', { tag }, 'Remove tag');
  if (r?.cancelled) return;
  if (!r) return toast('Could not reach server');
  if (r.error) return toast(r.error);
  setTtTag('');
  toast(`Removed the tag "${tag}" from ${r.pulls} pull${r.pulls === 1 ? '' : 's'}.`);
});
$('#restoreVideos').addEventListener('click', async () => {
  if (!confirm(`Show all ${state.removedVideos} removed videos on the dashboard again?`)) return;
  removedAt = Date.now();
  const r = await postWithPassword('/api/videos/unhide', {}, 'Restore');
  removedAt = Date.now();
  if (r?.cancelled) return;
  if (!r) return toast('Could not reach server');
  toast(r.error || 'Removed videos are back on the dashboard.');
});

// ── TikTok Creative Center import ────────────────────────────────────
// The bookmark is built from public/tiktok-bookmarklet.js with this dashboard's address in it.
async function buildBookmarklet() {
  const src = await fetch('/tiktok-bookmarklet.js').then((r) => r.text());
  const code = src.replace(/^\s*\/\/.*$/gm, '').replace('__ORIGIN__', location.origin).trim();
  return 'javascript:' + encodeURIComponent(code);
}
async function openImportDialog() {
  // Rebuilt every time, so the button never holds an older version of the bookmark.
  $('#ttBookmarklet').href = await buildBookmarklet();
  // Each bookmark sends to the dashboard it came from; a different name keeps the online one apart.
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  $('#ttBookmarklet').textContent = $('#ttName').textContent = local ? '📥 Send to Social Pulse' : '📥 Send to Social Pulse (online)';
  $('#ttDialog').showModal();
}
$('#ttBookmarklet').addEventListener('click', (e) => {
  e.preventDefault();
  toast("Drag this button onto your bookmarks bar. Don't click it here.");
});
$('#ttCopy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#ttBookmarklet').href);
    toast('Bookmark code copied');
  } catch {
    toast('Copy failed: drag the button instead');
  }
});
$('#ttClose').addEventListener('click', () => $('#ttDialog').close());
for (const [k, url] of Object.entries(CC_PAGES)) $(`#cc-${k}`).href = url;
document.addEventListener('click', (e) => { if (e.target.closest('[data-ttimport]')) openImportDialog(); });
$('#status').addEventListener('click', (e) => {
  const b = e.target.closest('[data-refresh]');
  if (b) triggerRefresh(b.dataset.refresh);
});

$('#themeToggle').addEventListener('click', () => {
  const root = document.documentElement;
  const isDark = root.dataset.theme ? root.dataset.theme === 'dark' : !matchMedia('(prefers-color-scheme: light)').matches;
  root.dataset.theme = isDark ? 'light' : 'dark';
  ui.theme = root.dataset.theme;
  saveUi();
});

const player = $('#player');
$('#sounds').addEventListener('click', (e) => {
  const b = e.target.closest('[data-audio]');
  if (!b) return;
  if (player.dataset.src === b.dataset.audio && !player.paused) {
    player.pause();
    player.dataset.src = '';
  } else {
    player.src = b.dataset.audio;
    player.dataset.src = b.dataset.audio;
    player.play().catch(() => toast('Preview unavailable for this sound'));
  }
  renderSounds();
});
player.addEventListener('ended', () => { player.dataset.src = ''; renderSounds(); });

function tickClock() {
  $('#clock').textContent = new Intl.DateTimeFormat('en-MY', {
    timeZone: 'Asia/Kuala_Lumpur', weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).format(new Date()) + ' MYT';
}
tickClock();
setInterval(tickClock, 1000);
// Keep "x min ago" and countdowns fresh between pushes.
setInterval(() => state && (renderStatus(), renderNews()), 15_000);

// ── Sign-in ──────────────────────────────────────────────────────────
function toLogin() {
  location.href = `/login.html?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`;
}
// 'owner', or 'viewer' for someone who opened a view-only share link: the page then hides every
// control that changes something (the server refuses those anyway).
let role = 'owner';
(async () => {
  const s = await fetch('/api/session', { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
  // View-only links don't get the ⚙ Apify panel (the server refuses them too).
  $('#apifyBtn').hidden = s?.role === 'viewer';
  if (!s?.required || !s.user) return;
  $('#who').hidden = false;
  if (s.role === 'viewer') {
    role = 'viewer';
    document.body.classList.add('viewer');
    $('#who').textContent = '👁 View only';
    $('#who').title = `Opened with a view-only link (${s.user}). Nothing can be changed from here.`;
    if (state) render();
    return;
  }
  $('#who').textContent = `👤 ${s.user}`;
  $('#logoutBtn').hidden = false;
  $('#shareBtn').hidden = false;
})();

// ── ⚙ Apify settings: Instagram and Facebook hashtags, accounts, post counts, pull days and time, on/off ──
// TikTok isn't here: its data comes free from the bookmark, and through Apify it costs about $0.50 a day.
// The server keeps them (backed up with the imports) and uses them from the next pull. The estimate is worked
// out by the server as you type, from the same prices it uses for the startup estimate.
const AP_DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const AP_PLATFORMS = [
  { key: 'instagram', name: 'Instagram', fields: [
    ['instagram.pages', 'Accounts (usernames or profile links)', 'list', 'e.g. worldofbuzz, sayscom'],
    ['instagram.pagePosts', 'Posts from accounts', 'count'],
    ['instagram.hashtags', 'Hashtags', 'list', 'e.g. viralmalaysia, malaysiaviral'],
    ['instagram.hashtagPosts', 'Posts from hashtags', 'count'],
    ['instagram.fillVideos', 'Look up video files so hashtag Reels play inside the dashboard (+$0.0027 each)', 'bool'],
  ] },
  { key: 'facebook', name: 'Facebook', fields: [
    ['facebook.pages', 'Pages (links)', 'list', 'e.g. https://www.facebook.com/thestaronline'],
    ['facebook.pagePosts', 'Posts from pages', 'count'],
    ['facebook.hashtags', 'Hashtags', 'list', 'e.g. viralmalaysia'],
    ['facebook.hashtagPosts', 'Posts from hashtags', 'count'],
  ] },
];
let apify = null; // the server's answer: values, defaults, changed, limits, estimate, usage
const money = (n) => (n > 0 && n < 0.01 ? '<$0.01' : `$${(n || 0).toFixed(2)}`);
const apSame = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const AP_EDITED = '<i title="Changed here: differs from the server\'s own setting">●</i>';

function apField([key, label, kind, hint]) {
  const v = apify.values[key];
  const edited = apSame(v, apify.defaults[key]) ? '' : AP_EDITED;
  if (kind === 'bool') return `<label class="ap-check wide"><input type="checkbox" name="${key}"${v ? ' checked' : ''}> <span>${esc(label)}${edited}</span></label>`;
  if (kind === 'count') {
    const max = apify.limits[key];
    return `<label class="ap-field"><span>${esc(label)}${edited}</span><input type="number" name="${key}" min="1" max="${max}" step="1" value="${v}" title="1 to ${max}"></label>`;
  }
  return `<label class="ap-field"><span>${esc(label)}${edited}</span><textarea name="${key}" rows="${Math.min(4, Math.max(1, Math.ceil(v.join(', ').length / 60)))}"placeholder="${esc(hint || '')}" title="Separate with commas. At most ${apify.maxList}.">${esc(v.join(', '))}</textarea></label>`;
}

function renderApify() {
  const v = apify.values;
  const d = apify.defaults;
  const u = apify.usage;
  const usage = u?.used != null
    ? `<p class="ap-usage${u.limit && u.used >= u.limit * SPEND_WARN ? ' warn' : ''}">Apify this month: <b>${money(u.used)}</b>${u.limit ? ` of your <b>${money(u.limit)}</b> monthly limit` : ''}${u.resetsAt ? ` (starts again ${resetTime(u.resetsAt)})` : ''}. Apify stops runs at that limit, whatever is set here.</p>`
    : '';
  const whenEdited = apSame(v.days, d.days) && apSame(v.time, d.time) ? '' : AP_EDITED;
  $('#apifyForm').innerHTML = `${usage}
    <fieldset class="ap-sec"><legend>When ${whenEdited}</legend>
      <div class="ap-days">${AP_DAYS.map(([n, name]) => `<label><input type="checkbox" name="days" value="${n}"${v.days.includes(n) ? ' checked' : ''}> ${name}</label>`).join('')}</div>
      <div class="ap-when">
        <label class="ap-field"><span>Time (Malaysia)</span><input type="time" name="time" value="${esc(v.time)}"></label>
        <p class="muted ap-note">One pull on each ticked day. If the site is asleep then, it pulls when it's next opened. No days ticked: a pull every 12 hours.</p>
      </div>
    </fieldset>
    ${AP_PLATFORMS.map((p) => `
    <fieldset class="ap-sec${v.sources.includes(p.key) ? '' : ' off'}" data-ap="${p.key}">
      <div class="ap-head"><label><input type="checkbox" name="sources" value="${p.key}"${v.sources.includes(p.key) ? ' checked' : ''}> ${p.name}${v.sources.includes(p.key) === d.sources.includes(p.key) ? '' : AP_EDITED}</label><span class="ap-cost" data-cost="${p.key}"></span></div>
      <div class="ap-body">${p.fields.map(apField).join('')}</div>
      ${apReport(p.key)}
      ${apFound(p.key)}
    </fieldset>`).join('')}
    <div class="ap-foot">
      <div class="ap-total" id="apTotal"></div>
      <div class="ap-btns">
        <button type="button" class="btn danger" id="apReset" title="Go back to the server's own settings (.env or Render's Environment)">Reset to defaults</button>
        <button type="submit" class="btn primary" id="apSave">Save</button>
      </div>
    </div>`;
  showEstimate(apify.estimate);
}

/** How each hashtag and account did over the last 7 days (from the server's week of posts). */
function apReport(platform) {
  const rows = apify.report?.[platform] || [];
  const ran = rows.some((r) => r.pulls);
  const best = (r) => (!r.best ? '–' : r.best.views ? `${fmt(r.best.views)} views` : `${fmt(r.best.likes)} ♥`);
  const note = (r) => {
    if (!r.listed) return '<span class="muted">Not in the settings now</span>';
    if (r.error && !r.lastPosts) return `<span class="ap-bad" title="${esc(r.error)}">⚠ Nothing came back last pull: ${esc(r.error.length > 70 ? r.error.slice(0, 70) + '…' : r.error)}</span>`;
    if (!r.pulls) return '<span class="muted">No pull yet</span>';
    if (!r.posts) return '<span class="ap-bad">⚠ No posts this week</span>';
    if (r.unique && !r.fresh && !r.undated) return '<span class="ap-meh">Only older posts</span>';
    return '';
  };
  const body = rows.map((r) => `<tr class="${r.listed ? '' : 'gone'}"><td${r.name ? ` title="${esc(r.key)}"` : ''}>${esc(r.name || r.key)}</td><td>${r.pulls}</td><td>${r.unique}</td><td>${r.fresh}${r.undated ? `<small class="muted"> +${r.undated} undated</small>` : ''}</td>`
    + `<td>${r.best?.url ? `<a href="${esc(r.best.url)}" target="_blank" rel="noopener" title="${esc(r.best.author || '')}">${best(r)}</a>` : best(r)}</td><td>${note(r)}</td></tr>`).join('');
  return `<details class="ap-report"${ran ? ' open' : ''}><summary>How each did · last 7 days</summary>
    ${ran ? `<div class="ap-table"><table><thead><tr><th>Hashtag or account</th><th title="Pulls in the last 7 days">Pulls</th><th title="Different posts it brought">Posts</th><th title="Posts published in the last 7 days. Hashtag searches often bring back posts that are months old.">Posted this week</th><th>Best post</th><th></th></tr></thead><tbody>${body}</tbody></table></div>`
    : '<p class="muted">Counted from the next pull on: each pull now notes which hashtag or account found each post.</p>'}
  </details>`;
}

/**
 * Accounts the hashtag searches found this week that aren't followed yet (from the server's week of posts),
 * the most popular first. + Follow adds one to the platform's Accounts / Pages box; Save keeps it.
 */
function apFound(platform) {
  const rows = apify.found?.[platform] || [];
  if (!rows.length) return '';
  const [word, Word] = platform === 'instagram' ? ['account', 'Account'] : ['page', 'Page'];
  const best = (b) => (!b ? '–' : b.views ? `${fmt(b.views)} views` : `${fmt(b.likes)} ♥`);
  const name = (a) => (platform === 'instagram' && a.follow ? `@${a.follow}` : a.name);
  const body = rows.map((a) => `<tr>`
    + `<td>${a.profile ? `<a href="${esc(a.profile)}" target="_blank" rel="noopener" title="${esc(a.name)}">${esc(name(a))}</a>` : esc(name(a))}`
    + `${a.via.length ? `<small class="muted"> via ${esc(a.via.join(', '))}</small>` : ''}</td>`
    + `<td>${a.posts}</td>`
    + `<td>${a.fresh}${a.undated ? `<small class="muted"> +${a.undated} undated</small>` : ''}</td>`
    + `<td>${a.best?.url ? `<a href="${esc(a.best.url)}" target="_blank" rel="noopener" title="${esc(a.best.caption || '')}">${best(a.best)}</a>` : best(a.best)}`
    + `${a.best && !a.best.fresh ? '<small class="muted"> (older post)</small>' : ''}</td>`
    + `<td>${a.follow ? `<button type="button" class="btn ap-follow" data-platform="${platform}" data-follow="${esc(a.follow)}" title="Add to ${Word}s above, then press Save">+ Follow</button>` : ''}</td></tr>`).join('');
  return `<details class="ap-report ap-found" open><summary>Found by hashtags · ${word}s you don't follow yet</summary>
    <div class="ap-table"><table><thead><tr><th>${Word}</th><th title="Different posts of theirs this week's pulls brought">Posts</th><th title="Of those, published in the last 7 days">Posted this week</th><th>Best post</th><th></th></tr></thead><tbody>${body}</tbody></table></div>
    <p class="muted">The most popular first. Open a name to look at the ${word} first. <b>+ Follow</b> adds it to ${Word}s above, then press <b>Save</b>. “Posts from ${word}s” is shared between them: about 5 each is plenty.</p>
  </details>`;
}

// + Follow: adds the account to (or, clicked again, takes it out of) the platform's Accounts / Pages box.
const apAccountKey = (s) => String(s).trim().replace(/^https?:\/\/(?:www\.|m\.|web\.)?(?:instagram|facebook)\.com\//i, '').replace(/^@/, '').replace(/[/#]+$/, '').toLowerCase();
$('#apifyForm').addEventListener('click', (ev) => {
  const b = ev.target.closest('.ap-follow');
  if (!b) return;
  const box = $('#apifyForm').elements[`${b.dataset.platform}.pages`];
  if (!box) return;
  const items = box.value.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  const at = items.findIndex((s) => apAccountKey(s) === apAccountKey(b.dataset.follow));
  if (at >= 0) items.splice(at, 1);
  else if (items.length >= apify.maxList) return toast(`At most ${apify.maxList} there: take one out first.`);
  else items.push(b.dataset.follow);
  box.value = items.join(', ');
  b.classList.toggle('on', at < 0);
  b.textContent = at < 0 ? '✓ Added' : '+ Follow';
  b.title = at < 0 ? 'Press Save to keep it. Click again to take it out.' : 'Add to the list above, then press Save';
  // The estimate follows, as when typing.
  box.dispatchEvent(new Event('input', { bubbles: true }));
});

function apValues() {
  const f = $('#apifyForm');
  const out = {
    sources: [...f.querySelectorAll('[name=sources]:checked')].map((i) => i.value),
    days: [...f.querySelectorAll('[name=days]:checked')].map((i) => Number(i.value)),
    time: f.elements.time.value,
  };
  for (const p of AP_PLATFORMS) {
    for (const [key, , kind] of p.fields) {
      const el = f.elements[key];
      out[key] = kind === 'bool' ? el.checked : kind === 'count' ? Number(el.value) : el.value;
    }
  }
  return out;
}

function showEstimate(e, error = '') {
  for (const p of AP_PLATFORMS) {
    const x = e?.platforms?.[p.key];
    const cell = document.querySelector(`[data-cost="${p.key}"]`);
    if (cell && e) cell.textContent = !x?.on ? 'Off' : `≈ ${x.posts} posts a pull, ~${money(x.perPull)}`;
  }
  const total = $('#apTotal');
  if (!total) return;
  if (error) return void (total.innerHTML = `<span class="ap-err">${esc(error)}</span>`);
  if (!e) return void (total.textContent = '');
  total.innerHTML = e.apify
    ? `About <b>${money(e.perMonth)}</b> a month<small>${e.pullsPerMonth} pulls a month, at Apify's Free-plan prices</small>`
    : '<span class="ap-err">No Apify token on this server, so nothing is pulled.</span>';
}

let apTimer;
$('#apifyForm').addEventListener('input', (ev) => {
  if (ev.target.name === 'sources') ev.target.closest('.ap-sec')?.classList.toggle('off', !ev.target.checked);
  clearTimeout(apTimer);
  apTimer = setTimeout(async () => {
    const r = await fetch('/api/apify-settings/estimate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values: apValues() }) })
      .then(async (res) => ({ ok: res.ok, ...(await res.json()) })).catch(() => null);
    if (!r) return showEstimate(null, 'Could not reach the server.');
    if (!r.ok) return showEstimate(null, r.error || 'Something is wrong with a value.');
    showEstimate(r);
  }, 300);
});

async function saveApify(body, done) {
  const before = apify.values.sources;
  const r = await postWithPassword('/api/apify-settings', body, 'Save');
  if (r?.cancelled) return;
  if (!r) return toast('Could not reach server');
  if (r.error) return showEstimate(null, r.error);
  apify = { ...apify, ...r };
  renderApify();
  const started = r.values.sources.filter((s) => !before.includes(s)).map((s) => LABEL[s]);
  toast(done + (started.length ? ` ${started.join(' and ')} will pull now.` : ' It applies from the next pull.'));
}
$('#apifyForm').addEventListener('submit', (ev) => {
  ev.preventDefault();
  clearTimeout(apTimer);
  saveApify({ values: apValues() }, 'Saved.');
});
$('#apifyForm').addEventListener('click', (ev) => {
  if (ev.target.id !== 'apReset') return;
  if (!confirm("Go back to the server's own settings (.env, or Render's Environment)? Every change made here is dropped.")) return;
  saveApify({ reset: true }, 'Back to the default settings.');
});
$('#apifyBtn').addEventListener('click', async () => {
  const r = await fetch('/api/apify-settings', { cache: 'no-store' }).then(async (res) => ({ ok: res.ok, ...(await res.json()) })).catch(() => null);
  if (!r) return toast('Could not reach server');
  if (!r.ok) return toast(r.error || 'Could not open the settings');
  apify = r;
  renderApify();
  $('#apifyDialog').showModal();
});
$('#apifyClose').addEventListener('click', () => $('#apifyDialog').close());

// ── Apify spending warning: a banner once this month's spend passes 80% of the Apify limit, again at 100% ──
// Owner only (the server refuses view-only links). Checked on load and every half hour; ✕ hides it until it gets
// worse or Apify's month starts again.
const SPEND_WARN = 0.8;
let spend = null;
const resetTime = (iso) => new Date(Date.parse(iso) + 1).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
async function checkSpend() {
  const r = await fetch('/api/apify-usage', { cache: 'no-store' }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  spend = r?.usage || null;
  renderSpend();
}
function renderSpend() {
  const el = $('#spendWarn');
  const u = spend;
  const level = !u?.limit || u.used == null ? 0 : u.used >= u.limit ? 2 : u.used >= u.limit * SPEND_WARN ? 1 : 0;
  const key = `${u?.resetsAt || ''}|${level}`;
  let hidden = false;
  try { hidden = localStorage.getItem('pulse-spend-hide') === key; } catch {}
  el.hidden = !level || hidden;
  if (el.hidden) return;
  const again = u.resetsAt ? ` It starts again ${resetTime(u.resetsAt)}.` : '';
  el.classList.toggle('over', level === 2);
  el.innerHTML = `<div class="rrow"><b>${level === 2 ? '⛔ Apify limit reached' : '⚠ Apify spending'}</b><span class="ri">${level === 2
    ? `Apify has used all <b>${money(u.limit)}</b> of this month's limit, so Instagram and Facebook won't update.${again}`
    : `Apify has used <b>${money(u.used)}</b> of your <b>${money(u.limit)}</b> for this month. At ${money(u.limit)} it stops, and Instagram and Facebook stop updating.${again}`}</span>`
    + `<button type="button" class="ri rlink" data-open-apify>⚙ Apify settings</button></div>`
    + `<button type="button" class="x" data-spend-hide="${esc(key)}" title="Hide until it gets worse or Apify's month starts again" aria-label="Hide">✕</button>`;
}
document.addEventListener('click', (e) => {
  const hide = e.target.closest('[data-spend-hide]');
  if (hide) { try { localStorage.setItem('pulse-spend-hide', hide.dataset.spendHide); } catch {} return renderSpend(); }
  if (e.target.closest('[data-open-apify]')) $('#apifyBtn').click();
});
checkSpend();
setInterval(checkSpend, 30 * 60_000);

// ── View-only share links: made, copied and turned off here; whoever opens one can look but not change ──
const fmtDate = (iso) => new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', year: 'numeric' });
let shares = [];
function renderShares() {
  $('#shareList').innerHTML = shares.length
    ? `<h3>Links that work now · ${shares.length}</h3>` + shares.map((x) => `<div class="share-row">
        <div class="share-who"><b>${esc(x.name)}</b><small class="muted">Made ${esc(fmtDate(x.at))}</small></div>
        <input class="share-url" readonly value="${esc(location.origin + x.path)}" aria-label="Link for ${esc(x.name)}">
        <button type="button" class="btn sm" data-share-copy="${esc(x.id)}">📋 Copy</button>
        <button type="button" class="btn sm danger" data-share-off="${esc(x.id)}" title="The link stops working, and anyone who opened it loses access">Turn off</button>
      </div>`).join('')
    : '<p class="muted">No links yet. Name one above (so you know who has it) and press Create link.</p>';
}
async function loadShares() {
  const r = await fetch('/api/shares', { cache: 'no-store' }).then((x) => x.json()).catch(() => null);
  if (!r || r.error) return toast(r?.error || 'Could not load the share links');
  shares = r.shares || [];
  renderShares();
}
$('#shareBtn').addEventListener('click', async () => {
  $('#shareList').innerHTML = '<p class="muted">Loading…</p>';
  $('#shareDialog').showModal();
  $('#shareName').focus();
  loadShares();
});
$('#shareClose').addEventListener('click', () => $('#shareDialog').close());
$('#shareForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#shareMake').disabled = true;
  const r = await postWithPassword('/api/shares', { name: $('#shareName').value.trim() }, 'Create link');
  $('#shareMake').disabled = false;
  if (r?.cancelled) return;
  if (!r || r.error) return toast(r?.error || 'Could not reach server');
  $('#shareName').value = '';
  shares.push(r);
  renderShares();
  copyText(location.origin + r.path, $(`[data-share-copy="${CSS.escape(r.id)}"]`));
  toast(`🔗 Link for ${r.name} made and copied`);
});
$('#shareList').addEventListener('click', async (e) => {
  const c = e.target.closest('[data-share-copy]');
  if (c) return copyText(location.origin + shares.find((x) => x.id === c.dataset.shareCopy).path, c);
  const off = e.target.closest('[data-share-off]');
  if (!off) return;
  const x = shares.find((s) => s.id === off.dataset.shareOff);
  if (!confirm(`Turn off the link for "${x.name}"?\n\nIt stops working straight away, and anyone who opened it can no longer see the dashboard. You can make a new link any time.`)) return;
  const r = await postWithPassword('/api/shares/off', { id: x.id }, 'Turn off');
  if (r?.cancelled) return;
  if (!r || r.error) return toast(r?.error || 'Could not reach server');
  shares = shares.filter((s) => s.id !== x.id);
  renderShares();
  toast(`Link for ${x.name} turned off`);
});
$('#shareList').addEventListener('focusin', (e) => e.target.matches('.share-url') && e.target.select());
$('#logoutBtn').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' }).catch(() => {});
  location.href = '/login.html';
});

// ── Watchlist: hashtags, topics and sounds pinned with ☆ (saved on the server, shared by everyone signed in) ──
const watchKey = (kind, key) => `${kind}:${kind === 'tag' ? String(key).toLowerCase().replace(/^#/, '') : key}`;
const watchKeys = (list) => new Set(list.map((w) => watchKey(w.kind, w.key)));
const watching = (kind, key) => lookup(state?.watch || NONE, watchKeys).has(watchKey(kind, key));
/** How a pinned item is written: "#tA" (as first pinned, not the lowercase key) or the sound's title. */
const watchName = (w) => (w.kind === 'tag' ? (String(w.label || '').startsWith('#') ? w.label : `#${w.label || w.key}`) : w.label || w.key);

/** An item's place within its own tag's list (the order the dashboard shows), for each list it's on. */
function placesOf(type, name) {
  return lookup(state.trends?.[type] || NONE, placesByName).get(String(name).toLowerCase()) || NONE;
}
/** Every item's places, by lowercase name. */
function placesByName(list) {
  const out = new Map();
  const seen = new Map();
  for (const h of list) {
    const tag = h.tag || '';
    seen.set(tag, (seen.get(tag) || 0) + 1);
    const n = (h.name || '').toLowerCase();
    if (!out.has(n)) out.set(n, []);
    out.get(n).push({ tag, place: seen.get(tag), move: h.move, item: h });
  }
  return out;
}
// The dashboard's hashtags by name and sounds by key (the sounds' place is their index).
const byName = (list) => new Map(list.map((h) => [h.name, h]).reverse());
const indexByKey = (list) => new Map(list.map((s, i) => [s.key, i]).reverse());
const hashtagNamed = (name) => lookup(state.hashtags || NONE, byName).get(name);
const soundIndex = (key) => lookup(state.sounds || NONE, indexByKey).get(key) ?? -1;
const LIST_NAMES = { hashtags: 'Hashtags', topics: 'Topics', songs: 'Music library' };
const tagName = (type, tag) => `${LIST_NAMES[type]}${tag ? ` · ${tag}` : ''}`;
const placeText = (p) => `#${p.place}${p.move === 'new' ? ' NEW' : p.move > 0 ? ` ▲${p.move}` : p.move < 0 ? ` ▼${-p.move}` : ''}`;

/** Where a pinned item is now: [{ text, move }], and whether it's on any list. */
function watchStatus(w) {
  const lines = [];
  if (w.kind === 'video') return lines;
  if (w.kind === 'tag') {
    for (const type of ['hashtags', 'topics']) for (const p of placesOf(type, w.key)) lines.push({ text: `${tagName(type, p.tag)} ${placeText(p)}`, move: p.move });
    const d = hashtagNamed(w.key);
    if (d) lines.push({ text: `In ${d.videos} video${d.videos === 1 ? '' : 's'}` });
  } else {
    const i = soundIndex(w.key);
    const s = state.sounds?.[i];
    if (s) {
      lines.push({ text: [`Sounds #${i + 1}`, s.trendRank && `${s.creativeCenter ? 'TT' : 'MY'} #${s.trendRank}`, s.ytRank && `YT #${s.ytRank}`, s.videos && `${s.videos} videos`].filter(Boolean).join(' · ') });
      if (s.move === 'new') lines.push({ text: 'NEW in the music library', move: 'new' });
    }
  }
  for (const d of w.dropped || []) lines.push({ text: `Dropped out of ${tagName(d.type, d.tag)}`, dropped: true });
  return lines;
}

/** The reminder bar's watchlist lines: pinned items that are new, moved 3+ places, or dropped out. */
function watchNotes() {
  const notes = [];
  for (const w of state.watch || []) {
    const name = watchName(w);
    for (const l of watchStatus(w)) {
      if (l.dropped) notes.push({ ...w, text: `${name}: ${l.text}` });
      else if (l.move === 'new' || Math.abs(l.move) >= 3) notes.push({ ...w, text: `${name}: ${l.text}` });
    }
  }
  return notes.slice(0, 12);
}

/** The saved video a hashtag or sound was followed for, by its key. */
const savedByKey = (list) => new Map(list.filter((w) => w.kind === 'video').map((w) => [w.key, w]).reverse());
const savedVideo = (key) => lookup(state.watch || NONE, savedByKey).get(key);
const savedVideoName = (w) => w?.video?.author?.name || w?.video?.author?.handle || w?.label || 'a saved video';
/** The platforms a pin belongs to, for the Watching tab's platform buttons. */
function pinPlatforms(w) {
  if (w.kind === 'video') return [w.video?.platform];
  const out = new Set((w.via || []).map((k) => savedVideo(k)?.video?.platform).filter(Boolean));
  if (w.kind === 'tag') {
    for (const p of hashtagNamed(w.key)?.platforms || []) out.add(p);
    // TikTok's hashtag and topic lists.
    if (!out.size || placesOf('hashtags', w.key).length || placesOf('topics', w.key).length) out.add('tiktok');
  } else {
    for (const p of state.sounds?.[soundIndex(w.key)]?.platforms || []) out.add(p);
    if (!out.size) out.add(String(w.key).startsWith('youtube:') ? 'youtube' : 'tiktok');
  }
  return [...out];
}
function renderWatch() {
  const all = state.watch || [];
  const p = ui.watchPlatform;
  // Each one's platforms, worked out once.
  const plats = new Map(all.map((w) => [w, pinPlatforms(w)]));
  const onP = (w) => p === 'all' || plats.get(w).includes(p);
  platformSeg($('#watchPlatform'), 'watchPlatform', Object.fromEntries(['all', ...PLATFORMS].map((x) => [x, x === 'all' ? all.length : all.filter((w) => plats.get(w).includes(x)).length])), 'saved or followed');
  const pName = p === 'all' ? '' : `${PLATFORM_NAMES[p]} `;
  const savedAll = all.filter((w) => w.kind === 'video' && w.video);
  const listAll = all.filter((w) => w.kind !== 'video');
  const saved = savedAll.filter(onP).reverse();
  const list = listAll.filter(onP);
  $('#watchCount').textContent = list.length ? `· ${list.length}` : '';
  $('#watchTabCount').textContent = all.length || '';
  // A view-only visitor sees the owner's pins, but not the how-to for pinning (nor the tab, while nothing is pinned).
  $('#watchTab').hidden = !all.length && role === 'viewer';
  if ($('#watchTab').hidden && ui.tab === 'watch') showTab('social');
  // Saved videos, newest saved first: the newest numbers while the video is still trending, else the saved copy.
  $('#savedPanel').hidden = !savedAll.length && role === 'viewer';
  $('#savedCount').textContent = saved.length ? `· ${saved.length}` : '';
  // 48 at a time, with "Show all" (hundreds of cards slow a phone down).
  const savedKey = `saved:${p}`;
  $('#savedMore').innerHTML = moreBtn(savedKey, saved.length, 48);
  $('#savedVideos').innerHTML = saved.length
    ? capped(savedKey, saved, 48).map((w, i) => {
      const live = liveVideo(w.key);
      return videoCard(live || findVideo(w.key), i, { at: w.at, live: !!live });
    }).join('')
    : savedAll.length ? `<p class="muted watch-empty">No saved ${pName}videos.</p>`
    : '<p class="muted watch-empty">No saved videos yet. Press <b>☆ Save</b> under any video in <i>Videos</i> (or in its pop-up) to keep it here. It stays until you remove it, even after it drops out of the trending lists.</p>';
  $('#watchPanel').hidden = !listAll.length && role === 'viewer';
  const how = `• <b>Video:</b> press <b>☆ Save</b> under it in <i>Videos</i> (it goes under Saved videos above, and its hashtags and sound are followed here).<br>
      • <b>Hashtag or topic:</b> click its name in <i>Trends &amp; News → Trending hashtags</i> or <i>Videos → This week</i> (or 📈 next to a hashtag in a video), then <b>☆ Watch</b>.<br>
      • <b>Sound:</b> press <b>☆</b> in its row under <i>Trends &amp; News → Sounds &amp; music</i>.`;
  $('#watchHow').hidden = !listAll.length || role === 'viewer';
  $('#watchHow').innerHTML = `To pin more:<br>${how}`;
  if (!list.length) {
    if (listAll.length) return ($('#watchList').innerHTML = `<p class="muted watch-empty">No ${pName}hashtags, topics or sounds followed.</p>`);
    $('#watchList').innerHTML = `<p class="muted watch-empty">Nothing pinned yet. To follow something day by day:<br>${how}</p>`;
    return;
  }
  $('#watchList').className = `watch-list by-${ui.watchGroup === 'type' ? 'type' : 'video'}`;
  $('#watchList').innerHTML = ui.watchGroup === 'type' ? watchByType(list) : watchByVideo(list, saved);
}
/** One followed hashtag, topic or sound. `viaNote`: how the saved videos it came from are told ('list' names them, 'others' counts the other ones). */
function pinRow(w, viaNote, fromVideo) {
  const lines = watchStatus(w);
  const name = watchName(w);
  const via = w.via || [];
  const others = via.filter((k) => k !== fromVideo);
  const note = viaNote === 'list'
    ? (via.length ? `From ${via.length === 1 ? 'saved video' : `${via.length} saved videos`}: ${esc(via.map((k) => savedVideoName(savedVideo(k))).join(', '))}` : 'Pinned by you')
    : others.length ? `Also in ${others.length} other saved video${others.length === 1 ? '' : 's'}` : '';
  return `<div class="wrow">
    <button type="button" class="wname" data-item="${w.kind}" data-key="${esc(w.key)}" title="History and details">${w.kind === 'sound' ? '♪ ' : ''}${esc(name)}</button>
    <div class="wstat">${lines.length ? lines.map((l) => `<span class="${l.dropped ? 'down' : l.move === 'new' || l.move > 0 ? 'up' : l.move < 0 ? 'down' : ''}">${esc(l.text)}</span>`).join('') : '<span class="muted">Not in the current lists</span>'}</div>
    ${note ? `<div class="wvia">${note}</div>` : ''}
    <button type="button" class="x" data-unwatch="${w.kind}" data-key="${esc(w.key)}" title="Unpin${via.length > 1 ? ' (from every saved video)' : ''}" aria-label="Unpin ${esc(name)}">✕</button>
  </div>`;
}
/** Sounds first, then hashtags A–Z. */
const pinOrder = (a, b) => (a.kind === b.kind ? watchName(a).localeCompare(watchName(b)) : a.kind === 'sound' ? -1 : 1);
/** By video: a box for each saved video (newest saved first) with its sound and hashtags, then what was pinned by hand. */
function watchByVideo(list, saved) {
  // Each saved video's hashtags and sound, in one pass.
  const forVideo = new Map();
  for (const w of list) for (const k of w.via || []) forVideo.set(k, [...(forVideo.get(k) || []), w]);
  const boxes = saved.map((v) => {
    const pins = (forVideo.get(v.key) || []).sort(pinOrder);
    if (!pins.length) return '';
    const vid = v.video;
    const cap = (vid.caption || '').replace(/\s+/g, ' ').slice(0, 70);
    return `<section class="wgroup">
      <a class="whead" href="${esc(vid.url)}" target="_blank" rel="noopener" data-play="${esc(v.key)}" title="Play it (Ctrl+click opens ${PLATFORM_NAMES[vid.platform]})">
        <span class="pbadge ${vid.platform}">${{ instagram: 'IG', facebook: 'FB', youtube: 'YT', tiktok: 'TT' }[vid.platform]}</span>
        <b>${esc(savedVideoName(v))}</b>${cap ? `<span class="muted">${esc(cap)}</span>` : ''}
      </a>
      ${pins.map((w) => pinRow(w, 'others', v.key)).join('')}
    </section>`;
  }).join('');
  const mine = list.filter((w) => !w.via?.length).sort(pinOrder);
  const empty = saved.filter((v) => !forVideo.has(v.key)).length;
  return boxes
    + (mine.length ? `<section class="wgroup"><div class="whead"><b>✋ Pinned by you</b></div>${mine.map((w) => pinRow(w, 'others')).join('')}</section>` : '')
    + (empty ? `<p class="muted watch-empty">${empty} saved video${empty === 1 ? ' has' : 's have'} no hashtags or sound to follow.</p>` : '');
}
/** By type: sounds, hashtags and topics in their own sections, the ones shared by the most saved videos first. */
function watchByType(list) {
  const isTopic = (w) => w.kind === 'tag' && placesOf('topics', w.key).length && !placesOf('hashtags', w.key).length;
  const order = (a, b) => (b.via?.length || 0) - (a.via?.length || 0) || watchName(a).localeCompare(watchName(b));
  const sections = [
    ['♪ Sounds', list.filter((w) => w.kind === 'sound')],
    ['# Hashtags', list.filter((w) => w.kind === 'tag' && !isTopic(w))],
    ['📌 Topics', list.filter(isTopic)],
  ];
  return sections.filter(([, l]) => l.length).map(([title, l]) => `<section class="wsection">
    <h3>${title} <span class="muted">· ${l.length}</span></h3>
    <div class="wsec-grid">${l.sort(order).map((w) => pinRow(w, 'list')).join('')}</div>
  </section>`).join('');
}

async function setWatch(item, on) {
  const isVideo = item.kind === 'video';
  const r = await postWithPassword('/api/watch', { kind: item.kind, key: item.key, label: item.label, hist: item.hist, video: item.video, follow: item.follow, on }, isVideo ? (on ? 'Save' : 'Remove') : on ? 'Watch' : 'Unpin');
  if (r?.cancelled) return false;
  if (!r) return toast('Could not reach server'), false;
  if (r.error) return toast(r.error), false;
  toast(isVideo ? (on ? '★ Saved in 👀 Watching' : 'Removed from saved videos') : on ? `★ Watching ${item.label}` : 'Unpinned');
  // Shown now; the live update that follows says the same.
  const old = (state.watch || []).find((w) => watchKey(w.kind, w.key) === watchKey(item.kind, item.key));
  const others = (state.watch || []).filter((w) => w !== old);
  state.watch = on ? [...others, { kind: item.kind, key: item.key, label: item.label, hist: item.hist, video: item.video, at: old?.at || new Date().toISOString() }] : others;
  // A saved video's hashtags and sound, as the server does it (its live update follows).
  if (isVideo && !on) state.watch = state.watch.flatMap((w) => (!w.via?.includes(item.key) ? [w] : w.via.length > 1 ? [{ ...w, via: w.via.filter((k) => k !== item.key) }] : []));
  if (isVideo && on) {
    for (const x of [...(item.follow?.tags || []).map((t) => ({ kind: 'tag', ...t })), ...(item.follow?.sound ? [{ kind: 'sound', ...item.follow.sound }] : [])]) {
      const i = state.watch.findIndex((w) => w.kind === x.kind && w.key === x.key);
      if (i < 0) state.watch.push({ ...x, via: [item.key] });
      else if (state.watch[i].via && !state.watch[i].via.includes(item.key)) state.watch[i] = { ...state.watch[i], via: [...state.watch[i].via, item.key] };
    }
  }
  render();
  if ($('#itemDialog').open) showItemWatch();
  if ($('#vidDialog').open) showVidSave();
  return true;
}
/** Everything the pop-up and the pin need about a hashtag/topic name or a dashboard sound key. */
function itemInfo(kind, key) {
  if (kind === 'tag') {
    // Written as in the lists (keys are lowercase).
    const k = String(key).replace(/^#/, '').toLowerCase();
    const name = [...(state.trends?.topics || []), ...(state.trends?.hashtags || []), ...(state.hashtags || [])].find((h) => (h.name || '').toLowerCase() === k)?.name
      || watchName((state.watch || []).find((w) => w.kind === 'tag' && w.key === k) || { kind: 'tag', key: k }).slice(1);
    return { kind, key: name.toLowerCase(), label: `#${name}`, hist: name.toLowerCase(), url: `https://www.tiktok.com/tag/${encodeURIComponent(name)}` };
  }
  const s = (state.sounds || []).find((x) => x.key === key);
  const w = (state.watch || []).find((x) => x.kind === 'sound' && x.key === key);
  return { kind, key, label: s ? [s.title, s.author].filter(Boolean).join(' · ') : w?.label || key, hist: s?.histKey || w?.hist || null, url: s?.url || null, sound: s };
}
/** What saving a video sends: a copy of its card, kept after it leaves the trending lists. */
function videoItem(id) {
  const v = findVideo(id);
  if (!v) return null;
  const label = [v.author?.name || v.author?.handle, (v.caption || '').slice(0, 80)].filter(Boolean).join(' · ') || PLATFORM_NAMES[v.platform];
  const video = {
    platform: v.platform, url: v.url, caption: v.caption, author: v.author, thumbnail: v.thumbnail || igPicture(v) || undefined,
    thumbnailFallback: v.thumbnailFallback, videoUrl: v.videoUrl, stats: v.stats, postedAt: v.postedAt, isShort: v.isShort,
    isVideo: v.isVideo, hashtags: v.hashtags, sound: v.sound && { title: v.sound.title, author: v.sound.author, url: v.sound.url, original: v.sound.original },
  };
  return { kind: 'video', key: id, label, video, follow: videoFollows(v) };
}
// Hashtags too common to follow (the same as the dashboard's hashtag list leaves out).
const GENERIC_TAGS = new Set(['fyp', 'foryou', 'foryoupage', 'fypシ', 'viral', 'fy', 'xyzbca', 'trending', 'reels', 'tiktok']);
/** What saving a video also follows: its hashtags and its sound (keyed as the dashboard's sound list keys them). */
function videoFollows(v) {
  const seen = new Set();
  const tags = [];
  for (const h of v.hashtags || []) {
    const name = String(h).replace(/^#/, '');
    const key = name.toLowerCase();
    if (!key || GENERIC_TAGS.has(key) || /^f+y+p+[pシ゚ﾞ]*$/u.test(key) || seen.has(key)) continue;
    seen.add(key);
    tags.push({ key, label: `#${name}` });
  }
  let sound = null;
  const s = v.sound;
  if (s?.title && ['tiktok', 'instagram'].includes(v.platform)) {
    const norm = (x) => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const key = s.original ? `${v.platform}:${s.id || norm(s.title)}` : `${norm(s.title)}|${norm(s.author)}`;
    const found = (state.sounds || []).find((x) => x.key === key);
    sound = { key, label: [s.title, s.author].filter(Boolean).join(' · '), hist: found?.histKey || undefined };
  }
  // The first five: YouTube videos can carry dozens of tags.
  return { tags: tags.slice(0, 5), sound };
}
async function toggleSaveVideo(id, btn) {
  const it = videoItem(id);
  if (!it) return toast('That video is no longer on the dashboard');
  if (btn) btn.disabled = true;
  await setWatch(it, !watching('video', id));
  if (btn) btn.disabled = false;
}
let vidNowId = null;
function showVidSave() {
  const b = $('#vidSave');
  const on = watching('video', vidNowId);
  b.hidden = !vidNowId || role === 'viewer';
  b.textContent = on ? '★ Saved' : '☆ Save';
  b.classList.toggle('on', on);
  b.title = on ? 'Saved in 👀 Watching: click to remove it' : 'Keep this video in 👀 Watching, even after it drops out of the trending lists';
}
$('#vidSave').addEventListener('click', (e) => vidNowId && toggleSaveVideo(vidNowId, e.currentTarget));
document.addEventListener('click', async (e) => {
  const sv = e.target.closest('[data-save-video]');
  if (sv) return toggleSaveVideo(sv.dataset.saveVideo, sv);
  const star = e.target.closest('[data-watch-sound]');
  if (star) {
    const it = itemInfo('sound', star.dataset.watchSound);
    star.disabled = true;
    await setWatch(it, !watching('sound', it.key));
    star.disabled = false;
    return;
  }
  const un = e.target.closest('[data-unwatch]');
  if (un) return setWatch(itemInfo(un.dataset.unwatch, un.dataset.key), false);
  const b = e.target.closest('[data-item]');
  // Ctrl/Shift/middle-click on a hashtag still opens TikTok.
  if (!b || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  openItem(b.dataset.item === 'songs' ? { kind: 'sound', key: null, hist: b.dataset.key, label: b.dataset.label } : itemInfo(b.dataset.item, b.dataset.key));
});

// ── The item pop-up: where it is now, its place day by day (chart + table), ☆ Watch ──
let itemNow = null;
async function openItem(it) {
  // From the week's summary a song comes by its library key; find it on the dashboard if it's there.
  if (it.kind === 'sound' && !it.key && it.hist) {
    const s = (state.sounds || []).find((x) => x.histKey === it.hist);
    if (s) it = itemInfo('sound', s.key);
  }
  itemNow = it;
  $('#itemTitle').textContent = it.kind === 'sound' ? `♪ ${it.label}` : it.label;
  const now = it.kind === 'tag' ? tagPopularity(it.key).lines : it.sound ? [soundPopularity(it.sound)].filter(Boolean) : [];
  $('#itemNow').innerHTML = now.length ? now.map(esc).join('<br>') : '<span class="muted">Not in the current lists.</span>';
  $('#itemOpen').hidden = !it.url;
  if (it.url) $('#itemOpen').href = it.url;
  showItemWatch();
  $('#itemChart').innerHTML = '<p class="muted">Loading its history…</p>';
  $('#itemTable').innerHTML = '';
  $('#itemTableBox').hidden = true;
  $('#itemDialog').showModal();
  if (!it.hist) {
    $('#itemChart').innerHTML = '<p class="muted">History is kept for the TikTok lists you pull (hashtags, topics and the music library). This sound isn\'t in them.</p>';
    return;
  }
  const r = await fetch(`/api/history?kind=${it.kind}&key=${encodeURIComponent(it.hist)}`, { cache: 'no-store' }).then((x) => x.json()).catch(() => null);
  if (itemNow !== it) return;
  if (!r || r.error) return ($('#itemChart').innerHTML = `<p class="muted">${esc(r?.error || 'Could not load the history.')}</p>`);
  drawHistory(r);
}
function showItemWatch() {
  const it = itemNow;
  const b = $('#itemWatch');
  b.hidden = !it?.key;
  if (!it?.key) return;
  const on = watching(it.kind, it.key);
  b.textContent = on ? '★ Watching' : '☆ Watch';
  b.classList.toggle('primary', on);
  b.title = on ? 'Click to unpin' : 'Pin it: the Watching panel and the reminder bar follow it';
}
$('#itemWatch').addEventListener('click', async () => {
  const it = itemNow;
  if (!it?.key) return;
  $('#itemWatch').disabled = true;
  const on = !watching(it.kind, it.key);
  await setWatch(it, on);
  $('#itemWatch').disabled = false;
});
$('#itemClose').addEventListener('click', () => $('#itemDialog').close());
$('#itemDialog').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

/** A line per list the item was on (up to 4): place 1 at the top, a gap when it wasn't on the list, dashes across days not pulled. */
function drawHistory(h) {
  const series = h.series.slice().sort((a, b) => b.points.filter((p) => p.place).length - a.points.filter((p) => p.place).length).slice(0, 4);
  const days = [];
  for (let d = h.from; d && d <= h.to; d = new Date(Date.parse(d + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10)) days.push(d);
  if (!series.length) {
    $('#itemChart').innerHTML = `<p class="muted">${h.archive ? `Not in any TikTok list pulled from ${esc(fmtDay(h.from + 'T12:00:00+08:00'))} to today.` : 'Only today is known: the history needs the backup (GITHUB_TOKEN) on the server.'}</p>`;
    return;
  }
  const W = 640, H = 250, L = 38, R = 120, T = 14, B = 26;
  const maxPlace = Math.max(5, ...series.flatMap((s) => s.points.map((p) => p.place || 0)));
  const nice = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000].find((n) => n >= maxPlace) || maxPlace;
  const x = (day) => L + (days.length < 2 ? (W - L - R) / 2 : (days.indexOf(day) / (days.length - 1)) * (W - L - R));
  const y = (place) => T + ((place - 1) / Math.max(1, nice - 1)) * (H - T - B);
  // Round steps (#1, #10, #20…), at most 5 of them.
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find((v) => nice / v <= 5) || nice;
  const ticks = [1, ...Array.from({ length: Math.floor(nice / step) }, (_, i) => (i + 1) * step)].filter((v, i, a) => a.indexOf(v) === i);
  const name = (s) => tagName(s.type, s.tag);
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Place by day for ${esc(h.label || '')}. Place 1 is the top.">`;
  for (const t of ticks) svg += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text class="ax" x="${L - 6}" y="${y(t) + 4}" text-anchor="end">#${t}</text>`;
  // A date under every day for a week, every few days for longer, counted back from today.
  const every = Math.max(1, Math.ceil(days.length / 8));
  days.forEach((d, i) => {
    if ((days.length - 1 - i) % every) return;
    svg += `<text class="ax" x="${x(d)}" y="${H - 6}" text-anchor="middle">${esc(fmtDay(d + 'T12:00:00+08:00'))}</text>`;
  });
  const labels = [];
  series.forEach((s, i) => {
    const c = `var(--s${i + 1})`;
    const pts = s.points;
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1], b = pts[k];
      if (!a.place || !b.place) continue;
      const gap = days.indexOf(b.day) - days.indexOf(a.day) > 1;
      svg += `<line x1="${x(a.day)}" y1="${y(a.place)}" x2="${x(b.day)}" y2="${y(b.place)}" stroke="${c}" stroke-width="2" stroke-linecap="round"${gap ? ' stroke-dasharray="4 4"' : ''}/>`;
    }
    for (const p of pts) if (p.place) svg += `<circle cx="${x(p.day)}" cy="${y(p.place)}" r="4" fill="${c}" class="dot"/>`;
    const last = [...pts].reverse().find((p) => p.place);
    if (last) labels.push({ y: y(last.place), x: x(last.day), text: `${name(s)} #${last.place}`, c });
  });
  // Direct labels at each line's last point, nudged apart so they don't overlap.
  labels.sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i++) labels[i].y = Math.max(labels[i].y, labels[i - 1].y + 14);
  for (const l of labels) svg += `<text class="lbl" x="${W - R + 8}" y="${l.y + 4}">${esc(l.text.length > 22 ? l.text.slice(0, 21) + '…' : l.text)}</text>`;
  svg += `<line class="cross" id="hxCross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>`;
  svg += `<rect class="hit" x="${L - 10}" y="0" width="${W - L - R + 20}" height="${H}"/></svg>`;
  const legend = series.length > 1 ? `<div class="vlegend">${series.map((s, i) => `<span><i style="background:var(--s${i + 1})"></i>${esc(name(s))}</span>`).join('')}</div>` : `<div class="vlegend one">${esc(name(series[0]))}</div>`;
  const pulled = (s) => s.points.length;
  $('#itemChart').innerHTML = `${legend}<div class="vwrap">${svg}<div class="vtip" id="hxTip" hidden></div></div>
    <p class="muted vnote">Place within each list on the days it was pulled, ${esc(fmtDay(h.from + 'T12:00:00+08:00'))} to today. #1 is the top. A gap: not on the list that day. Dashes: days the list wasn't pulled. ${series.map((s) => `${esc(name(s))}: pulled ${pulled(s)} day${pulled(s) === 1 ? '' : 's'}`).join(' · ')}.</p>`;
  // Hover: the nearest day, every line's place on it.
  const svgEl = $('#itemChart svg');
  const tip = $('#hxTip');
  const cross = $('#hxCross');
  svgEl.addEventListener('mousemove', (e) => {
    const box = svgEl.getBoundingClientRect();
    const vx = ((e.clientX - box.left) / box.width) * W;
    const day = days.reduce((best, d) => (Math.abs(x(d) - vx) < Math.abs(x(best) - vx) ? d : best), days[0]);
    cross.setAttribute('x1', x(day));
    cross.setAttribute('x2', x(day));
    cross.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.innerHTML = `<b>${esc(fmtDay(day + 'T12:00:00+08:00'))}</b>${series.map((s, i) => {
      const p = s.points.find((q) => q.day === day);
      return `<div><i style="background:var(--s${i + 1})"></i>${esc(name(s))}: ${p ? (p.place ? `#${p.place} of ${p.of}${p.views ? ` · ${fmt(p.views)}` : ''}` : 'not on the list') : '<span class="muted">not pulled</span>'}</div>`;
    }).join('')}`;
    const px = (x(day) / W) * box.width;
    tip.style.left = `${Math.min(px + 12, box.width - tip.offsetWidth - 4)}px`;
  });
  svgEl.addEventListener('mouseleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
  // The same as a table.
  const rows = days.filter((d) => series.some((s) => s.points.some((p) => p.day === d))).reverse();
  $('#itemTable').innerHTML = `<table><thead><tr><th>Day</th>${series.map((s) => `<th>${esc(name(s))}</th>`).join('')}</tr></thead><tbody>${rows.map((d) => `<tr><td>${esc(fmtDay(d + 'T12:00:00+08:00'))}</td>${series.map((s) => {
    const p = s.points.find((q) => q.day === d);
    return `<td>${p ? (p.place ? `#${p.place} of ${p.of}` : 'not on list') : '–'}</td>`;
  }).join('')}</tr>`).join('')}</tbody></table>`;
  $('#itemTableBox').hidden = false;
}

// ── This week: climbers, fallers, most consistent, new arrivals, dropped out (from the archive) ──
let weekly = null;
let weeklyFor = '';
let weeklyLoading = false;
async function loadWeekly() {
  // Again after each import (or tag change), and on a new day.
  const key = `${myDayOf()}|${Object.values(state.trends?.imports || {}).map((m) => `${m.importedAt}:${(m.tags || []).map((t) => t.tag + t.at).join()}`).join('|')}|${state.sources?.instagram?.updatedAt}|${state.sources?.facebook?.updatedAt}`;
  if (key === weeklyFor || weeklyLoading) return renderWeekly();
  weeklyLoading = true;
  // The server works it out a moment after an import.
  if (weeklyFor) await new Promise((r) => setTimeout(r, 2500));
  const r = await fetch('/api/weekly', { cache: 'no-store' }).then((x) => (x.status === 401 ? toLogin() : x.json())).catch(() => null);
  weeklyLoading = false;
  if (r && !r.error) { weekly = r; weeklyFor = key; }
  else if (!weekly) weekly = { error: r?.error || 'Could not load the week.' };
  renderWeekly();
}
const WEEK_TYPES = [['posts', 'Top posts'], ['topics', 'Topics'], ['hashtags', 'Hashtags'], ['songs', 'Music library']];
function renderWeekly() {
  const el = $('#week');
  if (!weekly) return (el.innerHTML = '<p class="muted">Loading the week…</p>');
  if (weekly.error) return (el.innerHTML = `<p class="muted">${esc(weekly.error)}</p>`);
  const has = (t) => (t === 'posts' ? POST_PLATS.some((p) => weekly.posts?.[p]?.length) : weekly.lists?.[t]?.length);
  if (!has(ui.weekType)) ui.weekType = WEEK_TYPES.find(([t]) => has(t))?.[0] || 'topics';
  $('#weekType').innerHTML = WEEK_TYPES.map(([t, label]) => `<button type="button" data-v="${t}" class="${ui.weekType === t ? 'on' : ''}${has(t) ? '' : ' none'}">${label}</button>`).join('');
  $('#weekRange').textContent = `· ${fmtDay(weekly.from + 'T12:00:00+08:00')} – ${fmtDay(weekly.to + 'T12:00:00+08:00')}`;
  if (ui.weekType === 'posts') return renderTopPosts(el);
  const tags = weekly.lists?.[ui.weekType] || [];
  const sel = $('#weekTag');
  sel.hidden = tags.length < 2;
  sel.innerHTML = `<option value="">All categories</option>${tags.map((t) => `<option value="${esc(t.tag)}">${esc(t.tag || 'No tag')} · ${t.pulls} pull${t.pulls === 1 ? '' : 's'}</option>`).join('')}`;
  if (!tags.some((t) => t.tag === ui.weekTag)) ui.weekTag = '';
  sel.value = ui.weekTag;
  const chosen = ui.weekTag ? tags.filter((t) => t.tag === ui.weekTag) : tags;
  const usable = chosen.filter((t) => t.pulls > 1);
  if (!usable.length) {
    const sofar = chosen.map((t) => `${t.tag || 'No tag'} (${fmtDay(t.lastDay + 'T12:00:00+08:00')})`).join(', ');
    el.innerHTML = `<p class="muted">The week's summary compares a list's first and last pull this week, so it needs the same list pulled on two different days.${sofar ? ` So far, pulled on one day only: ${esc(sofar)}.` : ' Nothing pulled this week yet.'}${weekly.archive ? '' : ' (The earlier days come from the backup, which isn\'t set up on this server.)'}</p>`;
    return;
  }
  const all = usable.length > 1;
  const pick = (k, sort, keep = () => true) => usable.flatMap((t) => t[k].map((x) => ({ ...x, tag: t.tag }))).filter(keep).sort(sort).slice(0, 10);
  // A move of one place is mostly another item passing by, so climbers and fallers start at 2.
  const big = (x) => Math.abs(x.by) >= 2;
  const boxes = [
    ['▲ Biggest climbers', pick('up', (a, b) => b.by - a.by, big), (x) => `<b class="mv up">▲${x.by}</b> <span class="muted">now #${x.place}</span>`],
    ['▼ Biggest fallers', pick('down', (a, b) => a.by - b.by, big), (x) => `<b class="mv down">▼${-x.by}</b> <span class="muted">now #${x.place}</span>`],
    ['🔁 Most consistent', pick('steady', (a, b) => b.count / (usable.find((t) => t.tag === b.tag)?.pulls || 1) - a.count / (usable.find((t) => t.tag === a.tag)?.pulls || 1) || a.avg - b.avg),
      (x) => `<span class="muted">${x.count}/${usable.find((t) => t.tag === x.tag)?.pulls} pulls · avg #${x.avg}</span>`],
    ['✨ New arrivals', pick('arrivals', (a, b) => a.place - b.place), (x) => `<span class="muted">#${x.place}</span>`],
    ['👋 Dropped out', pick('dropped', (a, b) => a.place - b.place), (x) => `<span class="muted">was #${x.place}</span>`],
  ];
  const kind = ui.weekType === 'songs' ? 'songs' : 'tag';
  el.innerHTML = `<p class="muted wnote">${usable.map((t) => `${esc(t.tag || 'No tag')}: ${t.pulls} pulls, ${esc(fmtDay(t.firstDay + 'T12:00:00+08:00'))} vs ${esc(fmtDay(t.lastDay + 'T12:00:00+08:00'))}`).join(' · ')}. Climbers and fallers moved 2+ places. Click a name for its history.</p>
    <div class="wgrid">${boxes.map(([title, list, val]) => `<div class="wbox"><h3>${title}</h3>${list.length ? `<ol>${list.map((x) => `<li><button type="button" class="wname" data-item="${kind}" data-key="${esc(kind === 'tag' ? x.label : x.key)}" data-label="${esc(x.label)}">${esc(kind === 'tag' ? '#' + x.label : x.label)}</button>${all && x.tag ? `<small class="muted">${esc(x.tag)}</small>` : ''}<span class="wval">${val(x)}</span></li>`).join('')}</ol>` : '<p class="muted">None.</p>'}</div>`).join('')}</div>`;
}
$('#weekType').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) { ui.weekType = b.dataset.v; ui.weekTag = ''; saveUi(); renderWeekly(); } });
$('#weekTag').addEventListener('change', (e) => {
  if (ui.weekType === 'posts') ui.weekPostPlat = e.target.value;
  else ui.weekTag = e.target.value;
  saveUi();
  renderWeekly();
});

// ── This week → Top posts: the week's best TikTok, Instagram and Facebook posts, with an Excel download ──
// TikTok's come from the TikTok One imports (the archive), Instagram's and Facebook's from the Apify pulls
// (the server keeps a week of them). Each post once, with the biggest numbers it had.
const POST_PLATS = ['tiktok', 'instagram', 'facebook'];
const postReach = (p) => (p.likes || 0) + (p.comments || 0);
const postSource = (p) => (p.platform === 'tiktok' ? (p.source ? `TikTok One · ${p.source}` : 'TikTok One') : p.source ? `via ${p.source}` : '');
/** The week's posts with the filters chosen, best first. `plat` is one platform, or 'all'. */
function weekPosts(plat) {
  const month = Date.now() - 30 * 864e5;
  const by = ui.weekPostSort === 'reach' ? postReach : (p) => p.views || 0;
  return POST_PLATS.filter((p) => plat === 'all' || p === plat).flatMap((p) => weekly.posts?.[p] || [])
    // A hashtag search brings back old posts too; the date is unknown for some (kept).
    .filter((p) => ui.weekPostRecent === false || !p.postedAt || Date.parse(p.postedAt) >= month)
    .sort((a, b) => by(b) - by(a) || postReach(b) - postReach(a));
}
function renderTopPosts(el) {
  const sel = $('#weekTag');
  const plat = POST_PLATS.includes(ui.weekPostPlat) ? ui.weekPostPlat : 'all';
  sel.hidden = false;
  sel.innerHTML = `<option value="all">All platforms</option>${POST_PLATS.map((p) => `<option value="${p}">${PLATFORM_NAMES[p]}</option>`).join('')}`;
  sel.value = plat;
  const reach = ui.weekPostSort === 'reach';
  const val = (p) => (reach ? `${fmt(p.likes)} ♥ · ${fmt(p.comments)} 💬` : p.views ? `${fmt(p.views)} views` : `${fmt(p.likes)} ♥`);
  const row = (p) => {
    const when = p.postedAt ? `posted ${fmtDay(p.postedAt)}` : '';
    const title = [p.caption, `${fmt(p.views)} views · ${fmt(p.likes)} likes · ${fmt(p.comments)} comments`, postSource(p), when].filter(Boolean).join('\n');
    return `<li><a class="wname" href="${esc(p.url || '#')}" target="_blank" rel="noopener" title="${esc(title)}">${esc(p.caption || p.author || 'Post')}</a>`
      + `<small class="muted">${esc([p.author, postSource(p), when].filter(Boolean).join(' · '))}</small><span class="wval">${val(p)}</span></li>`;
  };
  const shown = plat === 'all' ? POST_PLATS : [plat];
  const per = plat === 'all' ? 10 : 30;
  // When the week's log of Instagram and Facebook posts started, if that's within the week.
  const firstLogged = ['instagram', 'facebook'].flatMap((p) => weekly.posts?.[p] || []).map((p) => p.first).filter(Boolean).sort()[0];
  const partial = firstLogged && myDayOf(firstLogged) > weekly.from ? ` Instagram and Facebook are kept from ${fmtDay(firstLogged)} on.` : '';
  el.innerHTML = `<div class="wpost-bar">
      <div class="seg small" id="weekPostSort"><button type="button" data-v="views" class="${reach ? '' : 'on'}">Most viewed</button><button type="button" data-v="reach" class="${reach ? 'on' : ''}">Most likes + comments</button></div>
      <label class="wpost-recent"><input type="checkbox" id="weekPostRecent"${ui.weekPostRecent === false ? '' : ' checked'}> Posted in the last 30 days</label>
      <button type="button" class="btn sm" id="weekPostsXlsx" title="Download every post of the week shown here (all, not just the top) as an Excel file">⬇ Excel</button>
    </div>
    <p class="muted wnote">Posts seen in this week's pulls, each once with its biggest numbers. TikTok: TikTok One imports. Instagram and Facebook: the Apify pulls.${partial} Click a post to open it.</p>
    <div class="wgrid wposts">${shown.map((p) => {
      const list = weekPosts(p).slice(0, per);
      return `<div class="wbox"><h3>${PLATFORM_NAMES[p]}</h3>${list.length ? `<ol>${list.map(row).join('')}</ol>` : '<p class="muted">No posts this week yet.</p>'}</div>`;
    }).join('')}</div>`;
}
$('#week').addEventListener('click', (e) => {
  const b = e.target.closest('#weekPostSort [data-v]');
  if (b) { ui.weekPostSort = b.dataset.v; saveUi(); renderWeekly(); return; }
  if (e.target.id === 'weekPostsXlsx') {
    const plat = POST_PLATS.includes(ui.weekPostPlat) ? ui.weekPostPlat : 'all';
    const rows = [['Platform', 'Place', 'Post', 'Account', 'Views', 'Likes', 'Comments', 'Found by', 'Posted (MYT)', 'First seen (MYT)', 'Last seen (MYT)', 'Times seen', 'Link']];
    for (const p of POST_PLATS.filter((x) => plat === 'all' || x === plat)) {
      weekPosts(p).forEach((x, i) => rows.push([PLATFORM_NAMES[p], i + 1, x.caption || '', x.author || '', x.views || 0, x.likes || 0, x.comments || 0,
        postSource(x).replace(/^via /, ''), myTime(x.postedAt), myTime(x.first), myTime(x.last), x.seen || 1, x.url || '']));
    }
    if (rows.length < 2) return toast('No posts this week with these filters.');
    downloadXlsx('top-posts-week', rows);
  }
});
$('#week').addEventListener('change', (e) => {
  if (e.target.id !== 'weekPostRecent') return;
  ui.weekPostRecent = e.target.checked;
  saveUi();
  renderWeekly();
});

// ── Downloads: the lists as Excel files for reports (whatever the filters show, every row, not just the top) ──
// A real .xlsx, built here: a zip (stored, not compressed) of the few XML parts Excel needs.
// Bold header row that stays put when scrolling, filter arrows, fitted column widths,
// numbers as numbers (1,234,567) and clickable links.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zipStore(files) {
  const enc = new TextEncoder();
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of files) {
    const nameB = enc.encode(name);
    const data = enc.encode(text);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    [[4, 20], [6, 0x0800], [8, 0], [10, time], [12, date], [26, nameB.length]].forEach(([o, v]) => local.setUint16(o, v, true));
    [[14, crc], [18, data.length], [22, data.length]].forEach(([o, v]) => local.setUint32(o, v, true));
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    [[4, 20], [6, 20], [8, 0x0800], [10, 0], [12, time], [14, date], [28, nameB.length]].forEach(([o, v]) => cen.setUint16(o, v, true));
    [[16, crc], [20, data.length], [24, data.length], [42, offset]].forEach(([o, v]) => cen.setUint32(o, v, true));
    parts.push(local, nameB, data);
    central.push(cen, nameB);
    offset += 30 + nameB.length + data.length;
  }
  const size = central.reduce((n, b) => n + b.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
const XLSX_NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const XLSX_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
// Styles: 0 plain, 1 header (bold white on blue), 2 number 1,234, 3 link (blue, underlined).
const XLSX_STYLES = `${XML_HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="3"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font><font><u/><sz val="11"/><color rgb="FF0563C1"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2F5597"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
function xlsxBlob(sheetName, rows) {
  // Characters XML can't hold are dropped; & < > " are escaped.
  const x = (v) => String(v).replace(/[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const col = (i) => { let s = ''; for (let n = i + 1; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
  const isLink = (v) => typeof v === 'string' && /^https?:\/\/\S+$/.test(v);
  const links = [];
  const widths = rows[0].map(() => 6);
  const body = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
    if (v == null || v === '') return '';
    const ref = col(ci) + (ri + 1);
    const num = typeof v === 'number' && Number.isFinite(v);
    // Links show without https:// so the column stays readable; the click still goes to the full address.
    const shown = num ? v.toLocaleString('en') : isLink(v) && ri ? v.replace(/^https?:\/\//, '') : String(v);
    widths[ci] = Math.max(widths[ci], Math.min(ri ? 60 : 40, shown.length + 2));
    if (ri === 0) return `<c r="${ref}" s="1" t="inlineStr"><is><t>${x(v)}</t></is></c>`;
    if (num) return `<c r="${ref}" s="2"><v>${v}</v></c>`;
    if (isLink(v)) {
      links.push(v);
      return `<c r="${ref}" s="3" t="inlineStr"><is><t>${x(shown)}</t></is></c>`;
    }
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${x(v)}</t></is></c>`;
  }).join('')}</row>`).join('');
  // Link refs, in the same order as the links list.
  const linkRefs = [];
  rows.forEach((r, ri) => ri && r.forEach((v, ci) => isLink(v) && linkRefs.push(col(ci) + (ri + 1))));
  const lastCol = col(rows[0].length - 1);
  const sheet = `${XML_HEAD}<worksheet ${XLSX_NS}><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    + `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    + `<sheetData>${body}</sheetData><autoFilter ref="A1:${lastCol}${rows.length}"/>`
    + (links.length ? `<hyperlinks>${linkRefs.map((ref, i) => `<hyperlink ref="${ref}" r:id="rId${i + 1}"/>`).join('')}</hyperlinks>` : '')
    + '</worksheet>';
  const name = x(sheetName.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
  const rels = (list) => `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.join('')}</Relationships>`;
  return zipStore([
    ['[Content_Types].xml', `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ['_rels/.rels', rels([`<Relationship Id="rId1" Type="${XLSX_REL}/officeDocument" Target="xl/workbook.xml"/>`])],
    ['xl/workbook.xml', `${XML_HEAD}<workbook ${XLSX_NS}><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${name.replace(/'/g, "''")}'!$A$1:$${lastCol}$${rows.length}</definedName></definedNames></workbook>`],
    ['xl/_rels/workbook.xml.rels', rels([`<Relationship Id="rId1" Type="${XLSX_REL}/worksheet" Target="worksheets/sheet1.xml"/>`, `<Relationship Id="rId2" Type="${XLSX_REL}/styles" Target="styles.xml"/>`])],
    ['xl/worksheets/sheet1.xml', sheet],
    ...(links.length ? [['xl/worksheets/_rels/sheet1.xml.rels', rels(links.map((u, i) => `<Relationship Id="rId${i + 1}" Type="${XLSX_REL}/hyperlink" Target="${x(u)}" TargetMode="External"/>`))]] : []),
    ['xl/styles.xml', XLSX_STYLES],
  ]);
}
function downloadXlsx(name, rows) {
  const file = `${name}-${myDayOf()}.xlsx`;
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(xlsxBlob(name, rows)), download: file });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`⬇ ${file}: ${rows.length - 1} rows`);
}
const moveText = (m) => (m === 'new' ? 'new' : m > 0 ? `up ${m}` : m < 0 ? `down ${-m}` : '');
const myTime = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

$('#tagsCsv').addEventListener('click', () => {
  const p = ui.tagPlatform;
  const tiktokToo = p === 'all' || p === 'tiktok';
  const pick = ttTag();
  const rows = [['List', 'Category', 'Place', 'Hashtag or topic', 'Views', 'Posts', 'Videos', 'Movement', 'Pulled (MYT)', 'Watching', 'Link']];
  for (const [type, listName] of [['hashtags', 'TikTok trending hashtags'], ['topics', 'TikTok One trending topics']]) {
    if (!tiktokToo) continue;
    const list = state.trends?.[type] || [];
    const place = new Map();
    const counts = new Map();
    for (const h of list) { const t = h.tag || ''; counts.set(t, (counts.get(t) || 0) + 1); place.set(h, counts.get(t)); }
    for (const h of byMove(list.filter((x) => !pick || (x.tag || '') === pick))) {
      rows.push([listName, h.tag || '', place.get(h), h.name, h.views || '', h.posts || '', '', moveText(h.move), myTime(h.pulledAt), watching('tag', h.name) ? 'yes' : '', `https://www.tiktok.com/tag/${encodeURIComponent(h.name)}`]);
    }
  }
  const derived = byPlatformCount(p === 'all' ? state.hashtags || [] : (state.hashtags || []).filter((h) => h.platforms?.includes(p)), p);
  derived.forEach((h, i) => {
    const on = onPlatform(h, p);
    rows.push([`In trending videos (${p === 'all' ? (h.platforms || []).map((x) => PLATFORM_NAMES[x]).join(' + ') : PLATFORM_NAMES[p]})`, '', i + 1, h.name, on.views || '', '', on.videos, '', '', watching('tag', h.name) ? 'yes' : '', `https://www.tiktok.com/tag/${encodeURIComponent(h.name)}`]);
  });
  if (rows.length < 2) return toast('Nothing to download with these filters.');
  downloadXlsx('hashtags', rows);
});
$('#soundsCsv').addEventListener('click', () => {
  const p = ui.soundPlatform;
  const ofKind = (state.sounds || []).filter((s) => ui.soundKind === 'all' || s.kind === ui.soundKind);
  const list = byPlatformCount(p === 'all' ? ofKind : ofKind.filter((s) => s.platforms?.includes(p)), p);
  const rows = [['Place', 'Title', 'Artist', 'Kind', 'Platforms', 'TikTok rank', 'YouTube rank', 'Videos', 'Views', 'Movement', 'Watching', 'Link']];
  list.forEach((s, i) => {
    const on = onPlatform(s, p);
    rows.push([i + 1, s.title, s.author || '', s.original ? 'Original / SFX' : 'Music', (s.platforms || []).map((x) => PLATFORM_NAMES[x]).join(' + '), s.trendRank || '', s.ytRank || '', on.videos || '', on.views || '', moveText(s.move), watching('sound', s.key) ? 'yes' : '', s.url || s.examples?.[0]?.url || '']);
  });
  if (rows.length < 2) return toast('Nothing to download with these filters.');
  downloadXlsx('sounds', rows);
});

connect();
