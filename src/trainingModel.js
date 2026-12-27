import { extractModelFamilies, labelTrainingEffect, normalizeRefinedRating } from "./relevanceClassifier.js";
import { applyScopedDuplicateInfo } from "./duplicateGroups.js";
import { getDuplicateOverrides } from "./batchFeatures.js";

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "this",
  "that",
  "you",
  "your",
  "from",
  "sell",
  "selling",
  "carousell",
  "singapore"
]);

export function trainModel(listings, labels) {
  const groupedListings = applyScopedDuplicateInfo(listings, { overrides: getDuplicateOverrides() });
  const model = trainModelCore(groupedListings, labels);
  const listingById = new Map(groupedListings.map((listing) => [Number(listing.id), listing]));
  const groups = new Map();
  for (const label of labels) {
    if (!labelTrainingEffect(label.refined_rating || label.user_rating || label.rating).polarity) continue;
    const listing = listingById.get(Number(label.listing_id));
    if (!listing) continue;
    const group = String(listing.duplicate_group_id || listing.carousell_id || listing.id);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(label);
  }
  const groupKeys = [...groups.keys()].sort();
  const heldoutGroups = new Set(groupKeys.filter((_, index) => index % 5 === 0));
  const heldout = groupKeys.filter((group) => heldoutGroups.has(group)).flatMap((group) => groups.get(group));
  if (heldout.length < 5 || groupKeys.length < 10) return { ...model, held_out_quality: { status: "insufficient_evidence", sample_count: heldout.length } };
  const trainingLabels = labels.filter((label) => {
    const listing = listingById.get(Number(label.listing_id));
    const group = String(listing?.duplicate_group_id || listing?.carousell_id || listing?.id || "");
    return !heldoutGroups.has(group);
  });
  const heldoutModel = trainModelCore(groupedListings, trainingLabels);
  let correct = 0;
  let truePositive = 0;
  let predictedPositive = 0;
  let actualPositive = 0;
  for (const label of heldout) {
    const listing = listingById.get(Number(label.listing_id));
    if (!listing) continue;
    const actual = labelTrainingEffect(label.refined_rating || label.user_rating || label.rating).polarity > 0;
    const predicted = predictPreference(listing, heldoutModel).preference_score >= 50;
    if (actual === predicted) correct += 1;
    if (actual) actualPositive += 1;
    if (predicted) predictedPositive += 1;
    if (actual && predicted) truePositive += 1;
  }
  const count = heldout.length;
  return { ...model, held_out_quality: {
    status: "preference_evaluated", target: "user_preference", sample_count: count, accuracy: Number((correct / count).toFixed(3)),
    precision: predictedPositive ? Number((truePositive / predictedPositive).toFixed(3)) : null,
    recall: actualPositive ? Number((truePositive / actualPositive).toFixed(3)) : null,
    grouping: "duplicate_groups"
  } };
}

