import { isBadImageUrl } from "./listingDataQuality.js";
import { inferPreciseCategory } from "./relevanceClassifier.js";
import {
  clampNumber,
  clampScore,
  compactFreshnessScore,
  conditionQualityScore,
  marketEvidenceConfidence,
  mentionsRequiredDeposit,
  normalizeCondition,
  sellerTrustScore,
  shrinkScore,
  smoothPriceScore,
  valuationEconomicsScore
} from "./scoringMath.js";

export const POST_TYPES = {
  WTS: "WTS",
  WTB: "WTB",
  WTF: "WTF",
  SPAM: "SPAM",
  BAD_PRICER: "BAD_PRICER",
  BAD_DEAL: "BAD_DEAL",
  LEARNED_SKIP: "LEARNED_SKIP",
  SELLER_BLOCKED: "SELLER_BLOCKED",
  UNKNOWN: "UNKNOWN"
};

const PLACEHOLDER_PRICES = new Set([0, 1, 8, 12, 88, 111, 123, 888, 8888, 9999, 12345, 99999]);
const WTB_SERVICE_PATTERN = /\b(?:wtb|want(?:ing)? to buy|looking to buy|looking for|lf\b|anyone selling|anyone got|we buy|i buy|buying all|buyback|buy back|cashout|trade[\s-]?in|sell(?:ing)? your|send me what you have|pm me if selling|dm me if selling|quote only|repair service|servicing|diagnostic|data recovery|installation service|upgrade service|cleaning service|custom build service|pm for quote)\b/i;
const LOOKING_FOR_PATTERN = /\b(?:searching for|does anyone have|can anyone recommend|recommend me|where to buy|where can i find)\b/i;
const OFF_PLATFORM_SPAM_PATTERN = /\b(?:telegram only|whatsapp only|wa only|paynow first|deposit first|reservation fee|reserve fee|contact me on telegram|contact me on whatsapp)\b/i;
const ACCESSORY_PATTERN = /\b(?:panel|front panel|side panel|glass panel|riser|vertical gpu kit|bracket|mount|cable|adapter|screws?|stand|tray|cover|dust filter|mesh kit|extension|sleeved cable|wood panel|tempered glass only|panel only|upgrade kit)\b/i;
const ACCESSORY_ONLY_PATTERN = /\b(?:panel|front panel|side panel|glass panel|wood panel|riser|vertical gpu kit|bracket|mount|cable|adapter|screws?|stand|tray|cover|dust filter|mesh kit|extension|sleeved cable|tempered glass|upgrade kit)\b.{0,80}\bonly\b|\bonly\b.{0,80}\b(?:panel|riser|bracket|mount|cable|adapter|cover|tray|kit)\b|\bnot\s+(?:the\s+)?full\s+(?:case|pc|build|set)\b/i;
const FULL_PRODUCT_PATTERN = /\b(?:full case|complete case|whole case|case included|full build|complete build|working pc|whole set)\b/i;
const BUNDLE_PATTERN = /\b(?:bundle|full build|whole set|all for|combo|assorted|mixed parts|parts lot|pc parts)\b/i;
const CORE_PART_PATTERN = /\b(?:gpu|graphics card|rtx|gtx|radeon|rx\s?\d{3,4}|cpu|processor|ryzen|core i[3579]|motherboard|mobo|ram|ddr[345]|ssd|nvme|psu|power supply|case|chassis|cooler|aio|fan)\b/i;
const NO_NEGO_PATTERN = /\b(?:no nego|no negotiation|fixed price|price fixed|firm price|firm|no lowball|lowballers ignored)\b/i;
const DAMAGED_PATTERN = /\b(?:repair|faulty|spoilt|not working|for parts|issue|defect|missing|cracked|broken)\b/i;
const PREORDER_PATTERN = /\b(?:preorder|pre-order|top up|trade only|swap only)\b/i;

