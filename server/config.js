const env = process.env;

const list = (v, fallback = '') =>
  (v ?? fallback).split(',').map((s) => s.trim()).filter(Boolean);
const num = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
// Minutes → ms. Node timers overflow above ~24.8 days (and would then fire every 1 ms,
// re-running paid scrapes nonstop), so cap at 24 days.
const minutes = (v, fallback) => Math.min(num(v, fallback), 24 * 1440) * 60_000;
const bool = (v, fallback) => (v == null || v === '' ? fallback : /^(1|true|yes|on)$/i.test(v));
// SOCIAL_DAYS, e.g. "mon-fri", "mon,wed,fri" or "daily" → Set of weekday numbers (0 = Sunday), or null when unset.
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const weekdays = (v) => {
  const text = String(v || '').trim().toLowerCase();
  if (!text) return null;
  if (/^(daily|every ?day|all)$/.test(text)) return new Set([0, 1, 2, 3, 4, 5, 6]);
  const out = new Set();
  for (const part of text.split(',').map((s) => s.trim()).filter(Boolean)) {
    const [a, b] = part.split('-').map((s) => DAY_NAMES.indexOf(s.slice(0, 3)));
    if (a < 0 || (b !== undefined && b < 0)) throw new Error(`SOCIAL_DAYS: "${part}" isn't a day (use e.g. mon-fri or mon,wed,fri)`);
    for (let d = a; ; d = (d + 1) % 7) { out.add(d); if (b === undefined || d === b) break; }
  }
  return out;
};
// "HH:MM" (24-hour, Malaysia time) → [hours, minutes].
const clock = (v, fallback) => {
  const m = String(v || '').trim().match(/^(\d{1,2})(?::(\d{2}))?$/);
  return m && +m[1] < 24 && +(m[2] || 0) < 60 ? [+m[1], +(m[2] || 0)] : fallback;
};

