import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const directory = await mkdtemp(path.join(os.tmpdir(), "carousell-telegram-delivery-"));
process.env.CAROUSELL_DB_PATH = path.join(directory, "test.db");
const { closeDatabase, getAlerts, readJson, writeJson } = await import("../src/store.js");
const { notifyAlert, revalidateQueuedTelegramAlerts } = await import("../src/notifier.js");
const { setListingSnooze } = await import("../src/batchFeatures.js");
after(async () => { closeDatabase(); await rm(directory, { recursive: true, force: true }); });

test("snoozes suppress instant and queued delivery until expiry", async () => {
  const originalFetch = globalThis.fetch;
  let sends = 0;
  globalThis.fetch = async () => { sends += 1; return new Response(JSON.stringify({ ok: true }), { status: 200 }); };
  try {
    const config = await readJson("config");
    await writeJson("config", { ...config, telegram: { enabled: true, botToken: "fake-test-token", chatId: "123" }, telegramAlerts: { mode: "instant", maxInstantPerHour: 0, quietHours: { enabled: false } } });
    const alert = { id: 7990, type: "new_deal", listing_id: 799, title: "Snoozed fixture", score: 90, buying_eligible: true, risk_flags: [], details_sufficient: true };
    setListingSnooze(799, "1h");
    assert.equal((await notifyAlert(alert)).result.reason, "listing_snoozed");
    assert.equal(sends, 0);
    const { createAlert } = await import("../src/store.js");
    createAlert({ ...alert, delivery_status: "queued" });
    assert.equal((await revalidateQueuedTelegramAlerts([{ ...alert, delivery_status: "queued" }])).length, 0);
    assert.equal(getAlerts({ limit: 100 }).find(item => item.id === 7990).delivery_status, "queued");
    const { getDatabase } = await import("../src/store.js");
    getDatabase().prepare("DELETE FROM alerts WHERE id = ?").run(7990);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path.join(directory, "listing-snoozes.local.json"), JSON.stringify([{ listing_id: 799, muted_until: new Date(Date.now() - 1000).toISOString() }]));
    assert.equal((await notifyAlert(alert)).alert.delivery_status, "sent_instant");
    assert.equal(sends, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("concurrent cross-watch delivery attempts send once and persist reservation and success", async () => {
  const originalFetch = globalThis.fetch;
  let sends = 0;
  let stateDuringSend = null;
  globalThis.fetch = async () => { sends += 1; stateDuringSend = getAlerts({ limit: 100 }).find((item) => Number(item.listing_id) === 800)?.delivery_status; return new Response(JSON.stringify({ ok: true }), { status: 200 }); };
  try {
    const config = await readJson("config");
    await writeJson("config", { ...config, telegram: { enabled: true, botToken: "fake-test-token", chatId: "123" }, telegramAlerts: { enabled: true, mode: "instant", minInstantScore: 50, maxInstantPerHour: 0, quietHours: { enabled: false } } });
    const alert = { type: "new_deal", listing_id: 800, watch_id: 1, title: "Test listing", score: 90, buying_eligible: true, risk_flags: [], details_sufficient: true };
    const [first, second] = await Promise.all([notifyAlert(alert), notifyAlert({ ...alert, watch_id: 2 })]);
    assert.equal(sends, 1);
    assert.equal(stateDuringSend, "sending");
    assert.equal(first.alert.delivery_status, "sent_instant");
    assert.equal(second.result.duplicate, true);
    assert.equal(getAlerts({ limit: 100 }).filter((item) => Number(item.listing_id) === 800).length, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("queued alerts revalidate with configured resale economics, learned price feedback, and current classification", async () => {
  const now = new Date();
  const makeCandidate = (id, price) => ({ id, title: "Nvidia RTX 3070 8GB", category: "graphics card", condition: "good", current_price: price,
    seller_id: `candidate-${id}`, seller_rating: 5, seller_review_count: 25, image_urls: [`https://example.invalid/${id}.jpg`],
    description: "Fully tested working graphics card with complete condition details", scraped_at: now.toISOString() });
  const compsFor = (candidate, firstId) => Array.from({ length: 5 }, (_, index) => ({ id: firstId + index, title: candidate.title, category: candidate.category, condition: "good",
    current_price: 300 + index * 10, seller_id: `seller-${firstId}-${index}`, seller_rating: 5, seller_review_count: 25,
    image_urls: [`https://example.invalid/comp-${firstId}-${index}.jpg`], description: "Working tested graphics card with full details", scraped_at: now.toISOString() }));
  const resaleCandidate = makeCandidate(880, 275);
  const buyCandidate = makeCandidate(881, 250);
  const blockedCandidate = makeCandidate(882, 250);
  const trainingCandidate = makeCandidate(883, 250);
  await writeJson("listings", [resaleCandidate, ...compsFor(resaleCandidate, 890)]);
  await writeJson("filters", []);
  await writeJson("sellers", [{ seller_id: blockedCandidate.seller_id, blocked: true }]);
  const config = await readJson("config");
  await writeJson("config", { ...config, valuation: { resaleCosts: 0, minProfit: 10, minReturn: 0 } });
  await writeJson("trainingModel", { price_feedback: {} });
  const resaleAlert = { id: 8800, type: "new_deal", listing_id: 880, delivery_status: "queued", buying_eligible: false, resale_eligible: true };
  const resale = await revalidateQueuedTelegramAlerts([resaleAlert]);
  assert.equal(resale.length, 1);
  assert.equal(resale[0].resale_eligible, true);
  assert.equal(resale[0].estimated_resale_profit, 13);
  await writeJson("config", { ...config, valuation: { resaleCosts: 0, minProfit: 999, minReturn: 0 } });
  assert.equal((await revalidateQueuedTelegramAlerts([resaleAlert])).length, 0);

  await writeJson("listings", [buyCandidate, ...compsFor(buyCandidate, 900)]);
  await writeJson("trainingModel", { price_feedback: {} });
  const buyAlert = { id: 8801, type: "new_deal", listing_id: 881, delivery_status: "queued", buying_eligible: true, resale_eligible: false };
  assert.equal((await revalidateQueuedTelegramAlerts([buyAlert])).length, 1);
  await writeJson("trainingModel", { price_feedback: { "rtx:3070-base-8gb": { count: 3, mean_price_ratio: 2 } } });
  assert.equal((await revalidateQueuedTelegramAlerts([buyAlert])).length, 0);

  await writeJson("listings", [blockedCandidate, ...compsFor(blockedCandidate, 910)]);
  await writeJson("trainingModel", { price_feedback: {} });
  const classificationAlert = { id: 8802, type: "new_deal", listing_id: 882, delivery_status: "queued", buying_eligible: true, resale_eligible: false };
  assert.equal((await revalidateQueuedTelegramAlerts([classificationAlert])).length, 0, "a current seller block excludes an otherwise eligible listing");
  await writeJson("listings", [trainingCandidate, ...compsFor(trainingCandidate, 920)]);
  await writeJson("sellers", []);
  await writeJson("trainingModel", { price_feedback: {} });
  await writeJson("labels", [{ listing_id: 883, user_rating: "spam" }]);
  const trainedSpamAlert = { id: 8803, type: "new_deal", listing_id: 883, delivery_status: "queued", buying_eligible: true, resale_eligible: false };
  assert.equal((await revalidateQueuedTelegramAlerts([trainedSpamAlert])).length, 0, "current training classification excludes spam from the digest");
});
