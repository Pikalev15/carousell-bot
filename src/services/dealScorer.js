import { buildDuplicateIndex, duplicateInfoForListing } from "./duplicateDetector.js";
import { buildValuationIndex } from "../valuation.js";
import { scoreListingRisk } from "./riskScorer.js";
import { applyScopedDuplicateInfo } from "../duplicateGroups.js";
import { classifyListing } from "../filterEngine.js";
import { getDuplicateOverrides } from "../batchFeatures.js";
import { analyzeListingRelevance } from "../relevanceClassifier.js";
import { applyTrainingOverrides, predictPreference } from "../trainingModel.js";
import { isBadImageUrl } from "../listingDataQuality.js";
import {
  clampNumber,
  clampScore,
  compactFreshnessScore,
  sellerTrustScore,
  shrinkScore,
  smoothPriceScore,
  valuationEconomicsScore
} from "../scoringMath.js";

const DEFAULT_MAX_PER_SEARCH = 5;
const DEFAULT_MIN_FINAL_SCORE = 50;
const DEFAULT_RECENT_HOURS = 24;
const PLACEHOLDER_PRICES = new Set([0, 1, 8, 12, 88, 111, 123, 888, 8888, 9999, 12345, 99999]);
const STOP_WORDS = new Set(["and", "for", "the", "with", "new", "used", "buy", "sell", "search"]);

export function buildTopDealsBySearch({ listings = [], searches = [], filters = [], labels = [], config = {}, now = new Date(), options = {} } = {}) {
  const enabledSearches = searches.filter((search) => search?.active !== false);
  const maxPerSearch = Number(options.maxPerSearch || DEFAULT_MAX_PER_SEARCH);
  const minScore = Number(options.minScore || config.digest?.minScore || DEFAULT_MIN_FINAL_SCORE);
  const groupedListings = applyScopedDuplicateInfo(listings, { overrides: getDuplicateOverrides() });
  const recentListings = groupedListings.filter((listing) => isRecentListing(listing, now, options.recentHours || DEFAULT_RECENT_HOURS));
  const duplicateIndex = buildDuplicateIndex(groupedListings);
  const valuations = buildValuationIndex(groupedListings, { resaleCosts: config.valuation?.resaleCosts ?? 10, minProfit: config.valuation?.minProfit ?? 30, minReturn: config.valuation?.minReturn ?? 0.15, now, priceFeedback: config.trainingModel?.price_feedback || {} });
  const labelsByListing = new Map(labels.map((label) => [Number(label.listing_id), label]));

  return enabledSearches
    .map((search) => {
      const scored = recentListings
        .filter((listing) => matchesSearch(listing, search))
        .map((listing) => scoreListingForSearch(listing, search, { filters, config, now, duplicateIndex, valuationIndex: valuations, label: labelsByListing.get(Number(listing.id)) }))
        .filter((deal) => deal.finalScore >= minScore && deal.riskLevel !== "high" && !deal.classificationFiltered
          && !deal.valuation.risk_flags.length && (deal.valuation.buying_eligible || deal.valuation.resale.eligible));
      return {
        search,
        deals: dedupeScoredDeals(scored)
          .sort((a, b) => b.finalScore - a.finalScore || b.dealScore - a.dealScore || listingTime(b.listing) - listingTime(a.listing))
          .slice(0, maxPerSearch)
      };
    })
    .filter((section) => section.deals.length > 0);
}

