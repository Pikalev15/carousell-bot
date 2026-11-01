import { analyzeListingRelevance, normalizeRefinedRating, REFINED_RATINGS } from "./relevanceClassifier.js";
import { trainModel } from "./trainingModel.js";
import { valueListing, productKeys } from "./valuation.js";
import { applyScopedDuplicateInfo } from "./duplicateGroups.js";
import { getDuplicateOverrides } from "./batchFeatures.js";
import { readJson, writeJson } from "./store.js";

export { REFINED_RATINGS };

let labelMutationQueue = Promise.resolve();
let coalescedRetrain = null;

export function saveRefinedListingLabel(listingId, rating, body = {}) {
  const mutation = labelMutationQueue.then(() => saveRefinedListingLabelNow(listingId, rating, body));
  labelMutationQueue = mutation.then(() => undefined, () => undefined);
  return mutation.then(async (label) => ({ ...label, model_summary: summarizeModel(await requestCoalescedRetrain()) }));
}

async function saveRefinedListingLabelNow(listingId, rating, body = {}) {
  const refinedRating = normalizeRefinedRating(rating);
  if (!Number(listingId) || !refinedRating || refinedRating === "unmarked") {
    if (refinedRating === "unmarked") return removeListingLabel(Number(listingId));
    throw new Error("listing_id and valid refined rating are required");
  }

  const [rawListings, labels] = await Promise.all([readJson("listings"), readJson("labels")]);
  const listings = applyScopedDuplicateInfo(rawListings, { overrides: getDuplicateOverrides() });
  const listing = listings.find((item) => Number(item.id) === Number(listingId));
  if (!listing) throw new Error("Listing not found");

  const relevance = analyzeListingRelevance(listing, body.query || body.search_query || "");
  const nextLabel = {
    listing_id: Number(listingId),
    user_rating: legacyRatingFor(refinedRating),
    refined_rating: refinedRating,
    asked_price: body.asked_price === undefined || body.asked_price === "" ? Number(listing.current_price || 0) : Number(body.asked_price || 0),
    negotiated_price: body.negotiated_price === undefined || body.negotiated_price === "" ? null : Number(body.negotiated_price || 0),
    target_category: String(body.target_category || relevance.category || listing.category || "").trim(),
    relevance_score: Number(body.relevance_score ?? relevance.score),
    relevance_type: body.relevance_type || relevance.type,
    relevance_flags: normalizeStringList(body.relevance_flags || body.issue_flags || relevance.flags),
    feedback_type: refinedRating === "overpriced" ? "price" : ["irrelevant", "wrong_category", "wtb_service", "spam"].includes(refinedRating) ? "relevance_or_spam" : "preference",
    product_snapshot: { title: listing.title || "", category: listing.category || "", product_keys: productKeys(listing), condition: listing.condition || "unknown", seller_id: listing.seller_id || null },
    valuation_snapshot: valueListing(listing, listings),
    valuation_observed_at: new Date().toISOString(),
    price_snapshot: Number(listing.current_price || 0),
    search_query: String(body.search_query || body.query || "").trim().slice(0, 200),
    search_intent: String(body.search_intent || "any").trim().slice(0, 40),
    notes: String(body.notes || "").slice(0, 500),
    timestamp: new Date().toISOString()
  };

  const index = labels.findIndex((label) => Number(label.listing_id) === Number(listingId));
  if (index >= 0) labels[index] = nextLabel;
  else labels.push(nextLabel);
  await writeJson("labels", labels);
  return nextLabel;
}

export async function retrainRefinedModel() {
  const [listings, labels] = await Promise.all([readJson("listings"), readJson("labels")]);
  const model = trainModel(listings, labels);
  await writeJson("trainingModel", model);
  return model;
}

function legacyRatingFor(refinedRating) {
  if (["great_deal", "good_deal", "fair_deal"].includes(refinedRating)) return "good";
  if (refinedRating === "bought") return "bought";
  if (refinedRating === "not_spam") return "not_spam";
  if (["bad_deal", "overpriced"].includes(refinedRating)) return "bad_deal";
  if (refinedRating === "spam") return "spam";
  if (refinedRating === "bad_pricer") return "bad_pricer";
  return "skip";
}

async function removeListingLabel(listingId) {
  const labels = await readJson("labels");
  const next = labels.filter((label) => Number(label.listing_id) !== Number(listingId));
  await writeJson("labels", next);
  return { listing_id: Number(listingId), user_rating: "unmarked", refined_rating: "unmarked", removed: labels.length - next.length };
}

function requestCoalescedRetrain() {
  if (coalescedRetrain) return coalescedRetrain.promise;
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  const timer = setTimeout(async () => {
    try { resolve(await retrainRefinedModel()); }
    catch (error) { reject(error); }
    finally { if (coalescedRetrain?.promise === promise) coalescedRetrain = null; }
  }, 20);
  coalescedRetrain = { promise, timer };
  return promise;
}

function summarizeModel(model = {}) {
  return {
    version: model.version || 0,
    example_count: model.example_count || 0,
    positive_count: model.positive_count || 0,
    negative_count: model.negative_count || 0,
    label_counts: model.label_counts || {},
    trained_at: model.trained_at || null,
    held_out_quality: model.held_out_quality || { status: "insufficient_evidence", sample_count: 0 }
  };
}

function normalizeStringList(value) {
  if (Array.isArray(value)) return [...new Set(value.map((item) => String(item || "").trim()).filter(Boolean))];
  return [...new Set(String(value || "").split(/[\n,]/).map((item) => item.trim()).filter(Boolean))];
}
