const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const fmt = (n) => (n ? compact.format(n) : '0');

const MEDIA_HOSTS = ['tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'ibyteimg.com', 'muscdn.com', 'tiktokv.com', 'byteoversea.com', 'cdninstagram.com', 'fbcdn.net'];
function media(url) {
  if (!url) return '';
  try {
    const h = new URL(url).hostname;
    return MEDIA_HOSTS.some((d) => h === d || h.endsWith('.' + d)) ? `/api/media?url=${encodeURIComponent(url)}` : url;
  } catch { return ''; }
}

function ago(iso) {
  if (!iso) return '';
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 0) return 'in ' + until(iso);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
function until(iso) {
  const s = Math.max(0, (Date.parse(iso) - Date.now()) / 1000);
  if (s < 60) return `${Math.ceil(s)}s`;
  if (s < 3600) return `${Math.ceil(s / 60)}m`;
  return `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`;
}

// ── State ────────────────────────────────────────────────────────────
let state = null;
const ui = { platform: 'all', sort: 'score', ttTag: '', soundKind: 'all', soundPlatform: 'all', tagPlatform: 'all', tagMove: 'all', lang: 'all', tab: 'social', jobSource: 'all', jobQuery: 'all', jobSort: 'newest' };
let jobSearch = '';
const seenNews = new Set();
let firstNewsLoad = true;
const freshNews = new Set();
let flashNews = new Set();

try {
  const saved = JSON.parse(localStorage.getItem('pulse-ui') || '{}');
  Object.assign(ui, saved);
  if (saved.theme) document.documentElement.dataset.theme = saved.theme;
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
const JOB_SITES = { jobstreet: 'JobStreet', linkedin: 'LinkedIn', indeed: 'Indeed', google: 'Google Jobs', careerjet: 'Careerjet' };
for (const [k, v] of Object.entries(JOB_SITES)) LABEL[`jobs_${k}`] = v;

function statusChip(k) {
  const s = state.sources[k];
  const prov = state.providers[k === 'tiktokTrends' ? 'tiktok' : k];
  if (!s) return '';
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
  const hidden = localStorage.getItem('pulse-remind-hide') === today;
  el.hidden = !items.length || hidden;
  if (el.hidden) return;
  el.innerHTML = `<b>📅 TikTok lists to update</b>${items.map((x) => `<span class="ri"${x.title ? ` title="${esc(x.title)}"` : ''}>${esc(x.name)} <span class="muted">· ${esc(x.note)}</span> <a href="${esc(x.url)}" target="_blank" rel="noopener">Open ↗</a></span>`).join('')}<button type="button" class="x" data-remind-hide title="Hide until tomorrow" aria-label="Hide until tomorrow">✕</button>`;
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

function renderStatus() {
  $('#status').innerHTML = ['tiktok', 'instagram', 'facebook', 'youtube', 'tiktokTrends'].map(statusChip).join('') + importChip() + ['searchTrends', 'news'].map(statusChip).join('');
  $('#jobStatus').innerHTML = Object.keys(JOB_SITES).map((k) => statusChip(`jobs_${k}`)).join('');
}

function allVideos() {
  const v = state.videos;
  let list = ui.platform === 'all' ? PLATFORMS.flatMap((p) => v[p] || []) : [...(v[ui.platform] || [])];
  // A chosen TikTok tag shows only the TikTok videos pulled for it; other platforms are untouched.
  const tag = ttTag();
  if (tag) list = list.filter((x) => x.platform !== 'tiktok' || x.tags?.includes(tag));
  const sorters = {
    score: (a, b) => b.score - a.score,
    views: (a, b) => b.stats.views - a.stats.views,
    likes: (a, b) => b.stats.likes - a.stats.likes,
    newest: (a, b) => Date.parse(b.postedAt || 0) - Date.parse(a.postedAt || 0),
  };
  return list.sort(sorters[ui.sort]);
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
  $('#vidFrame').className = !e || e.tall ? 'tall' : 'wide';
  playIn(v.platform === 'tiktok' && v.videoUrl ? media(v.videoUrl) : '', e, v.platform === 'tiktok' && v.fromCreativeCenter);
  $('#vidTitle').textContent = who ? `${who}${v.author?.handle && v.author.handle !== who ? ` · @${v.author.handle}` : ''}` : PLATFORM_NAMES[v.platform];
  const st = v.stats || {};
  $('#vidStats').textContent = [st.views && `▶ ${fmt(st.views)} views`, st.likes && `♥ ${fmt(st.likes)}`, st.comments && `💬 ${fmt(st.comments)}`, st.shares && `↗ ${fmt(st.shares)}`].filter(Boolean).join(' · ');
  showVideoDetails(v);
  $('#vidOpen').href = v.url;
  $('#vidOpen').textContent = `Open on ${PLATFORM_NAMES[v.platform]} ↗`;
  const cu = creatorUrl(v);
  $('#vidCreator').hidden = !cu;
  if (cu) $('#vidCreator').href = cu;
  dlg.showModal();
}
// Imported TikTok One videos come with a link to the video file, played here directly (through /api/media).
// TikTok's own embed player is the fallback: it refuses some browsers, and the file link expires after about a day.
function playIn(direct, e, imported) {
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
    note(e ? "The saved video link has expired, so this is TikTok's own player. Pull the list again to play it here." : 'The saved video link has expired. Use "Open on TikTok".');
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
  $('#vsCaption').textContent = caption || 'No caption.';
  $('#vsTagCount').textContent = tags.length ? `· ${tags.length}` : '';
  $('#vsTags').innerHTML = tags.length
    ? tags.map((t) => {
      const pop = tagPopularity(t);
      return `<div class="vs-tag"><button type="button" class="htag${pop.hot ? ' official' : ''}" data-copy-text="#${esc(t)}" title="Copy #${esc(t)}">#${esc(t)}</button>`
        + `<span class="vs-pop${pop.lines.length ? '' : ' muted'}">${pop.lines.length ? pop.lines.map(esc).join('<br>') : 'Not in your trend lists'}</span>`
        + `<a class="vs-link" href="https://www.tiktok.com/tag/${encodeURIComponent(t)}" target="_blank" rel="noopener" title="#${esc(t)} on TikTok">↗</a></div>`;
    }).join('')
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
  const v = PLATFORMS.flatMap((p) => state.videos?.[p] || []).find((x) => x.id === a.dataset.play);
  if (!v || !(embedOf(v) || (v.platform === 'tiktok' && v.videoUrl))) return;
  e.preventDefault();
  openVideo(v);
});

function videoCard(v, i) {
  const s = v.sound;
  const soundHtml = s
    ? `<a class="soundchip ${s.original ? 'original' : ''}" href="${esc(s.url || v.url)}" target="_blank" rel="noopener" title="${esc(s.title)}${s.author ? ' · ' + esc(s.author) : ''}">${s.original ? '🎙' : '♪'} <span>${esc(s.title)}${s.author ? ' · ' + esc(s.author) : ''}</span></a>`
    : '';
  const thumb = media(v.thumbnail);
  return `<article class="vcard">
    <a class="thumb" href="${esc(v.url)}" target="_blank" rel="noopener"${embedOf(v) || (v.platform === 'tiktok' && v.videoUrl) ? ` data-play="${esc(v.id)}" title="Play here (Ctrl+click opens ${PLATFORM_NAMES[v.platform]})"` : ''}>
      ${thumb ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(thumb)}" data-fb="${esc(media(v.thumbnailFallback))}" alt="" onerror="if (this.dataset.fb) { this.src = this.dataset.fb; this.dataset.fb = ''; } else this.remove()">` : ''}
      <span class="noimg">▶</span>
      <span class="rank">#${i + 1}</span>
      <span class="pbadge ${v.platform}">${{ instagram: 'IG', facebook: 'FB', youtube: v.isShort ? 'YT Shorts' : 'YouTube', tiktok: 'TikTok' }[v.platform]}</span>
      <div class="overlay-stats">
        ${v.stats.views ? `<span>▶ ${fmt(v.stats.views)}</span>` : ''}
        <span>♥ ${fmt(v.stats.likes)}</span>
        <span>💬 ${fmt(v.stats.comments)}</span>
        ${v.stats.shares ? `<span>↗ ${fmt(v.stats.shares)}</span>` : ''}
      </div>
    </a>
    <div class="vbody">
      <div class="author">${creatorUrl(v) ? `<a href="${esc(creatorUrl(v))}" target="_blank" rel="noopener" title="Creator's page">${esc(v.author?.name || v.author?.handle)}</a>` : esc(v.author?.name || v.author?.handle || 'Unknown')}${v.author?.handle && v.author.handle !== v.author.name ? ` <span class="muted">@${esc(v.author.handle)}</span>` : ''}</div>
      <div class="caption" title="${esc(v.caption)}">${esc(v.caption) || '<i>No caption</i>'}</div>
      ${soundHtml}
      <div class="vfoot"><span>${ago(v.postedAt)}</span>${v.velocity ? `<span class="velocity">🔥 ${fmt(v.velocity)}/hr</span>` : ''}</div>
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
  return { list, where };
}

function renderVideos() {
  const rm = removable();
  $('#removeVideos').hidden = !rm.list.length;
  $('#removeVideos').textContent = `🧹 Remove ${rm.list.length}`;
  $('#removeVideos').title = `Take these ${rm.list.length} ${rm.where} off the dashboard. They stay saved in the backup. Needs the refresh password.`;
  $('#restoreVideos').hidden = !state.removedVideos;
  $('#restoreVideos').textContent = `↩ Restore ${state.removedVideos || ''}`;
  const tags = allTtTags();
  $('#ttTagSel').hidden = !tags.length;
  $('#ttTagSel').innerHTML = `<option value="">🏷 All TikTok tags</option>${tags.map((t) => `<option value="${esc(t)}">🏷 ${esc(t)}</option>`).join('')}`;
  $('#ttTagSel').value = ttTag();
  $('#untagBtn').hidden = !ttTag();
  $('#untagBtn').title = `Take the tag "${ttTag()}" off its pulls (videos, topics, hashtags, songs). Nothing is deleted. Needs the refresh password.`;
  const anyConnected = PLATFORMS.some((k) => state.providers[k]?.connected);
  const list = allVideos();
  $('#videoCount').textContent = list.length ? `· ${list.length}` : '';
  // Imported TikTok videos show even when no video source is connected.
  if (!anyConnected && !list.length) return ($('#videos').innerHTML = setupCard());
  if (!list.length) {
    const platforms = ui.platform === 'all' ? PLATFORMS : [ui.platform];
    const running = platforms.some((k) => state.sources[k].running);
    const errors = platforms.map((k) => state.sources[k].error && `${LABEL[k]}: ${state.sources[k].error}`).filter(Boolean);
    const notConn = platforms.filter((k) => !state.providers[k].connected).map((k) => `${LABEL[k]}: ${state.providers[k].hint}`);
    if (running) return ($('#videos').innerHTML = Array(8).fill('<div class="skeleton"></div>').join(''));
    return ($('#videos').innerHTML = `<div class="empty" style="grid-column:1/-1">No videos yet.<br>${[...errors, ...notConn].map(esc).join('<br>')}</div>`);
  }
  $('#videos').innerHTML = list.slice(0, 120).map(videoCard).join('');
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

for (const [sel, key] of [['#soundPlatform', 'soundPlatform'], ['#tagPlatform', 'tagPlatform']]) {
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
      <a class="scover" href="${esc(link)}" target="_blank" rel="noopener">${s.cover ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(media(s.cover))}" alt="" onerror="this.remove()">` : s.original ? '🎙' : '♪'}</a>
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
      ${audio ? `<button class="play ${playing === audio ? 'on' : ''}" data-audio="${esc(audio)}" aria-label="Preview">${playing === audio ? '❚❚' : '▶'}</button>` : '<span></span>'}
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
    `<a class="htag official" target="_blank" rel="noopener"${h.category || h.move ? ` title="${esc([h.category, moveTitle(h.move)].filter(Boolean).join(' · '))}"` : ''} href="https://www.tiktok.com/tag/${encodeURIComponent(h.name)}">#${esc(h.name)}${moveBadge(h.move)}${h.posts ? `<small>${fmt(h.posts)} posts</small>` : h.views ? `<small>${fmt(h.views)} views</small>` : ''}</a>`).join('')}${moreBtn(key, list.length, max)}</div>`;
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
      return `<span class="htag" title="Used in ${on.videos} video${on.videos === 1 ? '' : 's'}${on.views ? ` · ${fmt(on.views)} views` : ''}${h.platforms?.length ? ` · ${esc(h.platforms.map((x) => PLATFORM_NAMES[x] || x).join(', '))}` : ''}">#${esc(h.name)}<small>${on.videos}</small></span>`;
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

function renderNews() {
  const items = state.news.filter((n) => ui.lang === 'all' || n.lang === ui.lang).slice(0, 80);
  if (!items.length) {
    const s = state.sources.news;
    $('#news').innerHTML = `<li class="empty">${s.running || !s.updatedAt ? 'Loading headlines…' : esc(s.error || 'No headlines')}</li>`;
    return;
  }
  $('#news').innerHTML = items.map((n) => {
    const fresh = freshNews.has(n.id);
    return `<li class="${flashNews.has(n.id) ? 'fresh' : ''}"><a href="${esc(n.url)}" target="_blank" rel="noopener" class="${n.image ? '' : 'noimg'}">
      <div>
        <div class="ntitle">${fresh ? '<span class="new">NEW</span>' : ''}${esc(n.title)}</div>
        <div class="nmeta">${esc(n.source)} · ${ago(n.publishedAt)}</div>
      </div>
      ${n.image ? `<img class="nimg" loading="lazy" referrerpolicy="no-referrer" src="${esc(n.image)}" alt="" onerror="this.parentElement.classList.add('noimg');this.remove()">` : ''}
    </a></li>`;
  }).join('');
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

// ── Jobs ─────────────────────────────────────────────────────────────
function jobSetupCard() {
  return `<div class="setup">
    <h3>Connect job sources</h3>
    <p>LinkedIn, JobStreet, Indeed, Maukerja and Hiredly don't offer public job-search APIs, so each site is reached a different way:</p>
    <ol>
      <li><b>Google Jobs (free, 250 searches/month):</b> sign up at <a href="https://serpapi.com/users/sign_up" target="_blank" rel="noopener"><u>serpapi.com</u></a> and set <code>SERPAPI_KEY</code>. Google lists jobs from Maukerja, Hiredly, JobStreet, LinkedIn and more.</li>
      <li><b>Careerjet (free):</b> register as a publisher at <a href="https://www.careerjet.com/partners/register/as-publisher" target="_blank" rel="noopener"><u>careerjet.com/partners</u></a> and set <code>CAREERJET_API_KEY</code>.</li>
      <li><b>JobStreet, LinkedIn, Indeed (paid via Apify):</b> set <code>APIFY_TOKEN</code>. Costs about $0.002 per job on JobStreet and LinkedIn, $0.0001 on Indeed.</li>
    </ol>
    <p>Then restart with <code>npm start</code>. Searches are set by <code>JOB_QUERIES</code> in <code>.env</code>.</p>
  </div>`;
}

function filteredJobs() {
  const q = jobSearch.trim().toLowerCase();
  let list = state.jobs.filter((j) =>
    (ui.jobSource === 'all' || j.sites.some((s) => s.source === ui.jobSource)) &&
    (ui.jobQuery === 'all' || j.query === ui.jobQuery) &&
    (!q || `${j.title} ${j.company} ${j.location} ${j.via || ''}`.toLowerCase().includes(q)));
  if (ui.jobSort === 'salary') list = [...list].sort((a, b) => (!!b.salary - !!a.salary) || Date.parse(b.postedAt || 0) - Date.parse(a.postedAt || 0));
  if (ui.jobSort === 'sites') list = [...list].sort((a, b) => b.sites.length - a.sites.length || Date.parse(b.postedAt || 0) - Date.parse(a.postedAt || 0));
  return list;
}

function jobRow(j) {
  const initial = esc((j.company || j.title || '?').trim()[0]?.toUpperCase() || '?');
  const sites = j.sites.map((s) => `<a class="site ${s.source}" href="${esc(s.url)}" target="_blank" rel="noopener" title="Open on ${esc(JOB_SITES[s.source])}${s.via ? ' (via ' + esc(s.via) + ')' : ''}">${esc(JOB_SITES[s.source])}${s.via ? ' · ' + esc(s.via) : ''}</a>`).join('');
  return `<article class="jrow">
    <div class="jlogo">${j.logo ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(j.logo)}" alt="" onerror="this.replaceWith('${initial}')">` : initial}</div>
    <div style="min-width:0">
      <a class="jtitle" href="${esc(j.url)}" target="_blank" rel="noopener">${esc(j.title)}</a>
      <div class="jco">${esc(j.company || 'Company not listed')}${j.location ? ' · ' + esc(j.location) : ''}</div>
      ${j.description ? `<div class="jdesc">${esc(j.description)}</div>` : ''}
      <div class="jmeta">
        ${j.salary ? `<span class="pill salary">${esc(j.salary)}</span>` : ''}
        ${j.type ? `<span class="pill">${esc(j.type)}</span>` : ''}
        ${sites}
      </div>
    </div>
    <div class="jright">${j.postedAt ? ago(j.postedAt) : ''}${j.query ? `<div style="margin-top:4px">“${esc(j.query)}”</div>` : ''}</div>
  </article>`;
}

function barList(entries, total) {
  if (!entries.length) return '<div class="empty">No data yet.</div>';
  const max = Math.max(...entries.map((e) => e[1]));
  return entries.map(([name, n]) => `<div class="barrow"><span>${esc(name)}</span><span class="muted">${n}</span><div class="bar"><i style="width:${(n / max) * 100}%"></i></div></div>`).join('');
}

function countBy(list, fn) {
  const m = new Map();
  for (const j of list) for (const k of [].concat(fn(j))) if (k) m.set(k, (m.get(k) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

function renderJobs() {
  // Source + query filters
  const seg = $('#jobSourceFilter');
  seg.innerHTML = [['all', 'All sites'], ...Object.entries(JOB_SITES)].map(([k, v]) => `<button data-v="${k}" class="${ui.jobSource === k ? 'on' : ''}">${v}</button>`).join('');
  $('#jobQueryFilter').innerHTML = ['all', ...(state.jobQueries || [])].map((q) => `<button class="chip ${ui.jobQuery === q ? 'on' : ''}" data-q="${esc(q)}">${q === 'all' ? 'All searches' : esc(q)}</button>`).join('');

  const anyJobSource = Object.keys(JOB_SITES).some((k) => state.providers[`jobs_${k}`]?.connected);
  const list = filteredJobs();
  $('#jobCount').textContent = state.jobs.length ? `· ${list.length}${list.length !== state.jobs.length ? ' of ' + state.jobs.length : ''}` : '';
  if (!anyJobSource) {
    $('#jobs').innerHTML = jobSetupCard();
  } else if (!list.length) {
    const running = Object.keys(JOB_SITES).some((k) => state.sources[`jobs_${k}`]?.running);
    const errs = Object.keys(JOB_SITES).map((k) => state.sources[`jobs_${k}`]?.error && `${JOB_SITES[k]}: ${state.sources[`jobs_${k}`].error}`).filter(Boolean);
    $('#jobs').innerHTML = `<div class="empty">${running ? 'Fetching jobs…' : state.jobs.length ? 'No jobs match these filters.' : 'No jobs yet.'}${errs.length ? '<br>' + errs.map(esc).join('<br>') : ''}</div>`;
  } else {
    $('#jobs').innerHTML = list.slice(0, 300).map(jobRow).join('');
  }

  const all = state.jobs;
  $('#jobBySite').innerHTML = barList(countBy(all, (j) => j.sites.map((s) => JOB_SITES[s.source])), all.length);
  $('#jobCompanies').innerHTML = barList(countBy(all, (j) => j.company).slice(0, 10));
  $('#jobLocations').innerHTML = barList(countBy(all, (j) => (j.location || '').split(',')[0].trim()).slice(0, 10));
}

function render() {
  if (!state) return;
  renderJobs();
  renderStatus();
  renderReminder();
  renderVideos();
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
    if (!res.ok) throw new Error(res.status);
    const next = await res.json();
    const prevVideos = state ? Object.values(state.videos).flat().length : null;
    state = next;
    sync.have = target;
    trackNewNews();
    const nowVideos = Object.values(state.videos).flat().length;
    // Not right after Remove / Restore, whose own message says what changed.
    if (prevVideos !== null && nowVideos && prevVideos !== nowVideos && !(Date.now() - removedAt < 5000)) toast(`🎬 Trending videos updated (${nowVideos})`);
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
  es.onerror = () => { live.className = 'live off'; live.querySelector('span').textContent = 'Reconnecting…'; };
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
$('#sortBy').value = ui.sort;
$('#sortBy').addEventListener('change', (e) => { ui.sort = e.target.value; saveUi(); render(); });
$('#ttTagSel').addEventListener('change', (e) => setTtTag(e.target.value));
$('#hashtags').addEventListener('click', (e) => { const b = e.target.closest('[data-tttag]'); if (b) setTtTag(b.dataset.tttag); });

function showTab(tab) {
  ui.tab = tab;
  saveUi();
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  $('#view-social').hidden = tab !== 'social';
  $('#view-jobs').hidden = tab !== 'jobs';
  history.replaceState(null, '', `#tab=${tab}`);
}
$('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); });
const hashTab = location.hash.match(/tab=(\w+)/)?.[1];
showTab((hashTab || ui.tab) === 'jobs' ? 'jobs' : 'social');
$('#jobSourceFilter').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) { ui.jobSource = b.dataset.v; saveUi(); renderJobs(); } });
$('#jobQueryFilter').addEventListener('click', (e) => { const b = e.target.closest('[data-q]'); if (b) { ui.jobQuery = b.dataset.q; saveUi(); renderJobs(); } });
$('#jobSort').value = ui.jobSort;
$('#jobSort').addEventListener('change', (e) => { ui.jobSort = e.target.value; saveUi(); renderJobs(); });
let searchTimer;
$('#jobSearch').addEventListener('input', (e) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { jobSearch = e.target.value; state && renderJobs(); }, 150); });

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

$('#refreshAll').addEventListener('click', () => triggerRefresh('all'));

// ── Removing videos from the dashboard (they stay in the saved JSON and the backup) ──
let removedAt = 0;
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
for (const el of [$('#status'), $('#jobStatus')]) {
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-refresh]');
    if (b) triggerRefresh(b.dataset.refresh);
  });
}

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

connect();