export function scoreListingForSearch(listing, search, { filters = [], config = {}, now = new Date(), duplicateIndex = null, valuationIndex = null, allListings = [listing], label = null } = {}) {
  const valuation = (valuationIndex || buildValuationIndex(allListings, { now })).forListing(listing);
  const price = Number(listing.current_price || 0);
  const estimate = Number(valuation.asking_price_estimate || 0);
  const marketConfidence = Number(valuation.confidence_score || 0);
  const market = {
    category: String(listing.category || "general").toLowerCase(),
    median: estimate > 0 ? estimate : 0,
    supported: Boolean(valuation.supported),
    confidenceScore: marketConfidence,
    tier: valuation.comparable_tier || "none",
    spreadRatio: valuation.spread_ratio ?? null,
    sampleSize: valuation.comparable_count,
    priceDeltaPercent: estimate > 0 && price > 0 ? Math.round(((price - estimate) / estimate) * 100) : null,
    priceRatio: estimate > 0 && price > 0 ? price / estimate : null
  };
  const duplicate = duplicateInfoForListing(listing, duplicateIndex);
  const priceResult = priceDealScore(listing, search, market);
  const keyword = keywordScore(listing, search);
  const freshness = freshnessScore(listing, now);
  const seller = sellerScoreForListing(listing);
  const duplicateDeal = duplicateDealScore(duplicate);
  const completeness = completenessScore(listing);
  const economics = valuationEconomicsScore({ price, valuation, marketConfidence });

  const dealScore = clampScore(
    priceResult.score * 0.34 +
      economics.score * 0.16 +
      keyword.score * 0.18 +
      freshness.score * 0.1 +
      seller.score * 0.06 +
      duplicateDeal.score * 0.06 +
      completeness.score * 0.1
  );
  const riskMarket = valuation.supported
    ? market
    : { ...market, median: 0, priceRatio: null, priceDeltaPercent: null };
  const risk = scoreListingRisk(listing, { market: riskMarket, duplicate, filters, now });
  const relevance = analyzeListingRelevance(listing, search?.query || "");
  const enrichedListing = { ...listing, relevance_analysis: relevance, relevance_score: relevance.score, relevance_flags: relevance.flags };
  const prediction = predictPreference(enrichedListing, config.trainingModel || {});
  const classification = applyTrainingOverrides(classifyListing(enrichedListing, filters, config.sellers || [], config), label, prediction, config.trainingModel || {});
  const classificationFiltered = classification.is_filtered;
  if (classificationFiltered) {
    valuation.risk_flags.push("classification_filtered");
    valuation.buying_eligible = false;
    valuation.resale.eligible = false;
  }
  if (risk.riskLevel === "high") {
    valuation.risk_flags.push("high_listing_risk");
    valuation.buying_eligible = false;
    valuation.resale.eligible = false;
  }
  const finalScore = clampScore(dealScore - risk.riskScore);
  const confidenceScore = clampScore(
    (valuation.supported ? Math.min(1, marketConfidence / 100) * 55 : market.confidenceScore >= 40 ? market.confidenceScore * 0.35 : 0) +
    completeness.score * 0.25 +
    keyword.score * 0.1 +
    seller.score * 0.1
  );
  const dealReasons = [
    ...priceResult.reasons,
    ...economics.reasons.slice(0, 1),
    ...keyword.reasons,
    ...freshness.reasons,
    ...seller.reasons,
    ...duplicateDeal.reasons,
    ...completeness.reasons
  ].filter(Boolean);

  return {
    listing,
    search,
    dealScore,
    riskScore: risk.riskScore,
    finalScore,
    score: finalScore,
    confidenceScore,
    riskLevel: risk.riskLevel,
    classificationFiltered,
    classification,
    preference: prediction,
    dealReasons,
    riskReasons: risk.riskReasons,
    reasons: [...dealReasons.slice(0, 4), ...risk.riskReasons.slice(0, 3)],
    components: {
      price: Math.round(priceResult.score),
      economics: Math.round(economics.score),
      keyword: Math.round(keyword.score),
      freshness: Math.round(freshness.score),
      seller: Math.round(seller.score),
      duplicate: Math.round(duplicateDeal.score),
      completeness: Math.round(completeness.score),
      risk: risk.riskScore,
      confidence: confidenceScore
    },
    market,
    valuation,
    duplicate,
    price
  };
}

