import { config, apifyFor, perItem } from '../config.js';
import { runActor } from './apify.js';
import { pick, toNum, toIso, scoreVideo, dedupe, hashtagsFrom, tagKey, accountKey, createTally } from './util.js';

const ACTOR = 'apify/instagram-hashtag-scraper';
// Newest Reels of chosen accounts (IG_PAGES).
const PAGE_ACTOR = 'apify/instagram-reel-scraper';
// Looks up single posts by link; used to fill in video files the hashtag search left out.
const POST_ACTOR = 'apify/instagram-scraper';
const GRAPH = 'https://graph.facebook.com/v21.0';

const useGraph = () => !apifyFor('instagram') && config.instagram.graphToken && config.instagram.graphUserId;

export const instagramStatus = () => {
  if (apifyFor('instagram')) {
    const { hashtags, pages } = config.instagram;
    const what = [hashtags.length && `${hashtags.length} hashtag${hashtags.length > 1 ? 's' : ''}`, pages.length && `${pages.length} page${pages.length > 1 ? 's' : ''}`].filter(Boolean).join(' + ');
    return { connected: true, via: `Apify · Reels from ${what || 'nothing (set IG_HASHTAGS or IG_PAGES)'}` };
  }
  if (useGraph()) return { connected: true, via: 'Meta Graph API · hashtag top media (no music data)' };
  return {
    connected: false,
    hint: 'Set APIFY_TOKEN, or IG_GRAPH_TOKEN + IG_BUSINESS_USER_ID for the Meta Graph API.',
  };
};

