import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const directory = await mkdtemp(path.join(os.tmpdir(), "carousell-scoring-effectiveness-"));
process.env.CAROUSELL_DB_PATH = path.join(directory, "test.db");

const {
  conditionQualityScore,
  marketEvidenceConfidence,
  medianValue,
  mentionsRequiredDeposit,
  normalizeCondition,
  sellerTrustScore,
  shrinkScore,
  smoothPriceScore,
  spreadRatioForValues,
  valuationEconomicsScore
} = await import("../src/scoringMath.js");
const { scoreDeal } = await import("../src/filterEngine.js");
const { buildValuationIndex, productKeys, valueListing } = await import("../src/valuation.js");
const { predictPreference } = await import("../src/trainingModel.js");
const { buildTopDealsBySearch, scoreListingForSearch } = await import("../src/services/dealScorer.js");
const { scoreListingRisk } = await import("../src/services/riskScorer.js");
const {
  buildListings,
  evaluateListingAlertGate,
  listingAlertPayload
} = await import("../src/server.js");
const { closeDatabase } = await import("../src/store.js");

after(async () => {
  closeDatabase();
  await rm(directory, { recursive: true, force: true });
});

const baseConfig = {
  dealThreshold: 70,
  categoryMedians: { electronics: 1000 },
  badPricer: { enabled: true, overMedianMultiplier: 1.35, baitPrices: [0, 1, 8888, 9999, 12345, 99999] }
};

function listing(overrides = {}) {
  return {
    id: 1,
    title: "Nvidia RTX 3070 8GB graphics card",
    description: "Fully tested working graphics card with clear photos and details for inspection.",
    current_price: 200,
    category: "graphics card",
    condition: "good",
    seller_id: "seller-1",
    seller_rating: 4.9,
    seller_review_count: 80,
    location: "Singapore",
    seller_url: "https://www.carousell.sg/u/seller-1",
    image_urls: [
      "https://media.karousell.com/media/photos/products/2026/01/01/a.jpg",
      "https://media.karousell.com/media/photos/products/2026/01/01/b.jpg",
      "https://media.karousell.com/media/photos/products/2026/01/01/c.jpg"
    ],
    listed_age_minutes: 30,
    scraped_at: new Date("2026-12-26T00:00:00.000Z").toISOString(),
    training: { preference_score: 65 },
    ...overrides
  };
}

function compsFor(overrides = {}, count = 5, basePrice = 300) {
  return Array.from({ length: count }, (_, index) => ({
    id: 100 + index,
    title: "Nvidia RTX 3070 8GB graphics card",
    description: `Fully tested working graphics card with clear photos and details for inspection. Comparable unit ${index}.`,
    current_price: basePrice + index * 10,
    category: "graphics card",
    condition: "good",
    seller_id: `comp-seller-${index}`,
    seller_rating: 4.8,
    seller_review_count: 40,
    location: "Singapore",
    image_urls: [`https://media.karousell.com/media/photos/products/2026/01/01/comp-${index}.jpg`],
    scraped_at: new Date("2026-12-26T00:00:00.000Z").toISOString(),
    ...overrides
  }));
}

test("smooth price curve is strictly monotonic and neutral at market", () => {
  assert.equal(Math.round(smoothPriceScore(1)), 50);
  for (const ratio of [0.2, 0.35, 0.5, 0.7, 0.9, 1, 1.2, 1.5, 2, 3]) {
    const score = smoothPriceScore(ratio);
    assert.ok(Number.isFinite(score));
    assert.ok(score >= 0 && score <= 100);
  }
  let previous = 101;
  for (const ratio of [0.2, 0.4, 0.6, 0.8, 0.95, 1]) {
    const score = smoothPriceScore(ratio);
    assert.ok(score < previous, `expected higher ratio ${ratio} to score lower as price rises`);
    previous = score;
  }
  assert.ok(smoothPriceScore(0.5) > smoothPriceScore(0.8));
  assert.ok(smoothPriceScore(1.5) < smoothPriceScore(1.2));
  assert.equal(smoothPriceScore(0), null);
  assert.equal(smoothPriceScore(Number.NaN), null);
});

