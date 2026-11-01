import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateTelegramAlertPolicy,
  isFreshQueuedListing,
  formatTelegramDigestMessage,
  isQuietHoursActive,
  mergeTelegramAlertSettings,
  nextTelegramMode,
  selectTelegramDigestAlerts,
  shouldRealertPriceDrop,
  telegramAlertSettings,
  telegramSettingsKeyboard
} from "../src/telegramNotificationPolicy.js";

test("defaults Telegram alert settings for smart quiet-hour digests", () => {
  const settings = telegramAlertSettings({});
  assert.equal(settings.mode, "smart");
  assert.equal(settings.minInstantScore, 75);
  assert.equal(settings.quietHours.enabled, true);
  assert.equal(settings.quietHours.timezone, "Asia/Singapore");
  assert.equal(settings.digest.time, "07:45");
  assert.equal(settings.maxInstantPerHour, 2);
  assert.equal(settings.digest.maxItems, 8);
});

test("queues listing alerts during quiet hours without stopping detection", () => {
  const config = mergeTelegramAlertSettings({}, { quietHours: { start: "23:00", end: "07:30", timezone: "Asia/Singapore" } });
  const policy = evaluateTelegramAlertPolicy({ type: "restock", listing_id: 5, score: 91, buying_eligible: true, risk_flags: [] }, config, new Date("2026-07-10T16:30:00.000Z"));
  assert.equal(isQuietHoursActive(config, new Date("2026-07-10T16:30:00.000Z")), true);
  assert.equal(policy.action, "queue");
  assert.equal(policy.reason, "quiet_hours");
});

test("sends high-score listing alerts outside quiet hours", () => {
  const config = mergeTelegramAlertSettings({}, { quietHours: { start: "23:00", end: "07:30", timezone: "Asia/Singapore" } });
  const policy = evaluateTelegramAlertPolicy({ type: "restock", listing_id: 5, score: 91, buying_eligible: true, risk_flags: [] }, config, new Date("2026-07-10T04:00:00.000Z"));
  assert.equal(policy.action, "send");
});

test("selects best queued listings for Telegram digest", () => {
  const config = mergeTelegramAlertSettings({}, { digest: { maxItems: 2, minScore: 70 } });
  const alerts = [
    { id: 1, delivery_status: "queued", listing_id: 1, title: "Okay GPU", score: 72, price: 250, buying_eligible: true, created_at: "2026-07-10T01:00:00Z" },
    { id: 2, delivery_status: "queued", listing_id: 2, title: "Best GPU", score: 94, price: 300, buying_eligible: true, created_at: "2026-07-10T02:00:00Z" },
    { id: 3, delivery_status: "queued", listing_id: 3, title: "Weak GPU", score: 50, price: 120, buying_eligible: true, created_at: "2026-07-10T03:00:00Z" },
    { id: 4, delivery_status: "sent_instant", listing_id: 4, title: "Already sent", score: 99, price: 100 }
  ];
  const selected = selectTelegramDigestAlerts(alerts, config);
  assert.deepEqual(selected.selected.map((alert) => alert.id), [2, 1]);
  assert.deepEqual(selected.skipped.map((alert) => alert.id).sort(), [3]);
  assert.match(formatTelegramDigestMessage(selected.selected, selected.queued.length, config), /Best GPU/);
});

test("price drops do not bypass value eligibility and digest holds at most two speculative listings", () => {
  const config = mergeTelegramAlertSettings({}, {});
  const drop = evaluateTelegramAlertPolicy({ type: "price_drop", listing_id: 10, score: 99 }, config, new Date("2026-07-10T04:00:00Z"));
  assert.equal(drop.action, "queue");
  const alerts = Array.from({ length: 4 }, (_, i) => ({ id: i + 1, delivery_status: "queued", listing_id: i + 1, score: 100 - i }));
  assert.equal(selectTelegramDigestAlerts(alerts, config).selected.length, 2);
});

test("risky or incomplete alerts never count as supported digest recommendations", () => {
  const config = mergeTelegramAlertSettings({}, { digest: { maxItems: 8, minScore: 0 } });
  const alerts = [
    { id: 10, delivery_status: "queued", listing_id: 10, score: 99, buying_eligible: true, risk_level: "high", risk_flags: [] },
    { id: 11, delivery_status: "queued", listing_id: 11, score: 98, buying_eligible: true, details_sufficient: false, risk_flags: [] },
    { id: 12, delivery_status: "queued", listing_id: 12, score: 90, buying_eligible: true, risk_level: "low", risk_flags: [] },
    { id: 13, delivery_status: "queued", listing_id: 13, score: 80, buying_eligible: false, resale_eligible: false, risk_level: "low", risk_flags: [] }
  ];
  const result = selectTelegramDigestAlerts(alerts, config);
  assert.deepEqual(result.selected.map((alert) => alert.id), [12, 13]);
  assert.deepEqual(result.skipped.map((alert) => alert.id).sort(), [10, 11]);
  const instant = evaluateTelegramAlertPolicy(alerts[0], mergeTelegramAlertSettings({}, { quietHours: { enabled: false } }), new Date("2026-07-10T04:00:00Z"));
  assert.equal(instant.action, "queue");
  assert.equal(instant.reason, "unsupported_or_risky_recommendation");
});

test("queued listings revalidate freshness and repeated price drops require five percent and S$10", () => {
  const now = new Date("2026-11-01T00:00:00Z");
  assert.equal(isFreshQueuedListing({ current_price: 10, scraped_at: now.toISOString() }, now), true);
  assert.equal(isFreshQueuedListing({ current_price: 10, scraped_at: "2026-09-01T00:00:00Z" }, now), false);
  assert.equal(isFreshQueuedListing({ current_price: 1, scraped_at: now.toISOString() }, now), false);
  assert.equal(shouldRealertPriceDrop(200, 190), true);
  assert.equal(shouldRealertPriceDrop(200, 195), false);
  assert.equal(shouldRealertPriceDrop(20, 10), true);
});

test("settings mode button shows the next mode, not the current mode", () => {
  const config = mergeTelegramAlertSettings({}, { mode: "smart" });
  const keyboard = telegramSettingsKeyboard(config);
  assert.equal(nextTelegramMode("smart"), "instant");
  assert.equal(keyboard.inline_keyboard[0][0].text, "Mode → Instant");
});

test("settings keyboard exposes interval presets and extra tuning controls", () => {
  const config = mergeTelegramAlertSettings({ scheduler: { intervalMinutes: 30 } }, { maxInstantPerHour: 5, digest: { maxItems: 10, minScore: 60 } });
  const flattened = telegramSettingsKeyboard(config).inline_keyboard.flat().map((button) => `${button.text}:${button.callback_data}`);
  assert(flattened.includes("15m:tgset:interval_set:15"));
  assert(flattened.includes("60m:tgset:interval_set:60"));
  assert(flattened.some((item) => item.includes("tgset:maxhour_up")));
  assert(flattened.some((item) => item.includes("tgset:digest_score_up")));
  assert(flattened.some((item) => item.includes("tgset:digest_top_up")));
  assert(flattened.some((item) => item.includes("tgset:urgent")));
});