export function classifyListing(listing, filters, sellerBlacklist, config) {
  const text = `${listing.title || ""} ${listing.description || ""}`.toLowerCase();
  const reasons = [];
  const blockedSeller = sellerBlacklist.find((seller) => seller.seller_id === listing.seller_id);

  if (blockedSeller) {
    reasons.push(`Blocked seller: ${blockedSeller.reason || blockedSeller.seller_name}`);
    return result(POST_TYPES.SELLER_BLOCKED, true, 100, reasons);
  }

  const phraseMatches = filters.filter((filter) => text.includes(filter.phrase.toLowerCase()));
  for (const match of phraseMatches) {
    reasons.push(`${match.phrase}: ${match.reason || match.type}`);
  }

  if (isWtbOrServiceListing(text, listing)) {
    reasons.push("WTB/buyback/service language");
    return result(POST_TYPES.WTB, true, 98, reasons);
  }

  if (LOOKING_FOR_PATTERN.test(text)) {
    reasons.push("Looking-for language");
    return result(POST_TYPES.WTF, true, 90, reasons);
  }

  if (OFF_PLATFORM_SPAM_PATTERN.test(text)) {
    reasons.push("Off-platform payment/contact spam pattern");
    return result(POST_TYPES.SPAM, true, 95, reasons);
  }

  const spamMatches = phraseMatches.filter((match) => match.type === "spam_keyword");
  if (spamMatches.length > 0 || hasSuspiciousShape(text, listing)) {
    if (hasSuspiciousShape(text, listing)) reasons.push("Suspicious text or seller pattern");
    return result(POST_TYPES.SPAM, true, Math.min(100, 70 + spamMatches.length * 10), reasons);
  }

  const badPricerReasons = getBadPricerReasons(listing, phraseMatches, config);
  if (badPricerReasons.length > 0) {
    return result(POST_TYPES.BAD_PRICER, true, Math.min(100, 65 + badPricerReasons.length * 10), [
      ...reasons,
      ...badPricerReasons
    ]);
  }

  if (!listing.current_price || listing.current_price <= 0) {
    return result(POST_TYPES.UNKNOWN, true, 50, ["Missing usable price"]);
  }

  return result(POST_TYPES.WTS, false, 0, reasons);
}

