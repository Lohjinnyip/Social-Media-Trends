import { config } from '../config.js';
import { toNum, toIso, scoreVideo, hashtagsFrom } from './util.js';

// YouTube Data API v3 — official, free (10,000 quota units/day; each call here costs 1).
const API = 'https://www.googleapis.com/youtube/v3/videos';
const MUSIC_CATEGORY = '10';
// YouTube's video categories (the ids are the same in every country), for the dashboard's 🏷 menu.
const CATEGORIES = {
  1: 'Film & Animation', 2: 'Autos & Vehicles', 10: 'Music', 15: 'Pets & Animals', 17: 'Sports', 19: 'Travel & Events',
  20: 'Gaming', 22: 'People & Blogs', 23: 'Comedy', 24: 'Entertainment', 25: 'News & Politics', 26: 'Howto & Style',
  27: 'Education', 28: 'Science & Technology', 29: 'Nonprofits & Activism',
};

// ── Followed channels: each one's newest uploads (free: about 2 quota units per channel) ──
// The list comes from the dashboard (＋ Follow on a YouTube card); index.js hands it over with setYouTubeFollows.
const FOLLOWED_PER_CHANNEL = 8;
const FOLLOWED_EVERY_MS = 2 * 3600_000;
let follows = [];
let followedCache = { key: '', at: 0, videos: [] };
/** [{ id: 'UC…', name }] */
export function setYouTubeFollows(list) {
  follows = (list || []).filter((c) => /^UC[\w-]{22}$/.test(c?.id || ''));
}
async function api(path, params) {
  const qs = new URLSearchParams({ key: config.youtube.apiKey, ...params });
  const res = await fetch(`https://www.googleapis.com/youtube/v3/${path}?${qs}`, { signal: AbortSignal.timeout(20_000) });
  const body = await res.json();
  if (!res.ok || body.error) throw new Error(`YouTube API: ${body.error?.message || res.status}`);
  return body;
}
/** The followed channels' newest uploads, read again at most every 2 hours (or when the list changes). */
async function followedUploads() {
  const key = follows.map((c) => c.id).join(',');
  if (!key) return [];
  if (followedCache.key === key && Date.now() - followedCache.at < FOLLOWED_EVERY_MS) return followedCache.videos;
  const ids = [];
  for (const c of follows) {
    // A channel's uploads playlist is its id with UU in place of UC.
    try {
      const body = await api('playlistItems', { part: 'contentDetails', playlistId: `UU${c.id.slice(2)}`, maxResults: String(FOLLOWED_PER_CHANNEL) });
      ids.push(...(body.items || []).map((it) => it.contentDetails?.videoId).filter(Boolean));
    } catch (e) {
      console.error(`[youtube] followed channel ${c.name || c.id}: ${e.message}`);
    }
  }
  const items = [];
  for (let i = 0; i < ids.length; i += 50) {
    const body = await api('videos', { part: 'snippet,statistics,contentDetails', id: ids.slice(i, i + 50).join(',') });
    items.push(...(body.items || []));
  }
  const videos = items.map((it, i) => ({ ...normalize(it, i), chartRank: null, followed: true }));
  followedCache = { key, at: Date.now(), videos };
  return videos;
}

export const youtubeStatus = () =>
  config.youtube.apiKey
    ? { connected: true, via: 'YouTube Data API · official Malaysia trending chart (free)' }
    : { connected: false, hint: 'Set YOUTUBE_API_KEY in .env (free, see README).' };

/** "PT1M5S" → 65 */
function isoDuration(s = '') {
  const m = s.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return 0;
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}

async function chartPage(params) {
  const qs = new URLSearchParams({
    part: 'snippet,statistics,contentDetails',
    chart: 'mostPopular',
    regionCode: 'MY',
    maxResults: '50',
    key: config.youtube.apiKey,
    ...params,
  });
  const res = await fetch(`${API}?${qs}`, { signal: AbortSignal.timeout(20_000) });
  const body = await res.json();
  if (!res.ok || body.error) throw new Error(`YouTube API: ${body.error?.message || res.status}`);
  return body;
}

