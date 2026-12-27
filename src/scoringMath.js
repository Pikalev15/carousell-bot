const CONDITION_SCORES = {
  new: 100,
  like_new: 88,
  good: 64,
  fair: 30,
  unknown: 48
};

export function clampNumber(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.max(min, Math.min(max, number));
}

export function clampScore(value, min = 0, max = 100) {
  return Math.round(clampNumber(value, min, max));
}

export function normalizeCondition(value) {
  const text = String(value || "unknown").toLowerCase().replace(/[_-]+/g, " ").trim();
  if (!text || text === "unknown") return "unknown";
  if (/^(?:brand )?new$|^sealed$|^bnib$|^misb$/.test(text)) return "new";
  if (/^like new$|^lightly used$|^mint$|^excellent$/.test(text)) return "like_new";
  if (/^good$|^used$|^very good$|^gently used$/.test(text)) return "good";
  if (/^fair$|^well used$|^heavily used$|^poor$|^damaged$|^for parts$/.test(text)) return "fair";
  return "unknown";
}

export function conditionQualityScore(condition) {
  return CONDITION_SCORES[normalizeCondition(condition)] ?? CONDITION_SCORES.unknown;
}

// Continuous, monotonic price attractiveness score. 1.0 maps to neutral 50,
// cheaper prices rise smoothly toward 100, and over-market prices decay.
export function smoothPriceScore(priceRatio) {
  const ratio = Number(priceRatio);
  if (!Number.isFinite(ratio) || ratio <= 0) return null;
  if (ratio <= 1) {
    return clampNumber(50 + 64 * Math.pow(1 - ratio, 0.65), 0, 100);
  }
  return clampNumber(50 - 52 * Math.pow(ratio - 1, 0.8), 0, 100);
}

export function marketEvidenceConfidence({
  sampleSize = 0,
  sellerCount = null,
  oldestDays = null,
  spreadRatio = null,
  tier = "product",
  supported = false
} = {}) {
  const samples = Math.max(0, Number(sampleSize) || 0);
  if (!samples) {
    return { score: 0, label: "none" };
  }
  const sampleFactor = 1 - Math.exp(-samples / 3);
  const sellers = sellerCount === null || sellerCount === undefined
    ? Math.max(1, Math.min(samples, 2))
    : Math.max(0, Number(sellerCount) || 0);
  const sellerFactor = sellers > 0 ? 1 - Math.exp(-sellers / 1.5) : 0.25;
  const age = oldestDays === null || oldestDays === undefined || oldestDays === ""
    ? null
    : Number(oldestDays);
  const ageFactor = !Number.isFinite(age) ? 0.85 : age <= 7 ? 1 : age <= 14 ? 0.9 : age <= 30 ? 0.72 : 0.45;
  const spread = spreadRatio === null || spreadRatio === undefined || spreadRatio === ""
    ? null
    : Number(spreadRatio);
  const spreadFactor = !Number.isFinite(spread)
    ? 0.85
    : spread <= 0.25
      ? 1
      : spread <= 0.5
        ? 0.88
        : spread <= 0.9
          ? 0.7
          : spread <= 1.5
            ? 0.52
            : 0.35;
  const tierFactor = tier === "product"
    ? 1
    : tier === "cohort"
      ? 0.82
      : tier === "category"
        ? 0.55
        : tier === "config"
          ? 0.5
          : 0;
  const supportFactor = supported ? 1 : 0.82;
  const score = clampScore(sampleFactor * sellerFactor * ageFactor * spreadFactor * tierFactor * supportFactor * 100);
  return {
    score,
    label: score >= 70 ? "high" : score >= 45 ? "medium" : score > 0 ? "low" : "none"
  };
}

export function shrinkScore(score, confidence, neutral = 50, floor = 0.35) {
  const reliability = clampNumber(confidence, 0, 100) / 100;
  const weight = floor + (1 - floor) * reliability;
  return clampNumber(neutral + (Number(score) - neutral) * weight, 0, 100);
}