export function scoreDeal(listing, config = {}) {
  const price = Number(listing.current_price || 0);
  const reference = resolveMarketReference(listing, config);
  const median = reference.median;
  const marketConfidence = reference.confidence;
  const priceRatio = median > 0 && price > 0 ? price / median : null;
  const accessory = isAccessoryListing(listing);
  const bundle = isBundleListing(listing);
  const productImageScore = imageQualityScore(listing);
  const rawPriceScore = priceRatio ? smoothPriceScore(priceRatio) : null;
  let priceScore = 32;
  if (rawPriceScore !== null && marketConfidence > 0) {
    // Category configuration is only a coarse prior with no live evidence;
    // keep its price score close to neutral so it cannot inflate unknown markets.
    const shrinkFloor = reference.source === "category_config" ? 0.12 : 0.3;
    priceScore = shrinkScore(rawPriceScore, marketConfidence, 50, shrinkFloor);
  }
  if (accessory) priceScore = Math.min(priceScore, 62);
  if (bundle) priceScore = Math.min(priceScore, 72);
  if (price <= 15 && !bundle) priceScore = Math.min(priceScore, 55);
  priceScore = clampNumber(priceScore, 0, 100);

  const conditionScoreValue = conditionQualityScore(listing.condition);
  const sellerTrust = sellerTrustScore({
    rating: listing.seller_rating,
    reviewCount: firstFinite(listing.seller_review_count, listing.review_count, listing.seller_reviews, listing.reviews_count, listing.feedback_count),
    hasProfile: Boolean(listing.seller_url || listing.seller_id || listing.seller_name)
  });
  const sellerScore = sellerTrust.score;
  const ageHours = getListingAgeHours(listing);
  const ageScore = compactFreshnessScore(ageHours);
  const preference = Number(listing.training?.preference_score ?? 50);
  const preferenceScore = clampNumber(preference, 0, 100);
  const detailScore = getDetailScore(listing, productImageScore);
  const valuation = listing.valuation && typeof listing.valuation === "object"
    ? listing.valuation
    : listing.market_insight && typeof listing.market_insight === "object"
      ? listing.market_insight
      : null;
  const economics = valuationEconomicsScore({ price, valuation, marketConfidence });
  const economicsScore = economics.score;
  const confidence = computeConfidence(listing, { median, productImageScore, detailScore, marketConfidence });
  const riskPenalty = getDealPenalty(listing, { median, priceRatio, accessory, bundle, productImageScore, confidence, marketConfidence });
  const badDealPenalty = preferenceScore < 35 ? (35 - preferenceScore) * 0.75 : 0;

  const weights = {
    price: 0.38,
    condition: 0.1,
    seller: 0.08,
    age: 0.06,
    preference: 0.1,
    detail: 0.08,
    image: 0.06,
    economics: 0.14
  };
  const baseScore =
    priceScore * weights.price +
    conditionScoreValue * weights.condition +
    sellerScore * weights.seller +
    ageScore * weights.age +
    preferenceScore * weights.preference +
    detailScore * weights.detail +
    productImageScore * weights.image +
    economicsScore * weights.economics;
  const confidenceAdjustment = confidence >= 70 ? 2 : confidence >= 55 ? 0 : confidence >= 40 ? -4 : -9;
  const score = clampScore(baseScore + confidenceAdjustment - badDealPenalty - riskPenalty);
  const estimatedNegotiationPrice = estimateNegotiationPrice(listing, price, ageHours, median);
  const suspiciousLow = Boolean(median > 0 && priceRatio !== null && priceRatio < 0.4 && !bundle);
  const reliableMarket = median > 0 && marketConfidence >= 40;
  const isDeal = score >= Number(config.dealThreshold || 70) &&
    confidence >= 50 &&
    riskPenalty < 35 &&
    !accessory &&
    productImageScore >= 45 &&
    reliableMarket &&
    (!suspiciousLow || confidence >= 65);

  const riskFlags = scoreRiskFlags(listing, { accessory, bundle, productImageScore, confidence, median, priceRatio, marketConfidence, suspiciousLow });
  const reasons = buildDealReasons({
    reference,
    price,
    median,
    priceRatio,
    accessory,
    bundle,
    productImageScore,
    confidence,
    marketConfidence,
    economics,
    sellerReasons: sellerTrust.reasons,
    riskFlags
  });

  return {
    deal_score: score,
    is_deal: isDeal,
    price_score: Math.round(priceScore),
    seller_score: Math.round(sellerScore),
    age_score: Math.round(ageScore),
    preference_score: Math.round(preferenceScore),
    detail_score: Math.round(detailScore),
    image_score: Math.round(productImageScore),
    condition_score: Math.round(conditionScoreValue),
    economics_score: Math.round(economicsScore),
    confidence_score: Math.round(confidence),
    market_confidence_score: Math.round(marketConfidence),
    market_reference_median: median > 0 ? median : null,
    market_reference_source: reference.source,
    market_evidence_tier: reference.tier || "none",
    penalty: Math.round(badDealPenalty + riskPenalty),
    estimated_negotiation_price: estimatedNegotiationPrice,
    price_vs_median: median > 0 && price > 0 ? Math.round(((price - median) / median) * 100) : null,
    trend_direction: median > 0 && priceRatio !== null && priceRatio < 0.98 ? "down" : median > 0 && priceRatio !== null && priceRatio > 1.02 ? "up" : "flat",
    risk_flags: riskFlags,
    reasons,
    breakdown: {
      weights,
      components: {
        price: Math.round(priceScore),
        condition: Math.round(conditionScoreValue),
        seller: Math.round(sellerScore),
        age: Math.round(ageScore),
        preference: Math.round(preferenceScore),
        detail: Math.round(detailScore),
        image: Math.round(productImageScore),
        economics: Math.round(economicsScore)
      },
      base_score: Math.round(baseScore),
      confidence_adjustment: confidenceAdjustment,
      bad_deal_penalty: Math.round(badDealPenalty),
      risk_penalty: Math.round(riskPenalty),
      final_score: score
    }
  };
}

