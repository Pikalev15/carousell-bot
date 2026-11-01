const LIMIT = 4;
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