/** A trending chart, up to `max` videos (YouTube serves at most 200), 50 per call. A later page that fails is skipped. */
async function fullChart(max, params = {}) {
  const out = [];
  let pageToken;
  do {
    try {
      const body = await chartPage(pageToken ? { ...params, pageToken } : params);
      out.push(...(body.items || []));
      pageToken = body.nextPageToken;
    } catch (e) {
      if (!out.length) throw e;
      break;
    }
  } while (pageToken && out.length < max);
  return out.slice(0, max);
}
// Trending videos shows the chart's top 100; the rest (up to 200) only count towards the hashtags.
const SHOWN = 100;
const CHART_MAX = 200;

function normalize(it, rank) {
  const sn = it.snippet || {};
  const st = it.statistics || {};
  const durationSec = isoDuration(it.contentDetails?.duration);
  // Shorts can be up to 3 min, but so are many music videos, so above 60s require a #shorts tag.
  const shortsTag = /#shorts?\b/i.test(`${sn.title} ${sn.description} ${(sn.tags || []).join(' ')}`);
  const isShort = durationSec > 0 && (durationSec <= 60 || (durationSec <= 180 && shortsTag));
  const th = sn.thumbnails || {};
  return scoreVideo({
    id: `yt_${it.id}`,
    platform: 'youtube',
    url: isShort ? `https://www.youtube.com/shorts/${it.id}` : `https://www.youtube.com/watch?v=${it.id}`,
    caption: sn.title || '',
    author: { handle: sn.channelTitle, name: sn.channelTitle, url: sn.channelId ? `https://www.youtube.com/channel/${sn.channelId}` : null },
    // maxres has no letterbox bars but doesn't exist for every video; medium (16:9) is the fallback.
    thumbnail: (th.maxres || th.medium || th.high || th.default)?.url,
    thumbnailFallback: (th.medium || th.high || th.default)?.url,
    durationSec,
    isShort,
    chartRank: rank + 1,
    category: CATEGORIES[sn.categoryId] || null,
    postedAt: toIso(sn.publishedAt),
    stats: {
      views: toNum(st.viewCount),
      likes: toNum(st.likeCount),
      comments: toNum(st.commentCount),
      shares: 0,
    },
    sound: null,
    hashtags: [...new Set([...(sn.tags || []).slice(0, 8), ...hashtagsFrom(`${sn.title} ${sn.description}`)].map((t) => String(t).toLowerCase().replace(/\s+/g, '')))],
  });
}

export async function fetchYouTube() {
  // Up to 4 calls for the chart and 4 for music: 8 of the 10,000 free quota units a day per refresh.
  const [all, music] = await Promise.all([
    fullChart(CHART_MAX),
    fullChart(CHART_MAX, { videoCategoryId: MUSIC_CATEGORY }).catch(() => []),
  ]);
  const videos = all.map(normalize);
  // Followed channels: a failure there never stops the chart.
  const followed = await followedUploads().catch((e) => { console.error('[youtube] followed channels:', e.message); return followedCache.videos; });
  // YouTube's Malaysia music chart is short (about 30), so the main chart's music videos that aren't in it follow, in chart order.
  const inMusic = new Set(music.map((it) => it.id));
  const songs = [...music, ...all.filter((it) => it.snippet?.categoryId === MUSIC_CATEGORY && !inMusic.has(it.id))];
  return {
    videos: videos.slice(0, SHOWN),
    // The followed channels' newest uploads (＋ Follow on a YouTube card), shown with the chart.
    followed,
    // Chart places 51–200: kept small (no thumbnails or captions), for counting hashtags only.
    tagVideos: videos.slice(SHOWN).map((v) => ({ id: v.id, platform: 'youtube', hashtags: v.hashtags, stats: { views: v.stats.views } })),
    // Trending music videos in Malaysia — fed into the Sounds & music panel.
    music: songs.map((it, i) => ({
      id: it.id,
      title: it.snippet?.title || '',
      author: it.snippet?.channelTitle,
      original: false,
      cover: (it.snippet?.thumbnails?.medium || it.snippet?.thumbnails?.high || it.snippet?.thumbnails?.default)?.url,
      url: `https://www.youtube.com/watch?v=${it.id}`,
      rank: i + 1,
      views: toNum(it.statistics?.viewCount),
    })),
  };
}