function resolveMarketReference(listing, config = {}) {
  const insight = listing.market_insight && typeof listing.market_insight === "object" ? listing.market_insight : null;
  const valuation = listing.valuation && typeof listing.valuation === "object"
    ? listing.valuation
    : insight;
  const positive = (value) => {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : 0;
  };
  const metadata = insight || valuation || null;
  let median = 0;
  let source = "none";
  let tier = "none";
  let sampleSize = 0;
  let sellerCount = 0;
  let oldestDays = null;
  let spreadRatio = null;
  let supported = false;

  if (positive(listing.market_median) > 0) {
    median = positive(listing.market_median);
    source = "market_median";
  } else if (positive(valuation?.asking_price_estimate) > 0) {
    median = positive(valuation.asking_price_estimate);
    source = "valuation";
  } else if (positive(listing.market_reference_median) > 0) {
    median = positive(listing.market_reference_median);
    source = "market_reference_median";
  } else {
    const context = listing.market_category_context;
    const contextObject = context && typeof context === "object" ? context : null;
    const contextMedian = positive(contextObject ? contextObject.median ?? contextObject.median_price ?? contextObject.price_median : context);
    if (contextMedian > 0) {
      median = contextMedian;
      source = "market_category_context";
      tier = "category";
      sampleSize = positiveFinite(firstFinite(contextObject?.sample_size, contextObject?.sampleSize)) ?? 3;
      sellerCount = positiveFinite(firstFinite(contextObject?.independent_seller_count, contextObject?.seller_count)) ?? 1;
      oldestDays = finiteNumber(firstFinite(contextObject?.oldest_comparable_days, contextObject?.oldestDays));
      spreadRatio = finiteNumber(firstFinite(contextObject?.spread_ratio, contextObject?.spreadRatio));
    } else {
      const rawKey = normalizeCategoryKey(listing.category || "general");
      const inferredKey = normalizeCategoryKey(inferPreciseCategory(listing, rawKey));
      // Use a configured category prior only for the matching precise or raw
      // category. A broad "electronics" fallback would misprice unrelated items.
      const configured = positive(config?.categoryMedians?.[inferredKey]) ||
        (inferredKey !== rawKey ? positive(config?.categoryMedians?.[rawKey]) : 0);
      if (configured > 0) {
        median = configured;
        source = "category_config";
        tier = "category";
        sampleSize = 2;
        sellerCount = 1;
      }
    }
  }

  if (median > 0) {
    const metaSample = positiveFinite(firstFinite(metadata?.comparable_count, metadata?.sample_size, metadata?.sampleSize));
    const metaSeller = positiveFinite(firstFinite(metadata?.independent_seller_count, metadata?.seller_count, metadata?.sellerCount));
    const metaOldest = finiteNumber(firstFinite(metadata?.oldest_comparable_days, metadata?.oldestDays));
    const metaSpread = finiteNumber(firstFinite(metadata?.spread_ratio, metadata?.spreadRatio));
    if (metaSample !== null) sampleSize = metaSample;
    if (metaSeller !== null) sellerCount = metaSeller;
    if (metaOldest !== null) oldestDays = metaOldest;
    if (metaSpread !== null) spreadRatio = metaSpread;
    if (spreadRatio === null && metadata?.comparable_range && median > 0) {
      const low = Number(metadata.comparable_range.low);
      const high = Number(metadata.comparable_range.high);
      if (Number.isFinite(low) && Number.isFinite(high) && high >= low) {
        spreadRatio = Math.max(0, (high - low) / (2 * median));
      }
    }
    supported = Boolean(metadata?.supported);
    const metadataTier = metadata?.comparable_tier || metadata?.tier;
    if (metadataTier && metadataTier !== "none") tier = metadataTier;
    else if (supported) tier = "product";
    else if (source === "market_category_context" || source === "category_config") tier = "category";
    else if (sampleSize > 0) tier = "cohort";
    else tier = source === "market_median" ? "product" : "cohort";

    if (source === "market_median") {
      if (!sampleSize) sampleSize = 5;
      if (!sellerCount) sellerCount = 3;
      if (!metadataTier && !supported && sampleSize === 5) tier = "product";
    } else if (source === "valuation") {
      if (!sampleSize) sampleSize = 4;
      if (!sellerCount) sellerCount = 2;
    } else if (source === "market_reference_median") {
      if (!tier || tier === "none") tier = "cohort";
      if (!sampleSize) sampleSize = 5;
      if (!sellerCount) sellerCount = 3;
    } else if (source === "market_category_context" || source === "category_config") {
      tier = "category";
    }
  }

  const evidence = median > 0
    ? marketEvidenceConfidence({ sampleSize, sellerCount, oldestDays, spreadRatio, tier, supported })
    : { score: 0, label: "none" };
  return {
    median,
    source,
    tier: tier || "none",
    sampleSize,
    sellerCount,
    oldestDays,
    spreadRatio,
    supported,
    confidence: evidence.score,
    confidence_label: evidence.label
  };
}

function getDetailScore(listing, productImageScore = imageQualityScore(listing)) {
  let score = 25;
  const descriptionLength = String(listing.description || "").trim().length;
  if (descriptionLength >= 220) score += 25;
  else if (descriptionLength >= 80) score += 18;
  else if (descriptionLength >= 25) score += 8;
  if (listing.location && listing.location !== "Carousel SG") score += 12;
  if (listing.seller_url) score += 8;
  else if (listing.seller_id || listing.seller_name) score += 5;
  if (productImageScore >= 70) score += 15;
  else if (productImageScore >= 45) score += 6;
  if (Array.isArray(listing.variations) && listing.variations.length > 0) score += 7;
  return Math.min(100, score);
}

