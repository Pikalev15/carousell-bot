import test from "node:test";
import assert from "node:assert/strict";
import { predictPreference, trainModel, labelPolarity } from "../src/trainingModel.js";

const listings = [
  {
    id: 1,
    title: "Lian Li Dan A3 mATX Case full case",
    description: "Complete case with all panels and screws.",
    category: "pc case",
    seller_id: "seller-good",
    relevance_flags: [],
    relevance_score: 90
  },
  {
    id: 2,
    title: "BUY BACK PC PARTS",
    description: "Looking to buy GPUs CPUs RAM SSD. Fast offer.",
    category: "service/wtb",
    seller_id: "seller-wtb",
    relevance_flags: ["wtb_or_service"],
    relevance_score: 12
  },
  {
    id: 3,
    title: "Lian Li A3 vertical GPU riser kit only",
    description: "Riser kit only, not the full case.",
    category: "pc case accessory",
    seller_id: "seller-accessory",
    relevance_flags: ["accessory_only"],
    relevance_score: 45
  }
];

test("trains with refined good, wtb, and accessory labels", () => {
  const model = trainModel(listings, [
    { listing_id: 1, user_rating: "great_deal" },
    { listing_id: 2, user_rating: "wtb_service", relevance_flags: ["wtb_or_service"] },
    { listing_id: 3, user_rating: "accessory_only", relevance_flags: ["accessory_only"] }
  ]);

  assert.equal(model.version, 3);
  assert.equal(model.example_count, 3);
  assert.equal(model.positive_count, 1);
  assert.equal(model.negative_count, 2);
  assert.equal(model.wtb_service_count, 1);
  assert.equal(model.accessory_count, 1);
  assert.equal(model.label_counts.great_deal, 1);
  assert.equal(model.label_counts.wtb_service, 1);
  assert.ok(model.issue_weights.wtb_or_service < 0);
  assert.ok(model.issue_weights.accessory_only < 0);
  assert.ok(model.model_weights["lian li"] === undefined || typeof model.model_weights["lian li"] === "number");
  assert.equal(model.alert_feedback.total, 3);
});

test("learns model-family preferences separately from generic text", () => {
  const model = trainModel([
    { id: 10, title: "ASUS RTX 4070 Ti Super", category: "graphics card", seller_id: "a" },
    { id: 11, title: "MSI RTX 4070 Ti Super", category: "graphics card", seller_id: "b" },
    { id: 12, title: "RTX 3060 vertical riser", category: "pc case accessory", seller_id: "c" }
  ], [
    { listing_id: 10, refined_rating: "great_deal" },
    { listing_id: 11, refined_rating: "good_deal" },
    { listing_id: 12, refined_rating: "accessory_only" }
  ]);
  assert.ok(model.model_weights["rtx 4070 ti super"] > 0);
  const prediction = predictPreference({ title: "Gigabyte RTX 4070 Ti Super", category: "graphics card", seller_id: "new" }, model);
  assert.ok(prediction.reasons.some((reason) => reason.includes("model rtx 4070 ti super")));
});

test("refined model predicts low preference for learned bad relevance flags", () => {
  const model = trainModel(listings, [
    { listing_id: 1, user_rating: "great_deal" },
    { listing_id: 2, user_rating: "wtb_service", relevance_flags: ["wtb_or_service"] },
    { listing_id: 3, user_rating: "accessory_only", relevance_flags: ["accessory_only"] }
  ]);
  const prediction = predictPreference({
    title: "BEST RATES BUYBACK WTB WTS PC PARTS",
    description: "We purchase all devices, payment on the spot.",
    category: "service/wtb",
    seller_id: "unknown",
    relevance_flags: ["wtb_or_service"],
    relevance_score: 10
  }, model);

  assert.ok(prediction.preference_score < 35);
  assert.ok(prediction.reasons.some((reason) => reason.includes("relevance")));
});

test("labelPolarity supports refined labels", () => {
  assert.equal(labelPolarity("great_deal"), "positive");
  assert.equal(labelPolarity("overpriced"), "negative");
  assert.equal(labelPolarity("unmarked"), "neutral");
});

test("overpriced feedback updates product price evidence without disliking title tokens or sellers", () => {
  const model = trainModel([{ id: 40, title: "RTX 3070 graphics card", category: "graphics card", seller_id: "seller" }], [
    { listing_id: 40, refined_rating: "overpriced", price_snapshot: 500, product_snapshot: { product_keys: ["graphics-card:rtx-3070"] }, valuation_snapshot: { asking_price_estimate: 400 } }
  ]);
  assert.equal(model.price_feedback["graphics-card:rtx-3070"].mean_price_ratio, 1.25);
  assert.equal(model.example_count, 0);
  assert.equal(model.seller_weights.seller, undefined);
});

test("near-market too-expensive labels learn a bounded tighter savings gate only from supported evidence", () => {
  const rows = [
    { id: 60, title: "RTX 3070", seller_id: "s", current_price: 390, condition: "good", description: "Working card", scraped_at: new Date().toISOString() }
  ];
  const supported = trainModel(rows, Array.from({ length: 3 }, () => ({ listing_id: 60, refined_rating: "bad_deal", price_snapshot: 390,
    product_snapshot: { product_keys: ["rtx:3070-base-8gb"] }, valuation_snapshot: { asking_price_estimate: 400, supported: true } })));
  assert.equal(supported.price_feedback["rtx:3070-base-8gb"].count, 3);
  const unsupported = trainModel(rows, [{ listing_id: 60, refined_rating: "bad_deal", price_snapshot: 390,
    product_snapshot: { product_keys: ["rtx:3070-base-8gb"] }, valuation_snapshot: { asking_price_estimate: 400, supported: false } }]);
  assert.equal(unsupported.price_feedback["rtx:3070-base-8gb"], undefined);
});

test("held-out feedback quality groups duplicate listings together and reports insufficient evidence honestly", () => {
  const rows = Array.from({ length: 25 }, (_, index) => ({ id: index + 1, duplicate_group_id: `group-${index}`, title: `item${index}`, seller_id: `seller-${index}` }));
  const labels = rows.map((listing, index) => ({ listing_id: listing.id, refined_rating: index % 2 ? "bad_deal" : "good_deal" }));
  const model = trainModel(rows, labels);
  assert.equal(model.held_out_quality.status, "preference_evaluated");
  assert.equal(model.held_out_quality.target, "user_preference");
  assert.equal(model.held_out_quality.sample_count, 5);
  assert.equal(model.held_out_quality.grouping, "duplicate_groups");
  assert.equal(trainModel(listings, [{ listing_id: 1, refined_rating: "good_deal" }]).held_out_quality.status, "insufficient_evidence");
});
