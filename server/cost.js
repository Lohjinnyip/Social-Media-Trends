import { config, apifyFor, perItem } from './config.js';

// Apify per-event prices in USD (Free plan / Starter plan = "Bronze" store tier),
// read from each actor's pricing on 2026-11-22 (Instagram pages and Facebook hashtags on 2026-12-21). Check apify.com if they change.
const P = {
  free: {
    ttResult: 0.0037, ttAddon: 0.0013, start: 0.001,
    igResult: 0.0026, igReel: 0.0026, igPost: 0.0027, fbPost: 0.005, fbFilter: 0.002, fbHashtag: 0.005,
    trendsStart: 0.05, trendsExplore: 0.0062, trendsCC: 0.002,
    jsJob: 0.002, jsStart: 0.01, liJob: 0.002, inJob: 0.0001,
  },
  starter: {
    ttResult: 0.003, ttAddon: 0.001, start: 0.001,
    igResult: 0.0023, igReel: 0.0023, igPost: 0.0023, fbPost: 0.004, fbFilter: 0.001, fbHashtag: 0.005,
    trendsStart: 0.05, trendsExplore: 0.0062, trendsCC: 0.002,
    jsJob: 0.002, jsStart: 0.01, liJob: 0.002, inJob: 0.0001,
  },
};

// Posts paid for: `total` when the list has anything in it (each run is capped at its total, see perItem).
const count = (total, list) => Math.min(total, perItem(total, list.length) * list.length);

/** Worst-case estimate (every query returns its full result count). */
export function estimateCost(plan = 'free') {
  const p = P[plan];
  const { tiktok, instagram, facebook, refresh, jobs } = config;

  const ttResults = (tiktok.searchQueries.length + tiktok.hashtags.length) * tiktok.resultsPerQuery;
  const ttAddons = 1 /* scrape as if in Malaysia */
    + (tiktok.dateFilter !== 'ALL_TIME' ? 1 : 0)
    + (tiktok.sort !== 'MOST_RELEVANT' ? 1 : 0);
  const apifyJobs = !!config.apifyToken;
  // Posts paid for in one pull of each platform.
  const posts = {
    tiktok: apifyFor('tiktok') ? ttResults : 0,
    instagram: apifyFor('instagram') ? count(instagram.hashtagPosts, instagram.hashtags) + (instagram.pages.length ? count(instagram.pagePosts, instagram.pages) : 0) : 0,
    facebook: apifyFor('facebook') ? (facebook.pages.length ? count(facebook.pagePosts, facebook.pages) : 0) + count(facebook.hashtagPosts, facebook.hashtags) : 0,
  };
  const perRun = {
    tiktok: apifyFor('tiktok') ? ttResults * (p.ttResult + ttAddons * p.ttAddon) + p.start : 0,
    instagram: apifyFor('instagram')
      ? count(instagram.hashtagPosts, instagram.hashtags) * (p.igResult + (instagram.fillVideos ? p.igPost : 0))
        + (instagram.pages.length ? count(instagram.pagePosts, instagram.pages) * p.igReel + p.start : 0)
      : 0,
    facebook: apifyFor('facebook')
      ? (facebook.pages.length ? count(facebook.pagePosts, facebook.pages) * p.fbPost + p.start + p.fbFilter : 0)
        + count(facebook.hashtagPosts, facebook.hashtags) * p.fbHashtag
      : 0,
    tiktokTrends: apifyFor('tiktok') && tiktok.trendsEnabled ? 30 * p.trendsCC + p.trendsStart + 15 * p.trendsExplore : 0,
    jobs_jobstreet: apifyJobs && jobs.sources.includes('jobstreet') ? jobs.queries.length * (jobs.resultsPerQuery * p.jsJob + p.jsStart) : 0,
    jobs_linkedin: apifyJobs && jobs.sources.includes('linkedin') ? jobs.queries.length * jobs.resultsPerQuery * p.liJob : 0,
    jobs_indeed: apifyJobs && jobs.sources.includes('indeed') ? jobs.queries.length * jobs.resultsPerQuery * p.inJob : 0,
  };
  // SOCIAL_DAYS: once a day on those days; otherwise every SOCIAL_REFRESH_MINUTES.
  const social = refresh.socialDays ? refresh.socialDays.size / 7 : 1440 / (refresh.socialMs / 60_000);
  const runsPerDay = {
    tiktok: social,
    instagram: social,
    facebook: social,
    tiktokTrends: 1440 / (refresh.trendsMs / 60_000),
    jobs_jobstreet: 1440 / (refresh.jobsMs / 60_000),
    jobs_linkedin: 1440 / (refresh.jobsMs / 60_000),
    jobs_indeed: 1440 / (refresh.jobsMs / 60_000),
  };
  const perDay = Object.keys(perRun).reduce((sum, k) => sum + perRun[k] * runsPerDay[k], 0);
  return { posts, perRun, runsPerDay, perDay, perMonth: perDay * 30 };
}

export function costSummary() {
  const f = estimateCost('free');
  const s = estimateCost('starter');
  return `~$${f.perDay.toFixed(2)}/day (~$${f.perMonth.toFixed(0)}/month) at Free-plan prices, `
    + `~$${s.perDay.toFixed(2)}/day (~$${s.perMonth.toFixed(0)}/month) at Starter prices`;
}