test("no-reference listings stay low instead of inflating cheap prices into deals", () => {
  const cheapUnknown = scoreDeal(listing({ current_price: 30, market_median: null, valuation: null }), baseConfig);
  const expensiveUnknown = scoreDeal(listing({ current_price: 800, market_median: null, valuation: null }), baseConfig);
  assert.equal(cheapUnknown.price_score, 32);
  assert.equal(expensiveUnknown.price_score, 32);
  assert.equal(cheapUnknown.is_deal, false);
  assert.ok(cheapUnknown.risk_flags.includes("no_reference_median"));
  assert.ok(cheapUnknown.reasons.some((reason) => /No reliable market reference/i.test(reason)));
});

test("market reference resolution prefers live valuation evidence over category fallbacks", () => {
  const withValuation = scoreDeal(listing({
    current_price: 200,
    market_median: null,
    valuation: {
      asking_price_estimate: 400,
      supported: true,
      comparable_count: 8,
      independent_seller_count: 5,
      oldest_comparable_days: 5,
      spread_ratio: 0.2,
      comparable_tier: "product"
    }
  }), baseConfig);
  const categoryOnly = scoreDeal(listing({
    current_price: 200,
    market_median: null,
    market_category_context: { median: 400, sample_size: 8, independent_seller_count: 5 }
  }), baseConfig);
  const configOnly = scoreDeal(listing({
    current_price: 200,
    market_median: null,
    category: "electronics"
  }), baseConfig);

  assert.equal(withValuation.market_reference_source, "valuation");
  assert.equal(withValuation.market_reference_median, 400);
  assert.ok(withValuation.market_confidence_score > categoryOnly.market_confidence_score);
  assert.ok(categoryOnly.market_confidence_score > configOnly.market_confidence_score);
  assert.equal(categoryOnly.market_reference_source, "market_category_context");
  assert.equal(configOnly.market_reference_source, "category_config");
  assert.ok(withValuation.price_score > categoryOnly.price_score);
  assert.ok(categoryOnly.price_score > configOnly.price_score);
});

test("better market evidence and confidence produce a higher price score for the same ratio", () => {
  const strong = scoreDeal(listing({
    current_price: 200,
    market_median: 400,
    market_insight: {
      asking_price_estimate: 400,
      supported: true,
      comparable_count: 12,
      independent_seller_count: 8,
      oldest_comparable_days: 3,
      spread_ratio: 0.15,
      comparable_tier: "product"
    }
  }), baseConfig);
  const weak = scoreDeal(listing({
    current_price: 200,
    market_median: 400,
    market_insight: {
      asking_price_estimate: 400,
      supported: false,
      comparable_count: 1,
      independent_seller_count: 1,
      oldest_comparable_days: 45,
      spread_ratio: 1.8,
      comparable_tier: "category"
    }
  }), baseConfig);
  assert.ok(strong.market_confidence_score > weak.market_confidence_score);
  assert.equal(strong.price_score > weak.price_score, true);
  assert.equal(strong.is_deal, true);
  assert.equal(weak.is_deal, false);
});

test("condition normalization and score ordering are stable", () => {
  assert.equal(normalizeCondition("Brand New"), "new");
  assert.equal(normalizeCondition("like_new"), "like_new");
  assert.equal(normalizeCondition("Well Used"), "fair");
  assert.equal(normalizeCondition(""), "unknown");
  assert.ok(conditionQualityScore("new") > conditionQualityScore("like_new"));
  assert.ok(conditionQualityScore("like_new") > conditionQualityScore("good"));
  assert.ok(conditionQualityScore("good") > conditionQualityScore("fair"));
  assert.equal(conditionQualityScore("mystery"), conditionQualityScore("unknown"));
});