function imageQualityScore(listing) {
  const images = Array.isArray(listing.image_urls)
    ? listing.image_urls
    : Array.isArray(listing.original_image_urls)
      ? listing.original_image_urls
      : [];
  if (images.length === 0) return 20;
  const productImages = images.filter((url) => !isBadImageUrl(url));
  if (productImages.length === 0) return 28;
  if (productImages.length >= 3) return 100;
  if (productImages.length === 2) return 86;
  return 72;
}

function getDealPenalty(listing, context = {}) {
  const text = `${listing.title || ""} ${listing.description || ""}`.toLowerCase();
  let penalty = 0;
  if (NO_NEGO_PATTERN.test(text)) penalty += 8;
  if (DAMAGED_PATTERN.test(text)) penalty += 18;
  if (mentionsRequiredDeposit(text) || PREORDER_PATTERN.test(text)) penalty += 12;
  if (WTB_SERVICE_PATTERN.test(text)) penalty += 30;
  if (OFF_PLATFORM_SPAM_PATTERN.test(text)) penalty += 30;
  if (PLACEHOLDER_PRICES.has(Number(listing.current_price || 0))) penalty += 20;
  if (context.accessory) penalty += 15;
  if (context.bundle) penalty += 7;
  if (context.productImageScore < 45) penalty += 16;
  if (context.confidence < 45) penalty += 14;
  if (context.median && context.priceRatio !== null && context.priceRatio < 0.35 && !context.bundle) penalty += 10;
  if (String(listing.description || "").trim().length < 25) penalty += 8;
  if (Number(listing.duplicate_count || 1) > 1) penalty += listing.duplicate_role === "secondary" ? 12 : 5;
  if (context.median && context.marketConfidence < 40) penalty += 6;
  return penalty;
}

function computeConfidence(listing, context = {}) {
  let score = 0;
  const price = Number(listing.current_price || 0);
  if (price > 0 && !PLACEHOLDER_PRICES.has(price)) score += 12;
  if (context.median) score += clampNumber(context.marketConfidence * 0.28, 0, 28);
  if (context.productImageScore >= 70) score += 16;
  else if (context.productImageScore >= 45) score += 9;
  const descriptionLength = String(listing.description || "").trim().length;
  if (descriptionLength >= 80) score += 14;
  else if (descriptionLength >= 25) score += 8;
  if (listing.location) score += 7;
  if (listing.seller_url || listing.seller_id || listing.seller_name || Number(listing.seller_rating || 0) > 0) score += 6;
  if (normalizeCondition(listing.condition) !== "unknown") score += 5;
  if (Array.isArray(listing.variations) && listing.variations.length > 0) score += 3;
  return clampScore(score);
}

function scoreRiskFlags(listing, context = {}) {
  const flags = [];
  if (context.accessory) flags.push("accessory_or_upgrade_part");
  if (context.bundle) flags.push("bundle_or_parts_lot");
  if (context.productImageScore < 45) flags.push("weak_or_profile_only_images");
  if (context.confidence < 50) flags.push("low_data_confidence");
  if (!context.median) flags.push("no_reference_median");
  else if (context.marketConfidence < 40) flags.push("low_market_confidence");
  if (context.median && context.priceRatio !== null && context.priceRatio < 0.35) flags.push("too_far_below_market_verify");
  if (String(listing.description || "").trim().length < 25) flags.push("thin_description");
  if (WTB_SERVICE_PATTERN.test(`${listing.title || ""} ${listing.description || ""}`)) flags.push("wtb_or_service_language");
  if (mentionsRequiredDeposit(`${listing.title || ""} ${listing.description || ""}`)) flags.push("deposit_requested");
  if (Number(listing.duplicate_count || 1) > 1) {
    flags.push(listing.duplicate_role === "secondary" ? "duplicate_repost" : "similar_listings_detected");
  }
  return flags;
}

