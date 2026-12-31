// TikTok Creative Center import: the "Send to Social Pulse" bookmark (public/tiktok-bookmarklet.js)
// reads the trend list you are viewing and sends its cards here. Nothing here
// contacts TikTok; we only parse what the bookmark sent.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { toNum } from './util.js';
import { lastLogged } from '../dayLog.js';

// topics: TikTok One's User insight list. Kept apart from hashtags so importing one page doesn't replace the other.
export const IMPORT_TYPES = ['hashtags', 'topics', 'songs', 'creators', 'videos'];
// The bookmark's current version (its `v`). Older bookmarks still import; the import page asks to replace them.
export const BOOKMARK_VERSION = 22;
const MAX_CARDS = 200;
// Pulls stack up to this many items per tag (untagged pulls count as one more tag), so one busy category
// can't push another out. Untagged pulls last until the next day; each tag keeps its newest pull for a week.
const MAX_STACKED = 600;
// A safety limit on a whole list (e.g. many hand-typed tags); past it the oldest pulls go first.
const MAX_TOTAL = 6000;
// Videos removed from the dashboard by hand stay removed this long (or until pulled again).
const HIDE_MS = 30 * 864e5;
const MAX_HIDDEN = 20000;
/** True unless the video was removed from the dashboard and hasn't been pulled again since. */
export const isShown = (v, hidden) => {
  const at = hidden?.[v.id];
  return !at || (!!v.pulledAt && v.pulledAt > at);
};
const KEEP_TAGGED_MS = 7 * 864e5;
// TikTok One's interest categories (its "Select an audience" menu), used as tags so lists don't mix.
export const CATEGORIES = [
  'Apparel & Accessories', 'Apps', 'Baby, Kids & Maternity', 'Beauty & Personal Care', 'Business Services', 'Education',
  'Financial Services', 'Food & Beverage', 'Games', 'Health', 'Home Improvement', 'Household Products', 'Life Services',
  'News & Entertainment', 'Pets', 'Sports & Outdoor', 'Tech & Electronics', 'Travel', 'Vehicle & Transportation',
];
// TikTok One's "Audiences interested in trending topics on TikTok" tab: one list whatever the category, kept as this tag.
export const TRENDING_TAG = 'Trending on TikTok';
const PLACEHOLDER = /^(industry|industries|categor(y|ies)|interests?|age|gender|language|region|country|all|none|please (enter|select).*)$/i;
/** A tag typed or picked by hand: short text, or null for none. */
export const cleanTag = (v) => (typeof v === 'string' && v.replace(/\s+/g, ' ').trim().slice(0, 40)) || null;
/** The Malaysia calendar day of a time, e.g. "2026-12-17". Malaysia is UTC+8 all year (no summer time), so this is
 * plain arithmetic: toLocaleDateString with a time zone builds a new formatter outside the JS heap on every call,
 * and history calls this for every item of every archived day (100+ MB at once on Render's 512 MB). */
const MY_OFFSET_MS = 8 * 3600_000;
export const myDay = (iso) => {
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? 'Invalid Date' : new Date(t + MY_OFFSET_MS).toISOString().slice(0, 10);
};

// ── Sanitising what the browser sent ────────────────────────────────
const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
const httpUrl = (v) => {
  try {
    const u = new URL(String(v));
    return /^https?:$/.test(u.protocol) ? u.href.slice(0, 1000) : null;
  } catch { return null; }
};
const strList = (v, max, fn) => (Array.isArray(v) ? v.slice(0, max).map(fn).filter(Boolean) : []);

// Country codes Creative Center puts in its address (?region=MY).
const REGION_NAMES = {
  MY: 'Malaysia', SG: 'Singapore', ID: 'Indonesia', TH: 'Thailand', PH: 'Philippines', VN: 'Vietnam',
  US: 'United States', GB: 'United Kingdom', AU: 'Australia', JP: 'Japan', KR: 'South Korea', TW: 'Taiwan',
};

/** The region and period in the page address beat what the bookmark guessed from the page text. */
function fromAddress(pageUrl) {
  try {
    const q = new URL(pageUrl).searchParams;
    const code = (q.get('region') || q.get('country_code') || '').toUpperCase();
    const period = q.get('period');
    return {
      region: /^[A-Z]{2}$/.test(code) ? REGION_NAMES[code] || code : null,
      period: /^\d{1,3}$/.test(period || '') ? Number(period) : null,
    };
  } catch { return {}; }
}

