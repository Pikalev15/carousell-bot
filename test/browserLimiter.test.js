import test from "node:test";
import assert from "node:assert/strict";
import { browserLimiterState, withBrowserSlot } from "../src/browserLimiter.js";

test("browser work shares a global four-task concurrency cap", async () => {
  let peak = 0;
  await Promise.all(Array.from({ length: 12 }, () => withBrowserSlot(async () => {
    peak = Math.max(peak, browserLimiterState().active);
    await new Promise((resolve) => setTimeout(resolve, 5));
  })));
  assert.equal(peak, 4);
  assert.deepEqual(browserLimiterState(), { active: 0, queued: 0, limit: 4 });
});

test("a queued permit is handed off before a new microtask can enter", async () => {
  const releases = [];
  let peak = 0;
  let entrants = 0;
  const work = () => withBrowserSlot(() => {
    entrants += 1;
    peak = Math.max(peak, browserLimiterState().active);
    return new Promise((resolve) => releases.push(resolve));
  });
  const first = Array.from({ length: 4 }, work);
  await Promise.resolve();
  const queued = work();
  await Promise.resolve();
  assert.equal(entrants, 4);
  releases[0]();
  let racedTask;
  await new Promise((resolve) => queueMicrotask(() => { racedTask = work(); resolve(); }));
  await Promise.resolve();
  assert.equal(browserLimiterState().active, 4);
  assert.equal(peak, 4);
  for (const release of releases.slice(1)) release();
  await Promise.resolve();
  while (releases.length < 6) await Promise.resolve();
  for (const release of releases.slice(4)) release();
  await Promise.all([...first, queued, racedTask]);
  assert.deepEqual(browserLimiterState(), { active: 0, queued: 0, limit: 4 });
});