// The hashtag or account a result came from: Apify gives the page it read (…/explore/tags/<tag> or the profile).
function igVia(it, run) {
  const u = String(it.inputUrl || '');
  const tag = u.match(/\/explore\/tags\/([^/?#]+)/i)?.[1];
  if (tag) return tagKey(decodeURIComponent(tag));
  if (u) return accountKey(u);
  if (run.what === 'pages') return it.ownerUsername ? accountKey(it.ownerUsername) : null;
  return run.asked.length === 1 ? run.asked[0] : null;
}

const igPicture = (code) => (code ? `https://www.instagram.com/p/${code}/media/?size=l` : null);

export function normalizeApify(it) {
  const music = it.musicInfo || it.clipsMusicAttributionInfo || {};
  const original = !!pick(music, 'uses_original_audio', 'usesOriginalAudio');
  return scoreVideo({
    id: `ig_${pick(it, 'id', 'shortCode')}`,
    platform: 'instagram',
    url: pick(it, 'url') || (it.shortCode ? `https://www.instagram.com/reel/${it.shortCode}/` : null),
    caption: it.caption || '',
    author: {
      handle: pick(it, 'ownerUsername'),
      name: pick(it, 'ownerFullName', 'ownerUsername'),
      url: /^[\w.]{1,30}$/.test(it.ownerUsername || '') ? `https://www.instagram.com/${it.ownerUsername}/` : null,
    },
    // Apify leaves displayUrl/videoUrl out for some posts. instagram.com/p/<code>/media/ redirects to the
    // post's picture and doesn't expire, so it fills the gap (and replaces an expired displayUrl).
    thumbnail: pick(it, 'displayUrl', 'thumbnailUrl', 'images.0') || igPicture(it.shortCode),
    thumbnailFallback: pick(it, 'displayUrl', 'thumbnailUrl', 'images.0') ? igPicture(it.shortCode) : null,
    videoUrl: pick(it, 'videoUrl') || null,
    durationSec: toNum(it.videoDuration),
    postedAt: toIso(it.timestamp),
    stats: {
      views: toNum(pick(it, 'videoPlayCount', 'videoViewCount', 'igPlayCount')),
      likes: Math.max(toNum(it.likesCount), 0),
      comments: toNum(it.commentsCount),
      shares: toNum(pick(it, 'sharesCount', 'reshareCount')),
    },
    sound: music && Object.keys(music).length
      ? {
          id: pick(music, 'audio_id', 'audioId'),
          title: original ? 'Original audio' : pick(music, 'song_name', 'songName') || 'Unknown audio',
          author: pick(music, 'artist_name', 'artistName', 'ownerUsername'),
          original,
          url: pick(music, 'audio_id', 'audioId') ? `https://www.instagram.com/reels/audio/${pick(music, 'audio_id', 'audioId')}/` : null,
        }
      : null,
    hashtags: (it.hashtags?.length ? it.hashtags : hashtagsFrom(it.caption)).map((h) => String(h).toLowerCase()),
  });
}

async function graph(path) {
  const sep = path.includes('?') ? '&' : '?';
  const res = await fetch(`${GRAPH}${path}${sep}access_token=${encodeURIComponent(config.instagram.graphToken)}`, {
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json();
  if (!res.ok || body.error) throw new Error(`Graph API: ${body.error?.message || res.status}`);
  return body;
}

async function fetchViaGraph() {
  const uid = config.instagram.graphUserId;
  const out = [];
  // Instagram allows 30 unique hashtag lookups per 7 days per account — keep the list short.
  for (const tag of config.instagram.hashtags.slice(0, 5)) {
    const { data: [hit] = [] } = await graph(`/ig_hashtag_search?user_id=${uid}&q=${encodeURIComponent(tag)}`);
    if (!hit) continue;
    const { data = [] } = await graph(
      `/${hit.id}/top_media?user_id=${uid}&fields=id,caption,media_type,media_url,thumbnail_url,permalink,like_count,comments_count,timestamp&limit=25`,
    );
    for (const m of data.filter((m) => m.media_type === 'VIDEO')) {
      out.push(scoreVideo({
        id: `ig_${m.id}`,
        platform: 'instagram',
        url: m.permalink,
        caption: m.caption || '',
        author: { handle: null, name: `#${tag}` },
        thumbnail: m.thumbnail_url || m.media_url,
        postedAt: toIso(m.timestamp),
        stats: { views: 0, likes: toNum(m.like_count), comments: toNum(m.comments_count), shares: 0 },
        sound: null,
        hashtags: hashtagsFrom(m.caption),
      }));
    }
  }
  return out;
}

/**
 * Instagram's hashtag search leaves the video file (and sometimes the picture) out of some Reels, which then
 * can't play in the dashboard. Look those posts up one by one and copy the file in. A failure here only
 * means those Reels use Instagram's own player, so it is reported, not thrown.
 */
async function fillVideoFiles(videos, partialErrors) {
  const code = (v) => String(v.url || '').match(/instagram\.com\/(?:p|reel|tv)\/([\w-]+)/)?.[1];
  const missing = dedupe(videos).filter((v) => !v.videoUrl && code(v));
  if (!missing.length) return;
  try {
    const items = await runActor(
      POST_ACTOR,
      { directUrls: missing.map((v) => `https://www.instagram.com/p/${code(v)}/`), resultsType: 'posts', resultsLimit: 1, addParentData: false },
      { paidItems: missing.length },
    );
    const found = new Map(items.filter((i) => !i.error && i.shortCode).map((i) => [i.shortCode, i]));
    for (const v of videos) {
      const it = !v.videoUrl && found.get(code(v));
      if (!it) continue;
      v.videoUrl = pick(it, 'videoUrl') || null;
      if (it.displayUrl) {
        v.thumbnailFallback = v.thumbnail;
        v.thumbnail = it.displayUrl;
      }
    }
  } catch (e) {
    partialErrors.push(`video files: ${e.message}`);
  }
}

export async function fetchInstagramVideos() {
  let videos;
  let sources;
  const partialErrors = [];
  if (apifyFor('instagram')) {
    const { hashtags, hashtagPosts, pages, pagePosts } = config.instagram;
    const since = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
    const runs = [
      hashtags.length && { what: 'hashtags', asked: hashtags.map(tagKey), run: () => runActor(ACTOR, { hashtags, resultsType: 'reels', resultsLimit: perItem(hashtagPosts, hashtags.length) }, { paidItems: hashtagPosts }) },
      pages.length && { what: 'pages', asked: pages.map(accountKey), run: () => runActor(PAGE_ACTOR, { username: pages, resultsLimit: perItem(pagePosts, pages.length), onlyPostsNewerThan: since, skipPinnedPosts: true }, { paidItems: pagePosts }) },
    ].filter(Boolean);
    if (!runs.length) throw new Error('Set IG_HASHTAGS or IG_PAGES');
    const done = await Promise.allSettled(runs.map((r) => r.run()));
    const { tally, post, error } = createTally(runs.flatMap((r) => r.asked));
    sources = tally;
    videos = [];
    done.forEach((d, i) => {
      const run = runs[i];
      if (d.status !== 'fulfilled') {
        partialErrors.push(`${run.what}: ${d.reason.message}`);
        for (const k of run.asked) error(k, d.reason.message);
        return;
      }
      for (const it of d.value) {
        const via = igVia(it, run);
        // An account that has no new Reels, is private or doesn't exist comes back as an error item.
        if (it.error) { error(via, it.errorDescription || it.error); continue; }
        if (!(it.type === 'Video' || it.videoUrl || it.productType === 'clips' || it.videoPlayCount)) continue;
        post(via);
        videos.push({ ...normalizeApify(it), via });
      }
    });
    if (partialErrors.length === runs.length) throw new Error(partialErrors.join(' | '));
    if (config.instagram.fillVideos) await fillVideoFiles(videos, partialErrors);
  } else if (useGraph()) {
    videos = await fetchViaGraph();
  } else {
    throw new Error('Instagram is not configured');
  }
  return { videos: dedupe(videos).sort((a, b) => b.score - a.score), partialErrors, ...(sources && { sources }) };
}