test("Bayesian seller trust prevents one review from swinging to an extreme", () => {
  const oneReview = sellerTrustScore({ rating: 5, reviewCount: 1 });
  const manyReviews = sellerTrustScore({ rating: 5, reviewCount: 200 });
  const unknown = sellerTrustScore({ rating: 0, hasProfile: true });
  assert.ok(manyReviews.score > oneReview.score);
  assert.ok(oneReview.score > unknown.score);
  assert.equal(sellerTrustScore({ rating: 0, reviewCount: 50, hasProfile: true }).score, 52);
  assert.equal(sellerTrustScore({ rating: 0, hasProfile: false }).score, 32);
});

test("market confidence and score shrinkage react smoothly to evidence quality", () => {
  const weakEvidence = marketEvidenceConfidence({ sampleSize: 1, sellerCount: 1, oldestDays: 40, spreadRatio: 1.6, tier: "category", supported: false });
  const strongEvidence = marketEvidenceConfidence({ sampleSize: 12, sellerCount: 6, oldestDays: 4, spreadRatio: 0.2, tier: "product", supported: true });
  assert.ok(strongEvidence.score > weakEvidence.score);
  assert.equal(marketEvidenceConfidence({ sampleSize: 0 }).score, 0);
  assert.equal(shrinkScore(90, 100), 90);
  assert.equal(shrinkScore(90, 0), 64);
  assert.ok(shrinkScore(90, 80) > shrinkScore(90, 20));
  assert.equal(medianValue([10, 20, 30, 40]), 25);
  assert.ok(spreadRatioForValues([100, 105, 200, 205]) > 0.25);
});

test("valuation economics and deposits handle negation and economics consistently", () => {
  const eligible = valuationEconomicsScore({
    price: 200,
    marketConfidence: 100,
    valuation: {
      asking_price_estimate: 400,
      supported: true,
      buying_eligible: true,
      buying_savings_ratio: 0.5,
      required_savings_ratio: 0.15,
      risk_flags: [],
      resale: { eligible: true, estimated_profit: 160, return_on_total_cost: 0.7 }
    }
  });
  const ineligible = valuationEconomicsScore({
    price: 390,
    marketConfidence: 100,
    valuation: {
      asking_price_estimate: 400,
      supported: true,
      buying_eligible: false,
      buying_savings_ratio: 0.025,
      required_savings_ratio: 0.15,
      risk_flags: [],
      resale: { eligible: false, estimated_profit: -40, return_on_total_cost: -0.1 }
    }
  });
  assert.ok(eligible.score > ineligible.score);
  assert.equal(eligible.eligible, true);
  assert.equal(mentionsRequiredDeposit("No deposit required, pay on collection."), false);
  assert.equal(mentionsRequiredDeposit("Deposit not required."), false);
  assert.equal(mentionsRequiredDeposit("Deposit required to reserve."), true);
  assert.equal(mentionsRequiredDeposit("Pay 20% deposit first."), true);
});

test("valuation covers key PC component families and rejects accessories", () => {
  const samples = [
    ["Dell UltraSharp U2723QE 27 inch 4K monitor", "monitor:"],
    ["Samsung 980 Pro 1TB NVMe SSD", "storage:"],
    ["ASUS TUF B550M motherboard", "motherboard:"],
    ["Corsair RM850x 850W PSU", "psu:"],
    ["Lian Li Dan A3 mATX case", "case:"],
    ["Thermalright Peerless Assassin cooler", "cooling:"],
    ["Gaming PC Ryzen 5 5600 RTX 3070 16GB RAM 1TB SSD", "pc:"]
  ];
  for (const [title, prefix] of samples) {
    const keys = productKeys({ title, description: "" });
    assert.ok(keys.some((key) => key.startsWith(prefix)), `${title} should produce a ${prefix} key, got ${JSON.stringify(keys)}`);
  }
  assert.deepEqual(productKeys({ title: "Lian Li A3 front wood panel only", description: "" }), []);
  assert.deepEqual(productKeys({ title: "Samsung 980 Pro 1TB SSD enclosure", description: "" }), []);
});

