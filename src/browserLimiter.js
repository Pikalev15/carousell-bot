const configuredLimit = Number(process.env.CAROUSELL_BROWSER_CONCURRENCY);
const LIMIT = Number.isFinite(configuredLimit) && configuredLimit >= 1 ? Math.min(12, Math.round(configuredLimit)) : 4;
let active = 0;
const queue = [];

export async function withBrowserSlot(task) {
  if (typeof task !== "function") throw new TypeError("task must be a function");
  if (active >= LIMIT) await new Promise((resolve) => queue.push(resolve));
  else active += 1;
  try { return await task(); }
  finally {
    const next = queue.shift();
    if (next) next();
    else active -= 1;
  }
}

export function browserLimiterState() { return { active, queued: queue.length, limit: LIMIT }; }