function buildDealReasons(context = {}) {
  const reasons = [];
  if (!context.reference || !context.median) {
    reasons.push("No reliable market reference");
  } else {
    const delta = context.priceRatio !== null ? Math.round((context.priceRatio - 1) * 100) : 0;
    reasons.push(`${context.median ? `Market reference S$${Math.round(context.median)}` : "No market"} (${delta <= 0 ? `${Math.abs(delta)}% below` : `${delta}% above`}, confidence ${Math.round(context.marketConfidence)})`);
  }
  if (context.accessory) reasons.push("Accessory/upgrade part capped");
  if (context.bundle) reasons.push("Bundle/parts lot adjusted");
  if (context.productImageScore < 45) reasons.push("Weak or profile-only images");
  if (context.marketConfidence > 0 && context.marketConfidence < 40) reasons.push("Low market evidence confidence");
  reasons.push(...(context.economics?.reasons || []).slice(0, 2));
  if (context.confidence < 50) reasons.push(`Low data confidence (${Math.round(context.confidence)}/100)`);
  const criticalFlags = (context.riskFlags || []).filter((flag) => ["duplicate_repost", "deposit_requested", "too_far_below_market_verify", "wtb_or_service_language"].includes(flag));
  if (criticalFlags.length) reasons.push(`Risk flags: ${criticalFlags.slice(0, 3).join(", ")}`);
  if (context.sellerReasons?.length && !/unknown/i.test(String(context.sellerReasons[0] || ""))) {
    reasons.push(context.sellerReasons[0]);
  }
  return [...new Set(reasons)].slice(0, 8);
}

function estimateNegotiationPrice(listing, price, ageHours, median) {
  if (!(price > 0)) return 0;
  const text = `${listing.title || ""} ${listing.description || ""}`;
  const noNego = NO_NEGO_PATTERN.test(text);
  const ageFlexibility = 0.05 + 0.09 * (1 - Math.exp(-Math.max(0, ageHours) / 240));
  const aboveMarket = median > 0 && price > median ? 0.02 : 0;
  const discount = noNego ? Math.min(0.03, ageFlexibility * 0.3) : Math.min(0.16, ageFlexibility + aboveMarket);
  return Math.round(price * (1 - discount));
}

function firstFinite(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return null;
}

function normalizeCategoryKey(value) {
  return String(value || "general").trim().toLowerCase();
}

function positiveFinite(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function isAccessoryListing(listing) {
  const text = `${listing.title || ""} ${listing.description || ""}`;
  if (!ACCESSORY_PATTERN.test(text)) return false;
  if (ACCESSORY_ONLY_PATTERN.test(text)) return true;
  if (FULL_PRODUCT_PATTERN.test(text)) return false;
  return /\b(?:riser|vertical gpu kit|bracket|mount|cable|adapter|screws?|dust filter|mesh kit|extension|sleeved cable|upgrade kit|front panel|side panel|glass panel|wood panel|tempered glass)\b/i.test(text);
}

function isBundleListing(listing) {
  const text = `${listing.title || ""} ${listing.description || ""}`;
  return BUNDLE_PATTERN.test(text) && CORE_PART_PATTERN.test(text);
}

function getListingAgeHours(listing) {
  if (listing.listed_age_minutes !== null && listing.listed_age_minutes !== undefined) return Number(listing.listed_age_minutes) / 60;
  if (listing.listed_at) return Math.max(0, (Date.now() - new Date(listing.listed_at).getTime()) / 3600000);
  return Number(listing.days_listed || 0) * 24;
}

function getBadPricerReasons(listing, phraseMatches, config) {
  if (!config.badPricer?.enabled) return [];

  const reasons = [];
  const badPhrases = phraseMatches.filter((match) => match.type === "bad_pricer");
  for (const match of badPhrases) {
    reasons.push(`Bad pricer phrase: ${match.phrase}`);
  }

  if (config.badPricer.baitPrices.includes(Number(listing.current_price))) {
    reasons.push(`Bait or placeholder price: $${listing.current_price}`);
  }

  return reasons;
}

function isWtbOrServiceListing(text, listing) {
  const title = String(listing?.title || "").toLowerCase();
  if (/^(?:wtb|lf|looking for|buying|we buy|i buy)\b/i.test(title)) return true;
  return WTB_SERVICE_PATTERN.test(text);
}

function hasSuspiciousShape(text, listing) {
  const repeatedPunctuation = (text.match(/[!?]{2,}/g) || []).length > 3;
  const hasUrl = /https?:\/\/|www\.|bitly|bit\.ly/i.test(text);
  const letters = text.match(/[a-z]/gi) || [];
  const caps = text.match(/[A-Z]/g) || [];
  const excessiveCaps = letters.length > 20 && caps.length / letters.length > 0.6;
  const brandNewNoRating = Number(listing.seller_rating) === 0 && Number(listing.days_listed) <= 1;
  return hasUrl || repeatedPunctuation || excessiveCaps || (brandNewNoRating && (hasUrl || repeatedPunctuation || excessiveCaps));
}

function result(postType, isFiltered, spamScore, reasons) {
  return {
    post_type: postType,
    is_filtered: isFiltered,
    spam_score: spamScore,
    reasons: [...new Set(reasons)]
  };
}