test("valuation parity shows only supported high-confidence product buckets are eligible", () => {
  const now = new Date("2026-12-26T00:00:00.000Z");
  const comps = compsFor({ scraped_at: now.toISOString() });
  const candidate = listing({ id: 1, current_price: 200 });
  const index = buildValuationIndex([candidate, ...comps], { now });
  const value = index.forListing(candidate);
  assert.equal(value.supported, true);
  assert.equal(value.asking_price_estimate, 320);
  assert.equal(value.comparable_count, 5);
  assert.equal(value.independent_seller_count, 5);
  assert.ok(value.confidence_score >= 50);
  assert.equal(value.buying_eligible, true);
  assert.equal(value.resale.eligible, true);

  const weak = valueListing(listing({ id: 2, current_price: 200 }), [candidate, comps[0]], { now });
  assert.equal(weak.supported, false);
  assert.equal(weak.buying_eligible, false);
  assert.equal(weak.resale.eligible, false);
  assert.ok(weak.confidence_score < 50);

  const accessory = valueListing(
    listing({ id: 3, title: "Lian Li A3 front panel only", current_price: 20, description: "Front panel only replacement part for the case." }),
    [candidate, ...comps],
    { now }
  );
  assert.ok(accessory.risk_flags.includes("accessory_or_upgrade_part"));
  assert.equal(accessory.buying_eligible, false);
});

test("trained preference predictions are bounded and reliability-shrunk", () => {
  const tokens = Array.from({ length: 40 }, (_, index) => `keyword${index}`);
  const tokenWeights = Object.fromEntries(tokens.map((token) => [token, 18]));
  const model = { version: 3, example_count: 100, token_weights: tokenWeights };
  const hot = predictPreference({ title: tokens.join(" "), category: "general", seller_id: "x" }, model);
  assert.ok(hot.preference_score <= 72, `expected bounded token-only prediction, got ${hot.preference_score}`);
  const coldTokens = Object.fromEntries(tokens.map((token) => [token, -18]));
  const cold = predictPreference({ title: tokens.join(" "), category: "general", seller_id: "x" }, { ...model, token_weights: coldTokens });
  assert.ok(cold.preference_score >= 28, `expected bounded negative prediction, got ${cold.preference_score}`);
  const earlyModel = { ...model, example_count: 2 };
  const early = predictPreference({ title: tokens.join(" "), category: "general", seller_id: "x" }, earlyModel);
  const mature = predictPreference({ title: tokens.join(" "), category: "general", seller_id: "x" }, model);
  assert.ok(early.preference_score < mature.preference_score);
  assert.ok(early.reliability < mature.reliability);
});

test("deal scorer combines ceiling with market evidence instead of rewarding overpriced ceiling matches", () => {
  const now = new Date("2026-12-26T00:00:00.000Z");
  const comps = compsFor({ scraped_at: now.toISOString() });
  const listingUnderBoth = listing({ id: 1, current_price: 200, scraped_at: now.toISOString() });
  const listings = [listingUnderBoth, ...comps];
  const valuationIndex = buildValuationIndex(listings, { now });
  const underBoth = scoreListingForSearch(listingUnderBoth, { query: "RTX 3070", price_ceiling: 600 }, { config: {}, now, valuationIndex, allListings: listings });
  const overMarket = scoreListingForSearch(
    listing({ id: 2, current_price: 550, scraped_at: now.toISOString() }),
    { query: "RTX 3070", price_ceiling: 600 },
    { config: {}, now, valuationIndex, allListings: listings }
  );
  assert.ok(underBoth.components.price > overMarket.components.price);
  assert.ok(underBoth.finalScore > overMarket.finalScore);
  assert.equal(underBoth.confidenceScore, overMarket.confidenceScore);
  assert.equal(overMarket.market.priceDeltaPercent > 0, true);
  assert.ok(overMarket.components.price < 55);

  const placeholder = scoreListingForSearch(
    listing({ id: 3, current_price: 888, scraped_at: now.toISOString() }),
    { query: "RTX 3070", price_ceiling: 1200 },
    { config: {}, now, valuationIndex, allListings: listings }
  );
  assert.equal(placeholder.components.price, 0);
  assert.ok(placeholder.finalScore < underBoth.finalScore);
});