export const config = {
  port: num(env.PORT, 3000),

  // Manual refresh needs this password. On a public host with none set, manual refresh is off.
  refreshPassword: env.REFRESH_PASSWORD?.trim() || '',
  hosted: !!env.RENDER || env.NODE_ENV === 'production',
  // Sign-in for the whole dashboard: this username with REFRESH_PASSWORD. Hosted, the site stays closed until both are set.
  loginUsername: env.LOGIN_USERNAME?.trim() || '',
  // Optional: changing it signs every browser out.
  sessionSecret: env.SESSION_SECRET?.trim() || '',

  // Backup of TikTok imports in a private GitHub Gist (token needs the "gist" permission).
  // GITHUB_API_URL is only for tests (a stand-in for GitHub); leave it unset.
  importBackup: { token: env.GITHUB_TOKEN?.trim() || '', gistId: env.GIST_ID?.trim() || '', apiUrl: env.GITHUB_API_URL?.trim() || '', name: env.BACKUP_NAME?.trim() || '' },

  refresh: {
    newsMs: minutes(env.NEWS_REFRESH_MINUTES, 3),
    socialMs: minutes(env.SOCIAL_REFRESH_MINUTES, 720),
    // Optional fixed days for the paid social pulls (TikTok, Instagram, Facebook via Apify), once a day at
    // SOCIAL_TIME (Malaysia time). When set, it replaces SOCIAL_REFRESH_MINUTES for them.
    socialDays: weekdays(env.SOCIAL_DAYS),
    socialTime: clock(env.SOCIAL_TIME, [9, 0]),
    trendsMs: minutes(env.TRENDS_REFRESH_MINUTES, 1440),
    youtubeMs: minutes(env.YOUTUBE_REFRESH_MINUTES, 30),
    searchTrendsMs: minutes(env.SEARCH_TRENDS_REFRESH_MINUTES, 10),
    jobsMs: minutes(env.JOBS_REFRESH_MINUTES, 1440),
    jobsFreeMs: minutes(env.JOBS_FREE_REFRESH_MINUTES, 360),
    // Manual "refresh now" for paid sources is throttled to this.
    manualSocialMinMs: 2 * 60_000,
  },

  apifyToken: env.APIFY_TOKEN?.trim() || '',
  // Which social platforms the Apify token is used for (jobs use JOB_SOURCES).
  apifySources: list(env.APIFY_SOURCES, 'tiktok,instagram,facebook').map((s) => s.toLowerCase()),

  tiktok: {
    searchQueries: list(env.TIKTOK_SEARCH_QUERIES, 'viral malaysia,trending malaysia,malaysia'),
    hashtags: list(env.TIKTOK_HASHTAGS, 'viralmalaysia,fypmalaysia'),
    resultsPerQuery: num(env.TIKTOK_RESULTS_PER_QUERY, 10),
    // MOST_LIKED / LATEST cost an extra $0.0013 per result; we re-rank by trend score anyway.
    sort: env.TIKTOK_SORT || 'MOST_RELEVANT',
    dateFilter: env.TIKTOK_DATE_FILTER || 'PAST_24_HOURS',
    trendsEnabled: bool(env.TIKTOK_TRENDS_ENABLED, true),
  },

  // Posts per pull are totals, shared out evenly over the hashtags (or pages) in the list.
  // IG_RESULTS_LIMIT and FB_RESULTS_PER_PAGE (per hashtag / per page) still work when the totals aren't set.
  instagram: {
    hashtags: list(env.IG_HASHTAGS, 'viralmalaysia,malaysiaviral,reelsmalaysia'),
    hashtagPosts: num(env.IG_HASHTAG_POSTS, list(env.IG_HASHTAGS, 'viralmalaysia,malaysiaviral,reelsmalaysia').length * num(env.IG_RESULTS_LIMIT, 10)),
    // Instagram accounts (usernames or profile links) whose newest Reels are pulled too.
    pages: list(env.IG_PAGES, ''),
    pagePosts: num(env.IG_PAGE_POSTS, 10),
    // Look up the video file of Reels the hashtag search returned without one, so they play in the dashboard
    // (apify/instagram-scraper, $0.0027 per Reel looked up).
    fillVideos: bool(env.IG_FILL_VIDEOS, true),
    graphToken: env.IG_GRAPH_TOKEN?.trim() || '',
    graphUserId: env.IG_BUSINESS_USER_ID?.trim() || '',
  },

  facebook: {
    pages: list(env.FB_PAGES, 'https://www.facebook.com/thestaronline,https://www.facebook.com/malaysiakini'),
    pagePosts: num(env.FB_PAGE_POSTS, list(env.FB_PAGES, 'https://www.facebook.com/thestaronline,https://www.facebook.com/malaysiakini').length * num(env.FB_RESULTS_PER_PAGE, 5)),
    // Facebook hashtags (without #) whose public posts are pulled too.
    hashtags: list(env.FB_HASHTAGS, '').map((h) => h.replace(/^#/, '')),
    hashtagPosts: num(env.FB_HASHTAG_POSTS, 10),
    graphToken: env.FB_GRAPH_TOKEN?.trim() || '',
    graphPages: list(env.FB_GRAPH_PAGES, ''),
  },

  youtube: {
    apiKey: env.YOUTUBE_API_KEY?.trim() || '',
  },

  jobs: {
    queries: list(env.JOB_QUERIES, 'executive,software engineer,marketing'),
    location: env.JOB_LOCATION?.trim() || 'Malaysia',
    city: env.JOB_CITY?.trim() || '',
    resultsPerQuery: num(env.JOB_RESULTS_PER_QUERY, 10),
    postedWithinDays: num(env.JOB_POSTED_WITHIN_DAYS, 7),
    sources: list(env.JOB_SOURCES, 'jobstreet,linkedin,indeed,google,careerjet'),
    serpApiKey: env.SERPAPI_KEY?.trim() || '',
    careerjetKey: env.CAREERJET_API_KEY?.trim() || '',
    careerjetUserIp: env.CAREERJET_USER_IP?.trim() || '127.0.0.1',
  },

  newsApiKey: env.NEWSAPI_KEY?.trim() || '',
};

/** Posts to ask for from each of `n` hashtags or pages: enough for `total`. The run is capped at `total` (runActor's paidItems). */
export const perItem = (total, n) => (n ? Math.max(1, Math.ceil(total / n)) : 0);

/** True when the Apify token is set and APIFY_SOURCES includes this platform. */
export const apifyFor = (name) => !!config.apifyToken && config.apifySources.includes(name);