export function compactFreshnessScore(ageHours) {
  if (ageHours === null || ageHours === undefined || ageHours === "" || !Number.isFinite(Number(ageHours))) return 55;
  const hours = Math.max(0, Number(ageHours));
  return clampScore(8 + 92 * Math.exp(-hours / 96), 8, 100);
}

export function sellerTrustScore({ rating = 0, reviewCount = null, hasProfile = false } = {}) {
  const numericRating = Number(rating || 0);
  const reviews = reviewCount === null || reviewCount === undefined || reviewCount === ""
    ? null
    : Number(reviewCount);
  const reasons = [];
  if (!(numericRating > 0)) {
    if (reviews !== null && Number.isFinite(reviews) && reviews >= 10) {
      reasons.push("Seller has review history but no rating");
      return { score: 52, reasons, effective_rating: 0, review_count: reviews };
    }
    reasons.push("Seller trust unknown");
    return { score: hasProfile ? 40 : 32, reasons, effective_rating: 0, review_count: reviews };
  }

  // Bayesian shrinkage keeps a single review from swinging trust to an extreme.
  const evidenceCount = reviews === null || !Number.isFinite(reviews) ? 6 : Math.max(0, Math.min(reviews, 1000));
  const priorRating = 4.0;
  const priorCount = 5;
  const shrunk = (numericRating * evidenceCount + priorRating * priorCount) / (evidenceCount + priorCount);
  let score = clampScore(((shrunk - 3.0) / 2.0) * 100);

  if (numericRating >= 4.8) reasons.push("Highly rated seller");
  else if (numericRating >= 4.3) reasons.push("Good seller rating");
  else if (numericRating < 4) reasons.push("Seller rating is weak");
  else reasons.push("Seller rating is average");

  if (reviews !== null && Number.isFinite(reviews)) {
    if (reviews >= 10) {
      reasons.push("Seller has review history");
      score = Math.min(100, score + 4);
    } else if (reviews <= 2) {
      reasons.push("Limited seller review history");
      score = Math.max(12, score - 6);
    }
  }

  return {
    score: clampScore(score),
    reasons,
    effective_rating: Number(shrunk.toFixed(2)),
    review_count: reviews
  };
}

export function valuationEconomicsScore({ price = 0, valuation = null, marketConfidence = 0 } = {}) {
  if (!valuation || typeof valuation !== "object") {
    return { score: 50, reasons: [], eligible: false };
  }
  const numericPrice = Number(price || 0);
  const estimate = Number(valuation.asking_price_estimate || 0);
  if (!(numericPrice > 0) || !(estimate > 0)) {
    return { score: valuation.supported ? 45 : 40, reasons: [], eligible: false };
  }

  const savings = Number.isFinite(Number(valuation.buying_savings_ratio))
    ? Number(valuation.buying_savings_ratio)
    : (estimate - numericPrice) / estimate;
  const required = Math.max(0.05, Number(valuation.required_savings_ratio) || 0.15);
  const discount = savings >= 0
    ? clampNumber(55 + 110 * savings, 0, 100)
    : clampNumber(50 + 120 * savings, 0, 100);
  const resale = valuation.resale || {};
  const returnValue = Number(resale.return_on_total_cost);
  const profitValue = Number(resale.estimated_profit);
  const buyingEligible = Boolean(valuation.buying_eligible);
  const resaleEligible = Boolean(resale.eligible);
  const supported = Boolean(valuation.supported);
  let score = discount;

  if (buyingEligible) {
    score = Math.max(clampNumber(score, 0, 100), 74) + 6;
  } else if (resaleEligible) {
    score = Math.max(clampNumber(score, 0, 100), 70) + 4;
  } else if (Number.isFinite(returnValue) || Number.isFinite(profitValue)) {
    if (Number.isFinite(returnValue)) {
      score += returnValue >= 0 ? Math.min(8, returnValue * 28) : Math.max(-18, returnValue * 45);
    }
    if (Number.isFinite(profitValue) && profitValue < 0) score -= 8;
  }
  if (!supported) {
    score = shrinkScore(score, Math.min(60, Number(marketConfidence) || 0), 45, 0.25);
  }
  if (Array.isArray(valuation.risk_flags) && valuation.risk_flags.length > 0) {
    score -= 20;
  }
  score = clampNumber(score, 0, 100);

  const reasons = [];
  if (savings !== 0) {
    const direction = savings > 0 ? "below" : "above";
    reasons.push(`${Math.abs(Math.round(savings * 100))}% ${direction} reference median (needs ${Math.round(required * 100)}%)`);
  }
  if (buyingEligible) reasons.push("Passes buying savings threshold");
  else if (resaleEligible) reasons.push("Passes resale profit threshold");
  if (resaleEligible && Number.isFinite(profitValue)) reasons.push(`Estimated resale profit S$${Math.round(profitValue).toLocaleString("en-SG")}`);

  return { score: clampScore(score), reasons, eligible: buyingEligible || resaleEligible };
}