test("deal scorer only lists real eligible deals above the score threshold", () => {
  const now = new Date("2026-12-26T00:00:00.000Z");
  const comps = compsFor({ scraped_at: now.toISOString() });
  const strong = listing({ id: 1, current_price: 200, scraped_at: now.toISOString(), title: "Nvidia RTX 3070 8GB graphics card" });
  const shallowDiscount = listing({ id: 2, current_price: 305, scraped_at: now.toISOString(), title: "Nvidia RTX 3070 8GB graphics card" });
  const sections = buildTopDealsBySearch({
    listings: [strong, shallowDiscount, ...comps],
    searches: [{ query: "RTX 3070", active: true }],
    filters: [],
    labels: [],
    config: { sellers: [], trainingModel: {}, valuation: { mode: "enabled" }, digest: { minScore: 55 } },
    now
  });
  const dealIds = new Set((sections[0]?.deals || []).map((deal) => Number(deal.listing.id)));
  assert.equal(dealIds.has(1), true);
  assert.equal(dealIds.has(2), false);
});

test("risk scorer ignores profile-only images and negated deposit language", () => {
  const now = new Date("2026-12-26T00:00:00.000Z");
  const sellerCreated = new Date(now.getTime() - 60 * 86400000).toISOString();
  const base = {
    id: 1,
    title: "Nvidia RTX 3070 graphics card",
    description: "Working card with original box and receipt. No deposit required, pay on collection.",
    current_price: 250,
    seller_rating: 5,
    seller_review_count: 60,
    seller_created_at: sellerCreated,
    image_urls: ["https://media.karousell.com/media/photos/profiles/2024/01/01/seller.jpg"]
  };
  const risk = scoreListingRisk(base, { market: { median: 300, priceRatio: 0.83, priceDeltaPercent: -17 }, now });
  assert.ok(risk.riskReasons.includes("Missing listing images"));
  assert.equal(risk.riskReasons.includes("Mentions deposit"), false);

  const withDeposit = scoreListingRisk({
    ...base,
    image_urls: ["https://media.karousell.com/media/photos/products/2026/01/01/card.jpg"],
    description: "Working card. Pay deposit first to reserve."
  }, { market: {}, now });
  assert.ok(withDeposit.riskReasons.includes("Mentions deposit"));

  const newSeller = scoreListingRisk({
    ...base,
    image_urls: ["https://media.karousell.com/media/photos/products/2026/01/01/card.jpg"],
    seller_created_at: new Date(now.getTime() - 5 * 86400000).toISOString()
  }, { market: {}, now });
  assert.ok(newSeller.riskReasons.includes("Seller account appears new"));
  const oldSeller = scoreListingRisk({
    ...base,
    image_urls: ["https://media.karousell.com/media/photos/products/2026/01/01/card.jpg"]
  }, { market: {}, now });
  assert.equal(oldSeller.riskReasons.includes("Seller account appears new"), false);
});

