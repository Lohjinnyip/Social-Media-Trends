import { config } from '../config.js';

// APIFY_API_URL is only for tests (a stand-in for Apify); leave it unset.
const BASE = `${process.env.APIFY_API_URL?.trim() || 'https://api.apify.com'}/v2`;
const POLL_MS = 5_000;
const MAX_WAIT_MS = 10 * 60_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${config.apifyToken}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
    signal: AbortSignal.timeout(60_000),
  });
  const body = await res.text();
  if (!res.ok) {
    let msg = body;
    try { msg = JSON.parse(body).error?.message || body; } catch {}
    throw new Error(`Apify ${res.status}: ${String(msg).slice(0, 300)}`);
  }
  return body ? JSON.parse(body) : null;
}

/**
 * Start an Apify actor, wait for it to finish, and return its dataset items.
 * Uses start + poll rather than run-sync so long scrapes don't hit the 300s cap.
 * `paidItems` caps the results the whole run makes, and so is charged for (Apify's maxItems).
 */
export async function runActor(actorId, input, { maxItems = 500, paidItems = 0 } = {}) {
  if (!config.apifyToken) throw new Error('APIFY_TOKEN is not set');
  const id = actorId.replace('/', '~');
  const { data: run } = await api(`/acts/${id}/runs${paidItems > 0 ? `?maxItems=${Math.ceil(paidItems)}` : ''}`, {
    method: 'POST',
    body: JSON.stringify(input),
  });

  const started = Date.now();
  let status = run.status;
  let datasetId = run.defaultDatasetId;
  while (!['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'].includes(status)) {
    if (Date.now() - started > MAX_WAIT_MS) {
      await api(`/actor-runs/${run.id}/abort`, { method: 'POST' }).catch(() => {});
      throw new Error(`${actorId} took longer than ${MAX_WAIT_MS / 60_000} min, aborted`);
    }
    await sleep(POLL_MS);
    const { data } = await api(`/actor-runs/${run.id}`);
    status = data.status;
    datasetId = data.defaultDatasetId;
  }
  if (status !== 'SUCCEEDED') throw new Error(`${actorId} run ${status}`);

  return api(`/datasets/${datasetId}/items?clean=true&limit=${maxItems}`);
}

// This month's Apify spend and the account's monthly cap, for the ⚙ Apify settings panel. Read at most every 10 minutes.
let usage = { at: 0, value: null };
/** { used, limit, resetsAt } (USD; when the monthly count starts again), or null when it can't be read. */
export async function apifyUsage() {
  if (!config.apifyToken) return null;
  if (Date.now() - usage.at < 10 * 60_000) return usage.value;
  try {
    const { data } = await api('/users/me/limits');
    usage = { at: Date.now(), value: { used: data?.current?.monthlyUsageUsd ?? null, limit: data?.limits?.maxMonthlyUsageUsd ?? null, resetsAt: data?.monthlyUsageCycle?.endAt ?? null } };
  } catch (e) {
    console.error('[apify] could not read this month\'s usage:', e.message);
    usage = { at: Date.now() - 9 * 60_000, value: null }; // try again in a minute
  }
  return usage.value;
}