export function sanitizePayload(body) {
  const p = body && typeof body === 'object' ? body : {};
  const pageUrl = httpUrl(p.pageUrl);
  const addr = pageUrl ? fromAddress(pageUrl) : {};
  return {
    v: Number.isInteger(p.v) ? p.v : 1,
    pageUrl,
    pageTitle: str(p.pageTitle, 200),
    capturedAt: Number.isNaN(Date.parse(p.capturedAt)) ? new Date().toISOString() : new Date(p.capturedAt).toISOString(),
    region: addr.region || str(p.region, 40) || null,
    period: addr.period ?? (/^\d{1,3}$/.test(String(p.period ?? '')) ? Number(p.period) : null),
    cards: cleanCards(p.cards, MAX_CARDS),
    // A second list the bookmark found beside the main one (e.g. TikTok One's video cards). Bookmark v18+ sends
    // the videos of the top 5 keywords, each card with its keyword (kw).
    extraCards: cleanCards(p.extraCards, 300),
    // Filters picked on the page (a search word, a category), so stacked pulls can be told apart. Bookmark v4+.
    filters: [...new Set(strList(p.filters, 16, (s) => str(s, 60).replace(/\s+/g, ' ').trim()))],
    // The first "Select an audience" menu on TikTok One, e.g. "News & Entertainment". Bookmark v5+.
    audience: str(p.audience, 60).replace(/\s+/g, ' ').trim(),
    // 'trending': the list is TikTok One's "trending topics on TikTok" tab, not the category's. Bookmark v19+.
    ...(p.scope === 'trending' ? { scope: 'trending' } : {}),
    // A creator's own TikTok page (tiktok.com/@name): the handle and the name shown there. Bookmark v20+.
    ...(/^[\w.]{2,30}$/.test(String(p.creator || '')) ? { creator: String(p.creator).toLowerCase(), creatorName: str(p.creatorName, 100).trim() || null } : {}),
    // When the bookmark couldn't find the category box: that part of the page, kept for fixing. Bookmark v13+.
    ...(p.audienceHtml ? { audienceHtml: str(p.audienceHtml, 8000) } : {}),
    // When TikTok One showed videos but none could be read: that part of the page, kept for fixing. Bookmark v15+.
    ...(p.relatedHtml ? { relatedHtml: str(p.relatedHtml, 8000) } : {}),
  };
}

/** The pull's tag: a known TikTok One category among the picked filters, else the audience menu's text, else null. */
export function tagOf(payload) {
  if (payload.scope === 'trending') return TRENDING_TAG;
  // A creator's own TikTok page: their handle is the tag, e.g. "@khairulaming".
  if (payload.creator) return `@${payload.creator}`;
  const regions = Object.values(REGION_NAMES).map((r) => r.toLowerCase());
  for (const c of [payload.audience, ...(payload.filters || [])].filter(Boolean)) {
    const known = CATEGORIES.find((k) => k.toLowerCase() === c.toLowerCase());
    if (known) return known;
  }
  const a = payload.audience || '';
  if (!a || a.length > 40 || PLACEHOLDER.test(a) || /(\.\.\.|…)$/.test(a) || regions.includes(a.toLowerCase())) return null;
  return a;
}

function cleanCards(list, max) {
  return (Array.isArray(list) ? list : []).slice(0, max).map((c) => ({
    rank: Number.isInteger(c?.rank) && c.rank > 0 && c.rank < 1000 ? c.rank : null,
    // Long enough for a whole TikTok caption (up to 2,200 characters).
    lines: strList(c?.lines, 40, (l) => str(l, 2200).trim()),
    // Links on the card, plus tiktok.com links from the page data (the video, the creator).
    links: [...new Set([...strList(c?.links, 8, httpUrl), ...strList(c?.meta?.links, 4, (u) => (/^https:\/\/(www\.)?tiktok\.com\/@/.test(String(u)) ? httpUrl(u) : null))])].slice(0, 12),
    images: strList(c?.images, 4, httpUrl),
    frames: strList(c?.frames, 2, httpUrl),
    // TikTok One: the keyword whose "Related content" the video card came from. Bookmark v18+.
    ...(c?.kw ? { kw: str(c.kw, 100).replace(/\s+/g, ' ').trim() } : {}),
    // Data the page held for the card but didn't print (see dataOf in the bookmark).
    meta: {
      ids: strList(c?.meta?.ids, 3, (x) => (/^\d{15,20}$/.test(String(x)) ? String(x) : '')),
      music: strList(c?.meta?.music, 2, (m) => (m && typeof m.title === 'string' && m.title.trim()
        ? { title: str(m.title, 200).trim(), author: str(m.author, 200).trim(), id: /^\d{5,20}$/.test(String(m.id)) ? String(m.id) : null, original: !!m.original }
        : null)),
      user: str(c?.meta?.user, 60).trim() || null,
      // The whole caption from the page data (the card prints it in several lines).
      caption: str(c?.meta?.caption, 2200).trim() || null,
      // The video file on TikTok's media servers (signed; it usually stops working after about a day).
      video: /^https:\/\/[^/]+\.(tiktokcdn(-us|-eu)?\.com|tiktokv\.com|byteoversea\.com)\//.test(String(c?.meta?.video || '')) ? httpUrl(c.meta.video) && str(c.meta.video, 2000) : null,
      keys: strList(c?.meta?.keys, 200, (k) => str(k, 80)),
    },
  })).filter((c) => c.lines.length);
}

/** True if most cards are videos: a picture plus a view count (e.g. "Views 44.6M · Likes 5.2M"). */
export function looksLikeVideos(cards) {
  if (cards.length < 2) return false;
  const ok = cards.filter((c) => c.images.length && videoStats(c.lines, readCard(c.lines)).views > 0).length;
  return ok / cards.length >= 0.5;
}

/**
 * A video's stats. In TikTok One's list view the labels sit once in a header row, so a card
 * only has bare numbers in the columns' order: "4M | 505.4K | 933 | 11.7K" = views, likes,
 * comments, shares. Used only when the card has no labelled numbers.
 */
function videoStats(lines, read) {
  const m = read.metrics;
  if (m.views || m.likes) return { views: m.views || 0, likes: m.likes || 0, comments: m.comments || 0, shares: m.shares || 0 };
  let run = [];
  let best = [];
  lines.forEach((l, i) => {
    if (i > 0 && NUM_RE.test(l)) run.push(l);
    else run = [];
    if (run.length > best.length) best = [...run];
  });
  if (best.length < 3) return { views: 0, likes: 0, comments: 0, shares: 0 };
  const [views, likes, comments, shares] = best.map((x) => Math.round(toNum(x.replace('+', ''))));
  return { views: views || 0, likes: likes || 0, comments: comments || 0, shares: shares || 0 };
}