function trainModelCore(listings, labels) {
  const listingById = new Map(listings.map((listing) => [Number(listing.id), listing]));
  const tokenStats = {};
  const sellerStats = {};
  const categoryStats = {};
  const modelStats = {};
  const issueStats = {};
  const priceFeedback = {};
  const labelCounts = {};
  const dealStats = {
    bad_deal_count: 0,
    duplicate_count: 0,
    accessory_count: 0,
    wrong_category_count: 0,
    irrelevant_count: 0,
    wtb_service_count: 0
  };
  let positive = 0;
  let negative = 0;
  let neutral = 0;
  let alertAccepted = 0;
  let alertDismissed = 0;

  for (const label of labels) {
    const listing = listingById.get(Number(label.listing_id));
    if (!listing) continue;

    const userRating = normalizeRefinedRating(label.refined_rating || label.user_rating || label.rating);
    const effect = labelTrainingEffect(userRating);
    labelCounts[userRating] = (labelCounts[userRating] || 0) + 1;
    if (userRating === "overpriced" || userRating === "bad_deal") {
      const ratio = Number(label.price_snapshot) > 0 && Number(label.valuation_snapshot?.asking_price_estimate) > 0
        ? Number(label.price_snapshot) / Number(label.valuation_snapshot.asking_price_estimate) : null;
      const keys = label.product_snapshot?.product_keys || [];
      if (ratio >= 0.8 && keys.length && label.valuation_snapshot?.supported !== false) for (const key of keys) {
        priceFeedback[key] ||= { count: 0, ratios: [] };
        priceFeedback[key].count += 1;
        priceFeedback[key].ratios.push(ratio);
      }
      if (userRating === "overpriced") {
        neutral += 1;
        continue;
      }
    }
    if (!effect.polarity) {
      neutral += 1;
      continue;
    }

    if (effect.polarity > 0) positive += 1;
    if (effect.polarity < 0) negative += 1;
    if (["great_deal", "good_deal", "fair_deal", "bought", "not_spam"].includes(userRating)) alertAccepted += 1;
    if (["bad_deal", "overpriced", "accessory_only", "wrong_category", "irrelevant", "wtb_service", "spam", "bad_pricer"].includes(userRating)) alertDismissed += 1;
    if (userRating === "bad_deal" || userRating === "overpriced") dealStats.bad_deal_count += 1;
    if (userRating === "duplicate_listing") dealStats.duplicate_count += 1;
    if (userRating === "accessory_only") dealStats.accessory_count += 1;
    if (userRating === "wrong_category") dealStats.wrong_category_count += 1;
    if (userRating === "irrelevant") dealStats.irrelevant_count += 1;
    if (userRating === "wtb_service") dealStats.wtb_service_count += 1;

    const weight = Math.max(0.2, Number(effect.strength || 1));
    for (const token of tokenizeListing(listing)) {
      tokenStats[token] ||= { good: 0, bad: 0 };
      if (effect.polarity > 0) tokenStats[token].good += weight;
      if (effect.polarity < 0) tokenStats[token].bad += weight;
    }

    const category = listing.category || "general";
    categoryStats[category] ||= { good: 0, bad: 0 };
    if (effect.polarity > 0) categoryStats[category].good += weight;
    if (effect.polarity < 0) categoryStats[category].bad += weight;

    for (const family of extractModelFamilies(listing)) {
      modelStats[family] ||= { good: 0, bad: 0 };
      if (effect.polarity > 0) modelStats[family].good += weight;
      if (effect.polarity < 0) modelStats[family].bad += weight;
    }

    for (const flag of label.relevance_flags || label.issue_flags || []) {
      issueStats[flag] ||= { good: 0, bad: 0 };
      if (effect.polarity > 0) issueStats[flag].good += weight;
      if (effect.polarity < 0) issueStats[flag].bad += weight;
    }

    sellerStats[listing.seller_id] ||= { good: 0, bad: 0 };
    if (effect.polarity > 0) sellerStats[listing.seller_id].good += weight;
    if (effect.polarity < 0) sellerStats[listing.seller_id].bad += weight;
  }

  return {
    version: 3,
    trained_at: new Date().toISOString(),
    example_count: positive + negative,
    positive_count: positive,
    negative_count: negative,
    neutral_count: neutral,
    label_counts: labelCounts,
    ...dealStats,
    token_weights: calculateTokenWeights(tokenStats),
    seller_weights: calculateSellerWeights(sellerStats),
    category_weights: calculateTokenWeights(categoryStats),
    model_weights: calculateTokenWeights(modelStats),
    issue_weights: calculateTokenWeights(issueStats),
    price_feedback: Object.fromEntries(Object.entries(priceFeedback).map(([key, value]) => [key, { count: value.count, mean_price_ratio: Number((value.ratios.reduce((a, b) => a + b, 0) / value.ratios.length).toFixed(3)) }])),
    latest_feedback_at: labels.reduce((latest, label) => !latest || String(label.timestamp || "") > latest ? label.timestamp : latest, null),
    seller_stats: sellerStats,
    category_stats: categoryStats,
    model_stats: modelStats,
    issue_stats: issueStats,
    alert_feedback: buildAlertFeedback(alertAccepted, alertDismissed)
  };
}

export function predictPreference(listing, model) {
  if (!model || !model.example_count) {
    return {
      preference_score: 50,
      confidence: 0,
      reasons: ["No training data yet"]
    };
  }

  const reasons = [];
  const seen = tokenizeListing(listing);
  const tokenMatches = [];
  for (const token of seen) {
    const weight = model.token_weights?.[token];
    if (weight) tokenMatches.push({ token, weight });
  }
  tokenMatches.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
  const topTokens = tokenMatches.slice(0, 10);
  const tokenSum = topTokens.reduce((sum, item) => sum + item.weight, 0);
  const tokenContribution = boundedContribution(tokenSum / Math.sqrt(Math.max(1, Math.min(topTokens.length, 8))), 16);
  for (const item of topTokens.slice(0, 3)) {
    if (Math.abs(item.weight) >= 6) reasons.push(`${item.token} ${item.weight > 0 ? "+" : ""}${Math.round(item.weight)}`);
  }

  let learned = tokenContribution;

  const categoryWeight = model.category_weights?.[listing.category];
  if (categoryWeight) {
    learned += boundedContribution(categoryWeight * 0.8, 8);
    reasons.push(`category ${categoryWeight > 0 ? "+" : ""}${Math.round(categoryWeight)}`);
  }

  let familySum = 0;
  for (const family of extractModelFamilies(listing)) {
    const weight = model.model_weights?.[family];
    if (!weight) continue;
    familySum += weight * 1.1;
    reasons.push(`model ${family} ${weight > 0 ? "+" : ""}${Math.round(weight)}`);
  }
  if (familySum) learned += boundedContribution(familySum, 14);

  const relevanceFlags = listing.relevance_flags || listing.relevance_analysis?.flags || listing.quality_flags || [];
  let issueSum = 0;
  for (const flag of relevanceFlags) {
    const weight = model.issue_weights?.[flag];
    if (!weight) continue;
    issueSum += weight * 1.2;
    if (Math.abs(weight) >= 5) reasons.push(`${flag} ${weight > 0 ? "+" : ""}${Math.round(weight)}`);
  }
  if (issueSum) learned += boundedContribution(issueSum, 16);

  const sellerWeight = model.seller_weights?.[listing.seller_id];
  if (sellerWeight) {
    learned += boundedContribution(sellerWeight, 8);
    reasons.push(`seller ${sellerWeight > 0 ? "+" : ""}${Math.round(sellerWeight)}`);
  }

  // Shrink learned signals toward neutral while the model has little evidence,
  // rather than letting a handful of labels swing every listing to an extreme.
  const reliability = 0.55 + 0.45 * Math.min(1, Number(model.example_count || 0) / 20);
  let score = 50 + learned * reliability;

  const relevanceScore = Number(listing.relevance_score ?? listing.relevance_analysis?.score ?? 70);
  if (relevanceScore < 45) {
    score -= 18;
    reasons.push(`relevance ${relevanceScore}/100`);
  } else if (relevanceScore >= 85) {
    score += 5;
  }

  return {
    preference_score: Math.max(0, Math.min(100, Math.round(score))),
    confidence: Math.min(1, model.example_count / 30),
    reliability: Number(reliability.toFixed(3)),
    reasons: reasons.slice(0, 7)
  };
}

