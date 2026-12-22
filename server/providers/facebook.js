import { config, apifyFor, perItem } from '../config.js';
import { runActor } from './apify.js';
import { pick, toNum, toIso, scoreVideo, dedupe, hashtagsFrom, tagKey, accountKey, createTally } from './util.js';

const ACTOR = 'apify/facebook-posts-scraper';
// Public posts with chosen hashtags (FB_HASHTAGS).
const HASHTAG_ACTOR = 'apify/facebook-hashtag-scraper';
const GRAPH = 'https://graph.facebook.com/v21.0';

const useGraph = () => !apifyFor('facebook') && config.facebook.graphToken && config.facebook.graphPages.length;

export const facebookStatus = () => {
  if (apifyFor('facebook')) {
    const { hashtags, pages } = config.facebook;
    const what = [pages.length && `${pages.length} page${pages.length > 1 ? 's' : ''}`, hashtags.length && `${hashtags.length} hashtag${hashtags.length > 1 ? 's' : ''}`].filter(Boolean).join(' + ');
    return { connected: true, via: `Apify · posts from ${what || 'nothing (set FB_PAGES or FB_HASHTAGS)'}` };
  }
  if (useGraph()) return { connected: true, via: 'Meta Graph API · page posts' };
  return {
    connected: false,
    hint: 'Set APIFY_TOKEN (and edit FB_PAGES), or FB_GRAPH_TOKEN + FB_GRAPH_PAGES.',
  };
};