// ── Parsing cards ───────────────────────────────────────────────────
const NUM = String.raw`[\d][\d.,]*\s*[KMB]?\+?`;
const LABELS = String.raw`video\s+views?|posts?|views?|videos?|followers?|likes?|plays?|uses?|comments?|shares?`;
const NUM_RE = new RegExp(`^${NUM}$`, 'i');
const LABEL_RE = new RegExp(`^(${LABELS})$`, 'i');
const NUM_LABEL_RE = new RegExp(`^(${NUM})\\s+(${LABELS})$`, 'i');
// "Video views: 66M" — possibly followed by a change figure ("Video views: 66M ↓ 0%").
const LABEL_NUM_RE = new RegExp(`^(${LABELS})\\s*:?\\s*(${NUM})(?=\\s|$)`, 'i');
const NOISE_RE = /^(creator profile|tiktok profile|see analytics|view analytics|analytics|details|view details|see details|more|view more|load more|play|pause|share|copy link|trend|trending|popular|breakout|new|new to top 100|approved for business use|commercial music|business use|search|filter|sort by)$/i;

// "00:36" or "00:36 Details": a song's length, sometimes run together with a button label.
const DURATION_RE = /^\d{1,2}:\d{2}(\s|$)/;

const canonLabel = (l) => ({ 'video view': 'views', 'video views': 'views', post: 'posts', view: 'views', video: 'posts', videos: 'posts', follower: 'followers', like: 'likes', comment: 'comments', share: 'shares', play: 'views', plays: 'views', use: 'posts', uses: 'posts' }[l.toLowerCase().replace(/\s+/g, ' ')] || l.toLowerCase());

/** Split a card's lines into number metrics and plain text lines. */
function readCard(lines) {
  const metrics = {};
  const used = new Set();
  lines.forEach((line, i) => {
    let m;
    if ((m = line.match(NUM_LABEL_RE))) { metrics[canonLabel(m[2])] ??= toNum(m[1].replace('+', '')); used.add(i); }
    else if ((m = line.match(LABEL_NUM_RE))) { metrics[canonLabel(m[1])] ??= toNum(m[2].replace('+', '')); used.add(i); }
  });
  // "Posts" on its own line with the number just before it ("12K / Posts") or just
  // after it ("Posts / 12K"). A card uses one layout throughout, so pick whichever
  // pairs more labels; otherwise "12K Posts 3M Views" would pair Posts with 3M.
  const pairs = (offset) => {
    const out = [];
    const taken = new Set(used);
    lines.forEach((line, i) => {
      const j = i + offset;
      if (taken.has(i) || !LABEL_RE.test(line) || j < 0 || j >= lines.length || taken.has(j) || !NUM_RE.test(lines[j])) return;
      out.push([i, j]);
      taken.add(i).add(j);
    });
    return out;
  };
  // A table row: all labels first, then all numbers ("Views / Likes / Comments / 44.6M / 5.2M / 43.4K").
  for (let i = 0; i < lines.length; i++) {
    let n = 0;
    while (i + n < lines.length && !used.has(i + n) && LABEL_RE.test(lines[i + n])) n++;
    if (n < 2 || ![...Array(n).keys()].every((k) => i + n + k < lines.length && !used.has(i + n + k) && NUM_RE.test(lines[i + n + k]))) continue;
    for (let k = 0; k < n; k++) {
      metrics[canonLabel(lines[i + k])] ??= toNum(lines[i + n + k].replace('+', ''));
      used.add(i + k).add(i + n + k);
    }
    i += 2 * n - 1;
  }
  const before = pairs(-1);
  const after = pairs(1);
  for (const [i, j] of before.length >= after.length ? before : after) {
    metrics[canonLabel(lines[i])] ??= toNum(lines[j].replace('+', ''));
    used.add(i).add(j);
  }
  for (const k of Object.keys(metrics)) metrics[k] = Math.round(metrics[k]);
  const flags = {
    commercial: lines.some((l) => /approved for business use|commercial music/i.test(l)),
    isNew: lines.some((l) => /^new( to top 100)?$/i.test(l)),
  };
  // Text = lines with letters that aren't labels, noise, durations or percentages.
  const textLines = lines.filter((l, i) => !used.has(i) && /\p{L}/u.test(l) && !NOISE_RE.test(l) && !LABEL_RE.test(l) && !DURATION_RE.test(l));
  const firstNumber = lines.find((l, i) => !used.has(i) && /^\d{1,3}$/.test(l));
  return { metrics, textLines, flags, rank: firstNumber ? Number(firstNumber) : null };
}

// Links into the TikTok app itself (not Creative Center's own pages on ads.tiktok.com).
const tiktokLink = (links, re) => links.find((u) => /^(www\.|m\.|vm\.|vt\.)?tiktok\.com$/.test(new URL(u).hostname) && re.test(u));