export function isRecentListing(listing, now = new Date(), hours = DEFAULT_RECENT_HOURS) {
  return getScrapedAgeHours(listing, now) <= Number(hours || DEFAULT_RECENT_HOURS);
}

function priceDealScore(listing, search, market) {
  const price = Number(listing.current_price || 0);
  if (PLACEHOLDER_PRICES.has(price) || price <= 0) return { score: 0, reasons: ["Placeholder or missing price"] };

  const ceiling = Number(search?.price_ceiling || 0);
  const reasons = [];
  let ceilingScore = null;
  if (ceiling > 0) {
    if (price > ceiling) return { score: 18, reasons: [`Above watched-search ceiling S$${ceiling.toLocaleString("en-SG")}`] };
    const ratio = price / ceiling;
    ceilingScore = clampScore(96 - ratio * 26);
    reasons.push(`Within watched-search ceiling: S$${price.toLocaleString("en-SG")} of S$${ceiling.toLocaleString("en-SG")}`);
  }

  let marketScore = null;
  if (market.median > 0 && market.priceRatio) {
    const raw = smoothPriceScore(market.priceRatio);
    const confidence = clampNumber(market.confidenceScore || (market.supported ? 75 : 45), 0, 100);
    marketScore = clampScore(shrinkScore(raw, confidence, 50, 0.3));
    const delta = market.priceDeltaPercent;
    if (delta !== null && delta !== undefined) {
      reasons.push(delta <= 0 ? `${Math.abs(delta)}% below market median` : `${delta}% above market median`);
    } else {
      reasons.push("Market median comparison available");
    }
  }

  if (ceilingScore !== null && marketScore !== null) {
    const confidenceWeight = clampNumber((market.confidenceScore || 45) / 100, 0.3, 0.75);
    return {
      score: clampScore(marketScore * confidenceWeight + ceilingScore * (1 - confidenceWeight)),
      reasons,
      ceilingScore,
      marketScore
    };
  }
  if (ceilingScore !== null) return { score: ceilingScore, reasons, ceilingScore };
  if (marketScore !== null) return { score: marketScore, reasons, marketScore };
  return { score: 24, reasons: ["No market median available"] };
}

function keywordScore(listing, search) {
  const tokens = searchTokens(search);
  if (tokens.length === 0) return { score: 55, reasons: ["No search keywords configured"] };
  const text = listingText(listing);
  const words = new Set(tokenize(text));
  const normalizedText = ` ${tokenize(text).join(" ")} `;
  const query = tokenize(String(search?.query || "")).join(" ");
  const exactQuery = query && normalizedText.includes(` ${query} `);
  const hits = tokens.filter((token) => words.has(token));
  const ratio = hits.length / tokens.length;

  if (exactQuery) return { score: 100, reasons: ["Exact keyword match"] };
  if (hits.length === tokens.length) return { score: 88, reasons: ["Matched all search keywords"] };
  if (hits.length > 0) return { score: clampScore(36 + ratio * 44), reasons: [`Matched keywords: ${hits.slice(0, 4).join(", ")}`] };
  return { score: 12, reasons: ["Weak keyword match"] };
}

function freshnessScore(listing, now = new Date()) {
  const scrapedAge = getScrapedAgeHours(listing, now);
  const scrapedFreshness = compactFreshnessScore(scrapedAge);
  const listedAge = getListedAgeHours(listing, now);
  if (listedAge === null) {
    return {
      score: scrapedFreshness,
      reasons: [scrapedFreshness >= 80 ? "Recently scraped" : "Scraped earlier in digest window"]
    };
  }
  const listedFreshness = compactFreshnessScore(listedAge);
  const score = clampScore(scrapedFreshness * 0.8 + listedFreshness * 0.2);
  const reasons = [];
  if (scrapedFreshness >= 80) reasons.push("Recently scraped");
  if (listedAge <= 24) reasons.push("Recently listed");
  if (!reasons.length) reasons.push("Older listing in digest window");
  return { score, reasons };
}