// Only a text link counts as a picture or video link (some fields hold an object instead).
const link = (obj, ...paths) => {
  for (const p of paths) {
    const v = pick(obj, p);
    if (typeof v === 'string' && /^https?:\/\//.test(v)) return v;
  }
  return null;
};
// The video file itself, for playing inside the dashboard. Page posts keep it under media[0];
// hashtag results (a different layout) at the top level.
const fbVideoFile = (it) => {
  const media = (it.media || it.attachments || [])[0] || {};
  const paths = ['videoDeliveryLegacyFields.browser_native_hd_url', 'videoDeliveryLegacyFields.browser_native_sd_url', 'playable_url_quality_hd', 'playable_url', 'videoUrl'];
  return link(media, ...paths) || link(it, ...paths);
};

function isVideoPost(it) {
  const media = it.media || it.attachments || [];
  return (
    it.isVideo ||
    toNum(pick(it, 'viewsCount', 'videoViewCount', 'playCount')) > 0 ||
    !!fbVideoFile(it) ||
    /\/(videos|reel|watch)\//.test(String(pick(it, 'url', 'topLevelUrl', 'permalink_url') || '')) ||
    media.some((m) => /video/i.test(m.__typename || m.type || '') || m.videoUrl || m.playable_url)
  );
}

// The page or hashtag a result came from: page posts carry the page link asked for, hashtag posts the hashtag.
function fbVia(it, run) {
  if (run.what === 'hashtags') return it.hashtag ? tagKey(it.hashtag) : run.asked.length === 1 ? run.asked[0] : null;
  const u = it.inputUrl || it.facebookUrl || (it.error && it.url);
  return u ? accountKey(u) : run.asked.length === 1 ? run.asked[0] : null;
}

const fbProfile = (id) => (/^\d{5,20}$/.test(String(id || '')) ? `https://www.facebook.com/${id}` : null);

export function normalizeApify(it) {
  // Page posts list pictures in `media`; hashtag posts in `attachments`.
  const media = (it.media || it.attachments || [])[0] || {};
  const text = pick(it, 'text', 'message', 'postText') || '';
  return scoreVideo({
    id: `fb_${pick(it, 'postId', 'id', 'url')}`,
    platform: 'facebook',
    // Hashtag results have no `url`, only `permalink_url`.
    url: link(it, 'url', 'topLevelUrl', 'permalink_url', 'facebookUrl'),
    caption: text,
    author: {
      handle: pick(it, 'pageName', 'user.name', 'video_owner.name'),
      name: pick(it, 'pageName', 'user.name', 'video_owner.name'),
      avatar: link(it, 'user.profilePic'),
      // Page posts carry the page's link; hashtag posts only its number, which facebook.com/<number> opens.
      url: link(it, 'facebookUrl', 'user.profileUrl') || fbProfile(pick(it, 'video_owner.id', 'owner.id')),
    },
    thumbnail: link(media, 'thumbnail', 'photo_image.uri', 'image.uri', 'thumbnailImage.uri')
      || link(it, 'thumbnail', 'image.uri', 'preferred_thumbnail.image.uri', 'image'),
    videoUrl: fbVideoFile(it),
    postedAt: toIso(pick(it, 'time', 'timestamp', 'date')),
    stats: {
      views: toNum(pick(it, 'viewsCount', 'videoViewCount', 'playCount', 'play_count')),
      likes: toNum(pick(it, 'likes', 'reactionsCount', 'likesCount', 'topReactionsCount')),
      // Hashtag posts have `comments` as a list of comments and the count in `commentsCount`.
      comments: toNum(Array.isArray(it.comments) ? it.commentsCount ?? it.comments.length : pick(it, 'comments', 'commentsCount')),
      shares: toNum(pick(it, 'shares', 'sharesCount')),
    },
    sound: null, // Facebook doesn't expose the audio track of a post.
    hashtags: hashtagsFrom(text),
    isVideo: isVideoPost(it),
  });
}

async function fetchViaGraph() {
  const out = [];
  const fields = 'message,permalink_url,created_time,full_picture,shares,attachments{media_type},reactions.summary(true).limit(0),comments.summary(true).limit(0)';
  for (const page of config.facebook.graphPages) {
    const url = `${GRAPH}/${encodeURIComponent(page)}/posts?fields=${fields}&limit=25&access_token=${encodeURIComponent(config.facebook.graphToken)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    const body = await res.json();
    if (!res.ok || body.error) throw new Error(`Graph API (${page}): ${body.error?.message || res.status}`);
    for (const p of body.data || []) {
      const isVideo = (p.attachments?.data || []).some((a) => /video/i.test(a.media_type || ''));
      out.push(scoreVideo({
        id: `fb_${p.id}`,
        platform: 'facebook',
        url: p.permalink_url,
        caption: p.message || '',
        author: { handle: page, name: page },
        thumbnail: p.full_picture,
        postedAt: toIso(p.created_time),
        stats: {
          views: 0,
          likes: toNum(p.reactions?.summary?.total_count),
          comments: toNum(p.comments?.summary?.total_count),
          shares: toNum(p.shares?.count),
        },
        sound: null,
        hashtags: hashtagsFrom(p.message),
        isVideo,
      }));
    }
  }
  return out;
}

export async function fetchFacebookVideos() {
  let posts;
  const partialErrors = [];
  if (apifyFor('facebook')) {
    const { pages, pagePosts, hashtags, hashtagPosts } = config.facebook;
    const since = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10);
    const runs = [
      pages.length && { what: 'pages', asked: pages.map(accountKey), run: () => runActor(ACTOR, { startUrls: pages.map((url) => ({ url })), resultsLimit: perItem(pagePosts, pages.length), onlyPostsNewerThan: since }, { paidItems: pagePosts }) },
      hashtags.length && { what: 'hashtags', asked: hashtags.map(tagKey), run: () => runActor(HASHTAG_ACTOR, { keywordList: hashtags, resultsLimit: perItem(hashtagPosts, hashtags.length) }, { paidItems: hashtagPosts }) },
    ].filter(Boolean);
    if (!runs.length) throw new Error('Set FB_PAGES or FB_HASHTAGS');
    const done = await Promise.allSettled(runs.map((r) => r.run()));
    const { tally, post, error } = createTally(runs.flatMap((r) => r.asked));
    posts = [];
    done.forEach((d, i) => {
      const run = runs[i];
      if (d.status !== 'fulfilled') {
        partialErrors.push(`${run.what}: ${d.reason.message}`);
        for (const k of run.asked) error(k, d.reason.message);
        return;
      }
      for (const it of d.value) {
        const via = fbVia(it, run);
        // A page Facebook hides from logged-out visitors comes back as an error item.
        if (it.error) { error(via, it.errorDescription || it.error); continue; }
        post(via);
        posts.push({ ...normalizeApify(it), via });
      }
    });
    if (partialErrors.length === runs.length) throw new Error(partialErrors.join(' | '));
    // Every post is paid for, so all are kept (photos and text too); videos rank first.
    return { videos: dedupe(posts).sort((a, b) => b.isVideo - a.isVideo || b.score - a.score), partialErrors, sources: tally };
  } else if (useGraph()) {
    posts = await fetchViaGraph();
  } else {
    throw new Error('Facebook is not configured');
  }
  // Prefer video posts; fall back to all posts if pages published no videos in the window.
  const videos = posts.filter((p) => p.isVideo);
  return { videos: dedupe(videos.length ? videos : posts).sort((a, b) => b.score - a.score), partialErrors };
}