function parseHashtag(card, read) {
  const tagLine = card.lines.find((l) => /^#\s?\S/u.test(l)) || read.textLines[0] || '';
  const name = tagLine.replace(/^#\s?/, '').split(/\s+/)[0].replace(/[^\p{L}\p{N}_.]/gu, '');
  if (!name) return null;
  return {
    name,
    posts: read.metrics.posts || 0,
    views: read.metrics.views || 0,
    isNew: read.flags.isNew,
    // Topic labels under the tag, e.g. "Food & Beverage", "News & Entertainment".
    category: read.textLines.filter((l) => !/^#/.test(l) && l.length <= 40).join(' · ') || null,
    url: `https://www.tiktok.com/tag/${encodeURIComponent(name)}`,
    analyticsUrl: card.links.find((u) => /creativecenter/i.test(u)) || null,
  };
}

function parseSong(card, read) {
  const title = read.textLines[0];
  if (!title) return null;
  // The artist is the line right under the title. It can be all digits (e.g. "1119"),
  // so take that line unless it's a duration, a metric or a button label.
  const next = card.lines[card.lines.indexOf(title) + 1];
  const author = next && !DURATION_RE.test(next) && !NOISE_RE.test(next) && !LABEL_RE.test(next) && !NUM_LABEL_RE.test(next) && !LABEL_NUM_RE.test(next)
    ? next
    : read.textLines[1] || null;
  const music = tiktokLink(card.links, /\/music\//);
  return {
    id: music?.match(/(\d{8,})/)?.[1] || null,
    title,
    author: author || null,
    // "original sound - creator": voiceovers, sound effects and remixes rather than licensed tracks.
    original: /^original (sound|audio)\b/i.test(title),
    cover: card.images[0] || null,
    commercial: read.flags.commercial,
    isNew: read.flags.isNew,
    url: music || `https://www.tiktok.com/search?q=${encodeURIComponent([title, author].filter(Boolean).join(' '))}`,
    analyticsUrl: card.links.find((u) => /creativecenter/i.test(u)) || null,
  };
}

function parseCreator(card, read) {
  const profile = tiktokLink(card.links, /\/@[^/?#]+/);
  const handle = profile?.match(/\/@([^/?#]+)/)?.[1] || read.textLines.find((l) => /^@\S+$/.test(l))?.slice(1) || null;
  const name = read.textLines.find((l) => !/^@/.test(l)) || handle;
  if (!name) return null;
  return {
    name,
    handle,
    followers: read.metrics.followers || 0,
    likes: read.metrics.likes || 0,
    avatar: card.images[0] || null,
    url: profile || (handle ? `https://www.tiktok.com/@${encodeURIComponent(handle)}` : `https://www.tiktok.com/search/user?q=${encodeURIComponent(name)}`),
  };
}

/** A video's sound from the page data: { id, title, author, original, url }. */
function soundOf(m) {
  if (!m?.title) return null;
  const slug = m.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'sound';
  return {
    id: m.id,
    title: m.title,
    author: m.author || '',
    original: m.original || /^original (sound|audio)\b/i.test(m.title),
    url: m.id ? `https://www.tiktok.com/music/${encodeURIComponent(slug)}-${m.id}` : `https://www.tiktok.com/search?q=${encodeURIComponent(`${m.title} ${m.author || ''}`.trim())}`,
  };
}

/**
 * The whole caption from the page data, if it's really this card's caption: it must contain
 * the start of the longest line printed on the card (that line is one of its paragraphs).
 */
function fullCaption(full, shown) {
  if (!full || !shown || full.length <= shown.length) return null;
  const squash = (s) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const start = squash(shown).replace(/(\.\.\.|…)$/, '').slice(0, 40);
  return start.length >= 8 && squash(full).includes(start) ? full : null;
}

function parseVideo(card, read) {
  const link = tiktokLink(card.links, /\/video\/\d+/) || card.frames.find((u) => /tiktok\.com\/embed/.test(u)) || tiktokLink(card.links, /./);
  const id = link?.match(/(?:video|embed\/v2|embed)\/(\d{8,})/)?.[1] || card.meta?.ids?.[0];
  // TikTok One cards print the username just above their "Creator profile" button.
  const pIdx = card.lines.findIndex((l) => /^(creator|tiktok) profile$/i.test(l));
  const userLine = pIdx > 0 && /^@?[\w.]{2,30}$/.test(card.lines[pIdx - 1]) && !NUM_RE.test(card.lines[pIdx - 1]) ? card.lines[pIdx - 1].replace(/^@/, '') : null;
  // TikTok One's video links use a placeholder "@tiktok"; its userName / userLink hold the real creator.
  const linkHandle = link?.match(/\/@([^/?#]+)/)?.[1];
  const profileHandle = card.links.map((u) => u.match(/^https:\/\/(?:www\.)?tiktok\.com\/@([^/?#]+)\/?$/)?.[1]).find(Boolean);
  const metaHandle = /^@?[\w.]{2,30}$/.test(card.meta?.user || '') ? card.meta.user.replace(/^@/, '') : null;
  const handle = metaHandle || profileHandle || (linkHandle && linkHandle.toLowerCase() !== 'tiktok' ? linkHandle : null)
    || read.textLines.find((l) => /^@\S+$/.test(l))?.slice(1) || userLine || linkHandle;
  // Creative Center's video cards (2026): "[topic] / creator / 456.8K followers / Video views / 40.1M".
  // The creator is the line just above the followers count; other text lines are topics.
  const fIdx = card.lines.findIndex((l) => /^[\d.,]+\s*[KMB]?\s+followers?$/i.test(l));
  const creator = handle || card.meta?.user || (fIdx > 0 && read.textLines.includes(card.lines[fIdx - 1]) ? card.lines[fIdx - 1] : null);
  const rest = read.textLines.filter((l) => l !== creator && !/^@/.test(l));
  const shown = link ? rest.sort((a, b) => b.length - a.length)[0] || '' : rest.join(' · ');
  const caption = fullCaption(card.meta?.caption, shown) || shown;
  if (!link && !creator && !caption) return null;
  // Images: the video cover, a decorative frame, then the creator's avatar.
  const cover = card.images.find((u) => !/-avt-|savltmreo6/.test(u)) || null;
  const avatar = card.images.find((u) => /-avt-/.test(u)) || null;
  const stats = videoStats(card.lines, read);
  const { views } = stats;
  return {
    // One creator can have several videos with the same rounded view count, so include the caption.
    id: id ? `tt_${id}` : `ttcc_${(creator || '').slice(0, 30)}_${views}_${caption.slice(0, 40)}`,
    platform: 'tiktok',
    // No video link on the card (it opens in a pop-up there): use the creator's profile, else a TikTok search.
    url: id ? `https://www.tiktok.com/${handle ? '@' + handle : '@'}/video/${id}`
      : link || (handle ? `https://www.tiktok.com/@${encodeURIComponent(handle)}` : `https://www.tiktok.com/search?q=${encodeURIComponent((creator || caption).slice(0, 80))}`),
    caption: caption || 'Top video on TikTok Creative Center',
    author: { handle, name: creator || handle, followers: read.metrics.followers || null },
    thumbnail: cover || avatar,
    thumbnailFallback: cover && avatar ? avatar : null,
    // Played directly in the dashboard's pop-up while it still works; TikTok's embed player is the fallback.
    videoUrl: card.meta?.video || null,
    postedAt: null,
    stats,
    sound: soundOf(card.meta?.music?.[0]),
    // TikTok One: the keyword it was shown for (the first one, when several keywords showed it).
    ...(card.kw ? { keyword: card.kw } : {}),
    hashtags: [...new Set((caption.match(/#[\p{L}\p{N}_]+/gu) || []).map((h) => h.slice(1).toLowerCase()))],
    fromCreativeCenter: true,
  };
}

const PARSERS = { hashtags: parseHashtag, topics: parseHashtag, songs: parseSong, creators: parseCreator, videos: parseVideo };

// TikTok One's filter menus (region, language, age, gender): the bookmark can read one as "the list" when the
// topic list itself is empty or still loading ("Selected, Malaysia, English, Malay, Indonesian …").
const FILTER_WORD = /^(selected|all|any|none|malaysia|singapore|indonesia|thailand|philippines|vietnam|brunei|english|malay|bahasa( melayu| indonesia)?|indonesian|vietnamese|thai|chinese|mandarin|tagalog|filipino|japanese|korean|arabic|tamil|age|gender|male|female|language|region|country|\d{2}\s*[-–]\s*\d{2}|\d{2}\s*\+)$/i;
/** True when most names are filter choices, not topics (one "malaysia" topic among real ones is fine). */
export function looksLikeFilterMenu(names) {
  const n = names.map((x) => String(x || '').trim()).filter(Boolean);
  return n.length > 0 && n.filter((x) => FILTER_WORD.test(x)).length >= Math.max(2, n.length * 0.5);
}

/** Creative Center sections that are not trend lists (ads, keywords, products). */
export function nonTrendPage(pageUrl) {
  const u = (pageUrl || '').toLowerCase();
  // A creator's own page is never one of these, whatever their name.
  if (/^https:\/\/(www\.)?tiktok\.com\/@/.test(u)) return null;
  if (/top-?ads/.test(u)) return 'Top Ads (a gallery of paid ads)';
  if (/keyword/.test(u)) return 'Keyword Insights';
  if (/top-?products?|product/.test(u)) return 'Top Products';
  return null;
}

/** Which Creative Center list the page was: from its address first, then its contents. Null if unsure. */
export function detectType(payload) {
  const u = (payload.pageUrl || '').toLowerCase();
  // TikTok One's User insight page ranks hashtags/topics by video views.
  if (/user-insight/.test(u)) return 'topics';
  // A creator's own page on tiktok.com: their videos.
  if (/^https:\/\/(www\.)?tiktok\.com\/@/.test(u)) return 'videos';
  if (/hashtag/.test(u)) return 'hashtags';
  if (/music|song|sound/.test(u)) return 'songs';
  if (/creator/.test(u)) return 'creators';
  if (/video|\/popular\/(pc|mobile)\//.test(u)) return 'videos';
  const cards = payload.cards;
  const share = (fn) => (cards.length ? cards.filter(fn).length / cards.length : 0);
  if (share((c) => c.lines.some((l) => /^#\s?\S+$/u.test(l))) > 0.5) return 'hashtags';
  if (share((c) => c.lines.some((l) => /followers?/i.test(l))) > 0.5) return 'creators';
  if (share((c) => c.frames.length || c.links.some((l) => /\/video\/\d/.test(l))) > 0.5) return 'videos';
  if (share((c) => c.links.some((l) => /\/(song|music)\//.test(l)) || c.lines.some((l) => DURATION_RE.test(l) || /business use/i.test(l))) > 0.5) return 'songs';
  return null;
}

export function parseImport(payload, type = detectType(payload) || 'songs') {
  const parse = PARSERS[type];
  const seen = new Set();
  const items = [];
  payload.cards.forEach((card, i) => {
    const read = readCard(card.lines);
    const item = parse(card, read);
    if (!item) return;
    const key = (item.name || item.title || item.id || '').toLowerCase() + '|' + (item.author || '');
    if (seen.has(key)) return;
    seen.add(key);
    item.rank = card.rank || read.rank || i + 1;
    items.push(item);
  });
  // Ranks from the page can repeat if part of the list was missed; keep page order then.
  const ranks = items.map((x) => x.rank);
  if (new Set(ranks).size !== ranks.length) items.forEach((x, i) => (x.rank = i + 1));
  items.sort((a, b) => a.rank - b.rank);
  return { type, items };
}

// ── Stacking pulls ──────────────────────────────────────────────────
// The same hashtag may trend in two tags; each tag keeps its own copy.
const keyOf = (it) => (it.tag || '') + '|' + String(it.id || (it.name || it.title || '').toLowerCase() + '|' + (typeof it.author === 'string' ? it.author : it.author?.handle || ''));
const viewsOf = (it) => it.views || it.stats?.views || 0;
/** The newest pull wins for an item seen twice. Sorted by views when the lists have them, else newest pull first. Capped per tag. */
export function stackItems(fresh, older) {
  const seen = new Set(fresh.map(keyOf));
  const all = [...fresh, ...older.filter((it) => !seen.has(keyOf(it)))];
  if (all.filter((it) => viewsOf(it) > 0).length >= all.length * 0.8) all.sort((a, b) => viewsOf(b) - viewsOf(a));
  const perTag = new Map();
  let kept = all.filter((it) => {
    const n = perTag.get(it.tag || '') || 0;
    perTag.set(it.tag || '', n + 1);
    return n < MAX_STACKED;
  });
  if (kept.length > MAX_TOTAL) {
    const newest = new Set([...kept].sort((a, b) => String(b.pulledAt || '').localeCompare(String(a.pulledAt || ''))).slice(0, MAX_TOTAL));
    kept = kept.filter((it) => newest.has(it));
  }
  return kept.map((it, i) => ({ ...it, rank: i + 1 }));
}
/** The pulls that still have items in the list, each with its current item count. */
function livePulls(pulls, items) {
  const counts = new Map();
  for (const it of items) counts.set(it.pulledAt, (counts.get(it.pulledAt) || 0) + 1);
  return pulls.filter((p) => counts.has(p.at)).map((p) => ({ ...p, count: counts.get(p.at) })).slice(-50);
}

// ── Storage ─────────────────────────────────────────────────────────
const BACKUP_QUIET_MS = Number(process.env.BACKUP_QUIET_MS) || 15_000;
const BACKUP_MOST_MS = 120_000;
const BACKUP_RETRY_MS = 5 * 60_000;
// { hashtags: { items, importedAt, region, period, pageUrl }, songs: …, creators: …, videos: …, lastRaw }
// `backup` (optional, from gistBackup.js) keeps a copy off this machine, for hosts that wipe their disk.
export function createImportStore(file, backup = null) {
  let state = {};
  let backupError = null;
  let lastBackupAt = null;
  let archiveError = null;
  let queue = Promise.resolve();
  let backupQueue = Promise.resolve();
  // The archive leaves out the last raw capture (it's only for fixing parsing problems), the paid sources' results
  // and their week of posts (both only ever needed as they are now).
  const forArchive = ({ lastRaw, readByTag, paid, apifySettings, postLog, ...rest }) => rest;
  /** Copies days that are in the backup's history but not yet in the monthly archive (e.g. from before the archive existed). */
  async function backfill() {
    const [history, archived] = await Promise.all([backup.history(), backup.archived()]);
    const have = new Set(archived.map((a) => a.day));
    let added = 0;
    // History is newest first, so the first version seen for a day is that day's last save.
    for (const h of history) {
      const day = myDay(h.savedAt);
      if (have.has(day)) continue;
      have.add(day);
      await backup.archiveDay(day, forArchive(await backup.revision(h.version)), h.savedAt);
      added++;
    }
    if (added) console.log(`[tiktok import] added ${added} earlier day(s) to the monthly archive`);
  }
  const migrate = (st) => {
    let changed = false;
    if (st?.hashtags && !st.topics && /user-insight/i.test(st.hashtags.pageUrl || '')) {
      st.topics = st.hashtags;
      delete st.hashtags;
      changed = true;
    }
    // A category whose saved "topics" are a filter menu's choices (read before that check existed): taken out.
    for (const type of ['topics', 'hashtags']) {
      const l = st?.[type];
      if (!l?.items?.length) continue;
      const byTag = new Map();
      for (const it of l.items) byTag.set(it.tag || '', [...(byTag.get(it.tag || '') || []), it.name || it.title]);
      const bad = new Set([...byTag].filter(([, names]) => looksLikeFilterMenu(names)).map(([tag]) => tag));
      if (!bad.size) continue;
      l.items = l.items.filter((it) => !bad.has(it.tag || '')).map((it, i) => ({ ...it, rank: i + 1 }));
      if (l.pulls) l.pulls = livePulls(l.pulls, l.items);
      console.log(`[tiktok import] took out ${type} that were a filter menu's choices: ${[...bad].join(', ') || '(no tag)'}`);
      changed = true;
    }
    return changed;
  };
  // The latest change: an import, a paid source's result, the Apify settings or the day's videos (all are in the backup).
  const newest = (st) => Math.max(0, ...IMPORT_TYPES.map((t) => Date.parse(st?.[t]?.importedAt) || 0),
    ...Object.values(st?.paid || {}).map((p) => Date.parse(p?.updatedAt) || 0), Date.parse(st?.apifySettings?.savedAt) || 0, lastLogged(st));
  /** Changes one pull's tag (null for none), without saving. A tagged pull replaces that tag's older pull. */
  function retagPull(type, at, tag) {
    const st = state[type];
    const pull = st?.pulls?.find((p) => p.at === at);
    if (!pull) return false;
    pull.tag = tag;
    const mine = st.items.filter((it) => it.pulledAt === at).map((it) => ({ ...it, tag }));
    const others = st.items.filter((it) => it.pulledAt !== at && !(tag && it.tag === tag && it.pulledAt < at));
    st.items = stackItems(mine, others);
    st.pulls = livePulls(st.pulls, st.items);
    return true;
  }
  // Saving has two parts. The file on this machine is written at once, and the change waits only for that.
  // The copy to GitHub (about 2 MB, plus today's archive file) takes seconds, so it runs in the background.
  // The upload waits until saves stop for BACKUP_QUIET_MS (BACKUP_MOST_MS at most), so a pull of 17 categories,
  // one save each, is one upload and not 17: GitHub allows 100 gist updates an hour per account (each upload is
  // two: the backup and today's archive file), and that hour is shared by every dashboard on the account.
  // Each part runs one write at a time, so an older save can never land after a newer one.
  let backupBusy = 0;
  let backupPending = false;
  let backupTimer = null;
  let waitingSince = 0;
  const persist = () => {
    const local = (queue = queue.then(async () => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(state)).catch((e) => console.error('[tiktok import] save failed:', e.message));
    }));
    if (backup) {
      backupPending = true;
      waitingSince ||= Date.now();
      clearTimeout(backupTimer);
      backupTimer = setTimeout(startBackup, Math.max(0, Math.min(BACKUP_QUIET_MS, waitingSince + BACKUP_MOST_MS - Date.now())));
    }
    return local;
  };
  /** Starts the waiting upload now (if any); resolves when every upload so far is done. */
  function startBackup() {
    clearTimeout(backupTimer);
    backupTimer = null;
    if (!backupPending) return backupQueue;
    backupPending = false;
    waitingSince = 0;
    backupBusy++;
    return (backupQueue = backupQueue.then(copyToBackup).catch(() => {}).finally(() => backupBusy--));
  }
  async function copyToBackup() {
    try {
      await backup.save(state);
      backupError = null;
      lastBackupAt = new Date().toISOString();
    } catch (e) {
      backupError = e.message;
      // Tried again by itself: when GitHub's limit lifts, else in a few minutes (unless a newer save comes first).
      const wait = e.retryAt ? Math.max(e.retryAt - Date.now() + 5_000, 5_000) : BACKUP_RETRY_MS;
      console.error(`[tiktok import] backup failed: ${e.message}. Trying again in ${Math.ceil(wait / 60_000)} min.`);
      if (!backupPending) {
        backupPending = true;
        backupTimer = setTimeout(startBackup, wait);
      }
      // The archive would be refused too; it goes with the retry.
      return;
    }
    // Today's file in this month's archive: the day's last save is what the archive keeps.
    try {
      await backup.archiveDay(myDay(new Date().toISOString()), forArchive(state));
      archiveError = null;
    } catch (e) {
      archiveError = e.message;
      console.error('[tiktok import] archive failed:', e.message);
    }
  }
  return {
    /** Waits until every save so far is written here and copied to the backup (e.g. before the server stops). */
    flush: async () => { await queue; await startBackup(); },
    async load() {
      try {
        state = JSON.parse(await readFile(file, 'utf8')) || {};
        console.log('Loaded TikTok imports from', path.basename(file));
      } catch {}
      if (!backup) {
        if (migrate(state)) await persist();
        return;
      }
      try {
        const saved = await backup.load();
        if (saved && newest(saved) > newest(state)) {
          state = saved;
          await writeFile(file, JSON.stringify(state)).catch(() => {});
          console.log('Loaded TikTok imports from the backup gist');
        } else if (newest(state) > newest(saved)) {
          // The last copy to GitHub didn't get through before a restart (e.g. GitHub was limiting saves): send it now.
          console.log('[tiktok import] the backup is older than this machine\'s copy; copying it there');
          persist();
        }
      } catch (e) {
        backupError = e.message;
        console.error('[tiktok import] could not read the backup:', e.message);
      }
      if (migrate(state)) {
        console.log('[tiktok import] moved the TikTok One list from hashtags to topics');
        await persist();
      }
      // In the background, so startup doesn't wait on GitHub.
      backupQueue = backupQueue.then(backfill).catch((e) => {
        archiveError = e.message;
        console.error('[tiktok import] could not fill the archive:', e.message);
      });
    },
    get: () => state,
    /** 'ok', 'saving' (a copy is on its way to GitHub), 'off' (no backup set up) or 'failed'. */
    backupStatus: () => (!backup ? 'off' : backupBusy ? 'saving' : backupError ? 'failed' : backupPending ? 'saving' : 'ok'),
    /** When this server last copied to the backup (null before its first copy since it started). */
    lastBackup: () => lastBackupAt,
    /** null, or why the last write to the monthly archive failed. */
    archiveError: () => archiveError,
    /**
     * Saves a pull. Pulls stack, so lists don't replace each other:
     * - a tagged pull (e.g. "Games") replaces that tag's older pull; other tags stay for a week;
     * - untagged pulls stack until the day (Malaysia time) ends.
     * Earlier days stay in the backup's history. Returns this pull's items and time, and the stacked totals.
     */
    async save(payload, type, tag = null) {
      const { items } = parseImport(payload, type);
      let at = null;
      if (items.length) {
        at = new Date().toISOString();
        const prev = state[type] || {};
        const age = (it) => Date.parse(at) - Date.parse(it.pulledAt);
        const keep = (it) => ((it.tag || null) === tag
          ? !tag && myDay(it.pulledAt) === myDay(at)
          : it.tag ? age(it) <= KEEP_TAGGED_MS : myDay(it.pulledAt) === myDay(at));
        const older = (prev.items || [])
          .map((it) => ({ ...it, listRank: it.listRank ?? it.rank, pulledAt: it.pulledAt || prev.importedAt, tag: it.tag || null }))
          .filter(keep);
        const fresh = items.map((it) => ({ ...it, listRank: it.rank, pulledAt: at, tag }));
        const stacked = stackItems(fresh, older);
        const pulls = [...(prev.pulls || (prev.items?.length ? [{ at: prev.importedAt, count: prev.items.length, filters: [] }] : [])),
          { at, count: items.length, filters: payload.filters || [], tag }];
        state[type] = { items: stacked, pulls: livePulls(pulls, stacked), importedAt: at, capturedAt: payload.capturedAt, region: payload.region, period: payload.period, pageUrl: payload.pageUrl };
      }
      // Keep the last raw capture so parsing problems can be diagnosed and fixed.
      state.lastRaw = { type, ...payload };
      // And a short note per category of what was read beside the list (the videos), to see why one has none.
      if (type !== 'videos') {
        state.readByTag = {
          ...(state.readByTag || {}),
          [tag || '(none)']: {
            at,
            cards: payload.cards.length,
            extraCards: payload.extraCards.length,
            extraSample: payload.extraCards.slice(0, 2).map((c) => ({ lines: c.lines.slice(0, 12).map((l) => l.slice(0, 80)), images: c.images.length })),
            ...(payload.relatedHtml ? { relatedHtml: payload.relatedHtml } : {}),
          },
        };
      }
      await persist();
      return { type, items, at, tag, total: state[type]?.items.length || 0, pulls: items.length ? state[type].pulls.length : 0 };
    },
    /** Changes one pull's tag (fixed by hand on the import page). Its tag's older pull is replaced, as on import. */
    async retag(type, at, tag) {
      if (!retagPull(type, at, tag)) return false;
      await persist();
      return true;
    },
    /** Takes a tag off every pull that has it, in every list. The pulls stay, untagged. Returns how many pulls changed. */
    async untag(tag) {
      let n = 0;
      for (const type of IMPORT_TYPES) {
        for (const p of [...(state[type]?.pulls || [])]) if (p.tag === tag && retagPull(type, p.at, null)) n++;
      }
      if (n) await persist();
      return n;
    },
    async clear(type) {
      delete state[type];
      await persist();
    },
    /**
     * Videos taken off the dashboard by hand: { [video id]: when }. They stay in the lists (and the backup);
     * a later pull of the same video shows it again. Kept HIDE_DAYS, so the list can't grow without end.
     */
    hidden: () => state.hidden || {},
    async hide(ids) {
      const at = new Date().toISOString();
      const fresh = Object.entries(state.hidden || {}).filter(([id, t]) => Date.now() - Date.parse(t) < HIDE_MS && !ids.includes(id));
      state.hidden = Object.fromEntries([...fresh, ...ids.map((id) => [id, at])].slice(-MAX_HIDDEN));
      await persist();
      return at;
    },
    /** Shows every removed video again. */
    async unhide() {
      const n = Object.keys(state.hidden || {}).length;
      delete state.hidden;
      await persist();
      return n;
    },
    /** The watchlist: hashtags, topics and sounds pinned on the dashboard, [{ kind, key, label, hist, at }]. Saved with the imports, so the backup keeps it. */
    watch: () => state.watch || [],
    async setWatch(list) {
      if (list.length) state.watch = list;
      else delete state.watch;
      await persist();
    },
    /**
     * The last results of the paid sources (Instagram and Facebook via Apify, …): { [source]: { payload, updatedAt } }.
     * Kept with the imports, so the backup has them: a host that wipes its disk on restart (Render) then doesn't
     * pay to pull them again, and a fixed pull day (SOCIAL_DAYS) knows it has already run.
     */
    paid: () => state.paid || {},
    /** `log`, if given, updates the week of posts (postLog.js) in the same save. */
    async setPaid(name, entry, log) {
      state.paid = { ...state.paid, [name]: entry };
      if (log) state.postLog = log(state.postLog);
      await persist();
    },
    /** The week of Instagram and Facebook posts (see postLog.js). */
    postLog: () => state.postLog || {},
    /** Fills the week of posts from saved results (no save: the next pull saves it). */
    seedPostLog(log) { state.postLog = log(state.postLog); },
    /** Each day's Instagram, Facebook and YouTube videos (see dayLog.js). */
    platformDays: () => state.platformDays || {},
    /** save: false keeps the change here until the next save (each save is a ~2 MB upload to GitHub). */
    async setPlatformDays(days, save) {
      state.platformDays = days;
      if (save) await persist();
    },
    /** Followed YouTube channels and TikTok creators (＋ Follow on a card): { youtube: [{ id, name }], tiktok: [{ handle, name, at }] }.
     *  Instagram's and Facebook's are the ⚙ Apify account and page lists. Backed up with the imports. */
    follows: () => ({ youtube: state.follows?.youtube || [], tiktok: state.follows?.tiktok || [] }),
    async setFollows(f) {
      state.follows = { youtube: f.youtube || [], tiktok: f.tiktok || [] };
      await persist();
    },
    /** The ⚙ Apify settings changed in the dashboard: { values, savedAt } (see apifySettings.js). Backed up with the imports. */
    apifySettings: () => state.apifySettings || null,
    async setApifySettings(entry) {
      state.apifySettings = entry;
      await persist();
    },
    /** View-only share links, [{ id, name, at }]. Only ids: a working link also needs the server's secret. */
    shares: () => state.shares || [],
    async setShares(list) {
      if (list.length) state.shares = list;
      else delete state.shares;
      await persist();
    },
  };
}