function boundedContribution(value, cap) {
  const number = Number(value);
  if (!Number.isFinite(number) || number === 0) return 0;
  return cap * Math.tanh(number / cap);
}

function buildAlertFeedback(accepted, dismissed) {
  const total = accepted + dismissed;
  const dismissedRatio = total ? dismissed / total : 0;
  const minPreference = total < 6 ? 30 : dismissedRatio >= 0.6 ? 52 : dismissedRatio >= 0.35 ? 42 : 32;
  return {
    total,
    accepted,
    dismissed,
    accepted_ratio: total ? Number((accepted / total).toFixed(3)) : null,
    min_preference: minPreference
  };
}

export function labelPolarity(rating) {
  const effect = labelTrainingEffect(normalizeRefinedRating(rating));
  if (effect.polarity > 0) return "positive";
  if (effect.polarity < 0) return "negative";
  return "neutral";
}

export function applyTrainingOverrides(classification, label, prediction, model) {
  const rating = String(label?.user_rating || "");
  const polarity = labelPolarity(rating);
  if (polarity === "positive") {
    return { ...classification, post_type: "WTS", is_filtered: false, spam_score: 0, reasons: ["User trained as good", ...classification.reasons] };
  }
  if (rating === "spam" || rating === "bad_pricer") {
    return { ...classification, post_type: rating === "spam" ? "SPAM" : "BAD_PRICER", is_filtered: true, spam_score: 100, reasons: [`User trained as ${rating.replace("_", " ")}`, ...classification.reasons] };
  }
  if (rating === "bad_deal") {
    return { ...classification, post_type: "BAD_DEAL", is_filtered: false, spam_score: 0, reasons: ["User trained as bad deal", ...classification.reasons] };
  }
  if (rating === "skip") {
    return { ...classification, post_type: "LEARNED_SKIP", is_filtered: true, spam_score: Math.max(classification.spam_score, 75), reasons: ["User trained as skip", ...classification.reasons] };
  }
  if (!classification.is_filtered && model?.example_count >= 5 && prediction.preference_score <= 18 && prediction.confidence >= 0.25) {
    return { ...classification, post_type: "LEARNED_SKIP", is_filtered: true, spam_score: 70, reasons: [`Learned low preference (${prediction.preference_score}/100)`, ...prediction.reasons, ...classification.reasons] };
  }
  return classification;
}

function tokenizeListing(listing) {
  const variationText = Array.isArray(listing.variations) ? listing.variations.map((item) => `${item.name} ${item.value}`).join(" ") : "";
  const flagText = Array.isArray(listing.relevance_flags) ? listing.relevance_flags.join(" ") : "";
  const text = `${listing.title || ""} ${listing.description || ""} ${listing.category || ""} ${variationText} ${flagText}`.toLowerCase();
  const tokens = text.match(/[a-z0-9]{3,}/g) || [];
  return [...new Set(tokens.filter((token) => !STOP_WORDS.has(token)).slice(0, 120))];
}

function calculateTokenWeights(stats, { priorCount = 3, scale = 36, minAbs = 3 } = {}) {
  const weights = {};
  for (const [token, counts] of Object.entries(stats)) {
    const total = counts.good + counts.bad;
    if (total < 0.5) continue;
    // Beta-style smoothing toward a neutral 50% prior keeps one or two labels
    // from producing extreme token weights while still preserving their sign.
    const posterior = (counts.good + priorCount * 0.5) / (total + priorCount);
    const weight = (posterior - 0.5) * scale;
    if (Math.abs(weight) >= minAbs) weights[token] = Math.round(weight);
  }
  return weights;
}

function calculateSellerWeights(stats) {
  const weights = {};
  for (const [sellerId, counts] of Object.entries(stats)) {
    const total = counts.good + counts.bad;
    if (total < 0.5) continue;
    const posterior = (counts.good + 1) / (total + 2);
    weights[sellerId] = Math.round((posterior - 0.5) * 26);
  }
  return weights;
}
