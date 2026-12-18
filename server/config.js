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

  instagram: {
    hashtags: list(env.IG_HASHTAGS, 'viralmalaysia,malaysiaviral,reelsmalaysia'),
    resultsLimit: num(env.IG_RESULTS_LIMIT, 10),
    graphToken: env.IG_GRAPH_TOKEN?.trim() || '',
    graphUserId: env.IG_BUSINESS_USER_ID?.trim() || '',
  },

  facebook: {
    pages: list(env.FB_PAGES, 'https://www.facebook.com/thestaronline,https://www.facebook.com/malaysiakini'),
    resultsPerPage: num(env.FB_RESULTS_PER_PAGE, 5),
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

/** True when the Apify token is set and APIFY_SOURCES includes this platform. */
export const apifyFor = (name) => !!config.apifyToken && config.apifySources.includes(name);