export function mentionsRequiredDeposit(text = "") {
  const raw = String(text || "").toLowerCase();
  if (!/\bdeposit\b/.test(raw)) return false;
  const scrubbed = raw
    .replace(/\b(?:no|without|zero|not?\s+any)\s+(?:\w+\s+){0,2}deposit\b/g, " ")
    .replace(/\b(?:don'?t|doesn'?t|no\s+need(?:\s+for)?|not\s+needing)\s+(?:\w+\s+){0,2}deposit\b/g, " ")
    .replace(/\bdeposit\s+(?:not\s+(?:required|needed)|waived|free|optional)\b/g, " ");
  return /\bdeposit\b/.test(scrubbed);
}

export function quantile(sortedOrUnsorted, q) {
  if (!Array.isArray(sortedOrUnsorted) || sortedOrUnsorted.length === 0) return null;
  const values = [...sortedOrUnsorted].map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!values.length) return null;
  return quantileSorted(values, q);
}

export function quantileSorted(sortedValues, q) {
  if (!Array.isArray(sortedValues) || sortedValues.length === 0) return null;
  const values = sortedValues.map(Number).filter(Number.isFinite);
  if (!values.length) return null;
  if (values.length === 1) return values[0];
  const position = (values.length - 1) * clampNumber(q, 0, 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return values[lower];
  return values[lower] + (values[upper] - values[lower]) * (position - lower);
}

export function medianValue(values = []) {
  return quantile(values, 0.5);
}

export function spreadRatioForValues(values = []) {
  const clean = (Array.isArray(values) ? values : []).map(Number).filter((value) => Number.isFinite(value) && value > 0);
  if (clean.length < 2) return 0;
  const median = medianValue(clean);
  if (!median) return 0;
  if (clean.length >= 4) {
    const p25 = quantile(clean, 0.25);
    const p75 = quantile(clean, 0.75);
    return Number(Math.max(0, (p75 - p25) / median).toFixed(2));
  }
  return Number(Math.max(0, (Math.max(...clean) - Math.min(...clean)) / median).toFixed(2));
}

export function spreadRatioForSortedValues(sortedValues = []) {
  const values = (Array.isArray(sortedValues) ? sortedValues : []).map(Number).filter((value) => Number.isFinite(value) && value > 0);
  if (values.length < 2) return 0;
  const median = quantileSorted(values, 0.5);
  if (!median) return 0;
  if (values.length >= 4) {
    const p25 = quantileSorted(values, 0.25);
    const p75 = quantileSorted(values, 0.75);
    return Number(Math.max(0, (p75 - p25) / median).toFixed(2));
  }
  return Number(Math.max(0, (values[values.length - 1] - values[0]) / median).toFixed(2));
}