function sellerScoreForListing(listing) {
  const reviewCount = firstNumber(listing.seller_review_count, listing.review_count, listing.seller_reviews, listing.reviews_count, listing.feedback_count);
  return sellerTrustScore({
    rating: listing.seller_rating,
    reviewCount,
    hasProfile: Boolean(listing.seller_url || listing.seller_id || listing.seller_name)
  });
}

function duplicateDealScore(duplicate) {
  if (duplicate.count <= 1) return { score: 100, reasons: [] };
  if (duplicate.role === "secondary") return { score: 34, reasons: ["Duplicate/repost penalty"] };
  return { score: 72, reasons: ["Similar listings detected"] };
}

function completenessScore(listing) {
  let score = 25;
  const reasons = [];
  const descriptionLength = String(listing.description || "").replace(/\s+/g, " ").trim().length;

  if (descriptionLength >= 160) {
    score += 28;
    reasons.push("Detailed description");
  } else if (descriptionLength >= 45) {
    score += 18;
    reasons.push("Usable description");
  }
  if (hasListingImages(listing)) {
    score += 24;
    reasons.push("Has listing images");
  }
  if (listing.location) score += 12;
  if (listing.seller_url || listing.seller_name || listing.seller_id) score += 11;
  return { score: clampScore(score), reasons };
}

function matchesSearch(listing, search) {
  const tokens = searchTokens(search);
  if (tokens.length === 0) return true;
  const words = new Set(tokenize(listingText(listing)));
  return tokens.some((token) => words.has(token));
}

function searchTokens(search) {
  const values = Array.isArray(search?.terms) && search.terms.length ? search.terms : [search?.query, search?.category];
  return [
    ...new Set(
      values
        .flatMap((value) => String(value || "").toLowerCase().split(/[^a-z0-9]+/))
        .map((token) => token.trim())
        .filter((token) => token.length > 1 && !STOP_WORDS.has(token))
    )
  ];
}

function dedupeScoredDeals(deals) {
  const best = new Map();
  for (const deal of deals) {
    const key = deal.duplicate?.key || deal.listing.carousell_id || deal.listing.id;
    const current = best.get(key);
    if (!current || deal.finalScore > current.finalScore) best.set(key, deal);
  }
  return [...best.values()];
}

function getScrapedAgeHours(listing, now) {
  const timestamp = listing.scraped_at || listing.details_scraped_at || listing.listed_at;
  if (!timestamp) return 9999;
  const time = new Date(timestamp).getTime();
  if (!Number.isFinite(time)) return 9999;
  return Math.max(0, (new Date(now).getTime() - time) / 3600000);
}

function getListedAgeHours(listing, now) {
  if (listing.listed_age_minutes !== null && listing.listed_age_minutes !== undefined) {
    const minutes = Number(listing.listed_age_minutes);
    return Number.isFinite(minutes) ? Math.max(0, minutes / 60) : null;
  }
  if (!listing.listed_at) return null;
  const time = new Date(listing.listed_at).getTime();
  if (!Number.isFinite(time)) return null;
  return Math.max(0, (new Date(now).getTime() - time) / 3600000);
}

function listingTime(listing) {
  return new Date(listing.scraped_at || listing.listed_at || listing.details_scraped_at || 0).getTime() || 0;
}

function listingText(listing) {
  return `${listing.title || ""} ${listing.description || ""} ${listing.category || ""} ${listing.condition || ""}`.toLowerCase();
}

function tokenize(text) {
  return String(text || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function hasListingImages(listing) {
  return [
    ...(Array.isArray(listing.image_urls) ? listing.image_urls : []),
    ...(Array.isArray(listing.original_image_urls) ? listing.original_image_urls : []),
    listing.primary_image,
    listing.thumbnail_url
  ].some((url) => url && !isBadImageUrl(url));
}

function firstNumber(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return null;
}