test("server explains scores with market reference and itemized components", () => {
  const now = new Date("2026-12-26T00:00:00.000Z");
  const comps = compsFor({ scraped_at: now.toISOString() });
  const candidate = listing({ id: 1, current_price: 200, scraped_at: now.toISOString() });
  const state = {
    listings: [candidate, ...comps],
    filters: [],
    sellers: [],
    labels: [],
    trainingModel: {},
    config: { categoryMedians: {}, dealThreshold: 70, valuation: { mode: "enabled" } }
  };
  const [built] = buildListings(state, "", { includeFiltered: true });
  assert.ok(built.score.explanation.components.economics >= 0);
  assert.ok(built.score.explanation.components.confidence >= 0);
  assert.ok(built.score.explanation.components.market_confidence >= 0);
  assert.equal(built.score.explanation.market_reference.median, 320);
  assert.equal(built.score.explanation.market_reference.source, "market_median");
  assert.equal(built.score.explanation.market_reference.tier, "product");
  assert.ok(built.score.explanation.market_reference.confidence >= 50);
  assert.ok(built.score.explanation.breakdown.weights.price > 0);
  assert.match(built.score.explanation.summary, /economics \d+\/100/);
  assert.match(built.score.explanation.summary, /confidence \d+\/100/);

  const [unknown] = buildListings({
    ...state,
    listings: [listing({ id: 99, title: "Unique mystery gadget", current_price: 50, scraped_at: now.toISOString() })]
  }, "", { includeFiltered: true });
  assert.equal(unknown.score.price_score, 32);
  assert.equal(unknown.score.is_deal, false);
  assert.equal(unknown.score.explanation.market_reference.median, null);
  assert.match(unknown.score.explanation.summary, /no reliable market reference/);
  assert.ok(unknown.score.explanation.risk_flags.includes("no_reference_median"));
});

test("server alert gate blocks ineligible, risky, duplicate, and low-confidence listings", () => {
  const eligibleListing = {
    id: 7,
    current_price: 200,
    duplicate_count: 1,
    duplicate_role: "primary",
    market_insight: { risk_level: "low", risk_reasons: [] },
    classification: { is_filtered: false },
    score: {
      deal_score: 82,
      is_deal: true,
      confidence_score: 78,
      market_confidence_score: 74,
      risk_flags: [],
      valuation: {
        buying_eligible: true,
        resale: { eligible: true },
        risk_flags: []
      }
    }
  };
  const config = { valuation: { mode: "enabled" } };
  assert.equal(evaluateListingAlertGate(eligibleListing, config).allowed, true);
  assert.equal(evaluateListingAlertGate({ ...eligibleListing, score: { ...eligibleListing.score, is_deal: false } }, config).reason, "not_a_deal");
  assert.equal(evaluateListingAlertGate({
    ...eligibleListing,
    duplicate_count: 2,
    duplicate_role: "secondary"
  }, config).reason, "secondary_duplicate");
  assert.equal(evaluateListingAlertGate({
    ...eligibleListing,
    score: { ...eligibleListing.score, confidence_score: 40 }
  }, config).reason, "low_confidence");
  assert.equal(evaluateListingAlertGate({
    ...eligibleListing,
    score: { ...eligibleListing.score, valuation: { ...eligibleListing.score.valuation, risk_flags: ["accessory_or_upgrade_part"] } }
  }, config).reason, "critical_risk_flag");
  assert.equal(evaluateListingAlertGate({
    ...eligibleListing,
    market_insight: { risk_level: "high", risk_reasons: [] }
  }, config).reason, "high_risk");
  assert.equal(evaluateListingAlertGate({
    ...eligibleListing,
    score: { ...eligibleListing.score, valuation: { ...eligibleListing.score.valuation, buying_eligible: false, resale: { eligible: false } } }
  }, config).reason, "not_value_eligible");
  assert.equal(evaluateListingAlertGate(eligibleListing, config, { price_ceiling: 150 }).reason, "above_watch_ceiling");

  const payload = listingAlertPayload({ ...eligibleListing, title: "RTX 3070", market_insight: { risk_level: "low" } }, { type: "new_deal" });
  assert.equal(payload.is_deal, true);
  assert.equal(payload.confidence_score, 78);
  assert.equal(payload.market_confidence_score, 74);
  assert.equal(payload.duplicate_group_id, null);
  assert.deepEqual(payload.risk_flags, []);
  assert.match(payload.score_breakdown, /economics .*\/100, confidence .*\/100/);
});
