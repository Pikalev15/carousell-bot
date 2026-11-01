const PLACEHOLDERS = new Set([0, 1, 8, 12, 88, 111, 123, 888, 8888, 9999, 12345, 99999]);
const SERVICE = /\b(?:wtb|looking for|want to buy|repair service|servicing|for parts|accessory only|panel only|cable only|bundle|parts lot|mixed parts)\b/i;
const SALE_TYPES = new Set(["wts", "sell", "selling", "sale", "for sale"]);

export function valueListing(listing, listings = [], options = {}) {
  return buildValuationIndex(listings, options).forListing(listing);
}

export function buildValuationIndex(listings = [], options = {}) {
  const { now = new Date(), maxAgeDays = 30, resaleCosts = 10, minProfit = 30, minReturn = 0.15, priceFeedback = {} } = options;
  const buckets = new Map();
  for (const comp of listings || []) {
    const price = Number(comp.current_price || 0);
    const seller = sellerIdentity(comp);
    const date = comparableDate(comp);
    if (!seller || PLACEHOLDERS.has(price) || price <= 0 || !isCompatibleSale(comp) || conditionClass(comp.condition) === "unknown") continue;
    if (!Number.isFinite(date) || date <= 0 || new Date(now).getTime() - date > maxAgeDays * 86400000) continue;
    for (const key of productKeys(comp)) {
      const bucketKey = `${key}|${conditionClass(comp.condition)}`;
      if (!buckets.has(bucketKey)) buckets.set(bucketKey, new Map());
      const groups = buckets.get(bucketKey);
      const group = String(comp.duplicate_group_id || `${seller}:${normalize(comp.title)}`);
      const existing = groups.get(group);
      if (!existing || date > existing.date) groups.set(group, { group, seller, price, date });
    }
  }
  const prepared = new Map([...buckets].map(([key, groups]) => {
    const entries = [...groups.values()];
    const byPrice = [...entries].sort((a, b) => a.price - b.price);
    const sellerPrices = new Map();
    const sellerEntries = new Map();
    const byGroup = new Map();
    for (const entry of entries) {
      if (!sellerPrices.has(entry.seller)) sellerPrices.set(entry.seller, []);
      sellerPrices.get(entry.seller).push(entry.price);
      if (!sellerEntries.has(entry.seller)) sellerEntries.set(entry.seller, []);
      sellerEntries.get(entry.seller).push(entry);
      byGroup.set(entry.group, entry);
    }
    for (const prices of sellerPrices.values()) prices.sort((a, b) => a - b);
    const oldestBySeller = [];
    const secondOldestBySeller = new Map();
    for (const [seller, sellerGroupEntries] of sellerEntries) {
      sellerGroupEntries.sort((a, b) => a.date - b.date);
      oldestBySeller.push({ seller, group: sellerGroupEntries[0].group, date: sellerGroupEntries[0].date });
      if (sellerGroupEntries[1]) secondOldestBySeller.set(seller, sellerGroupEntries[1]);
    }
    oldestBySeller.sort((a, b) => a.date - b.date);
    return [key, { entries, byPrice, sellerPrices, byGroup,
      oldestBySeller, secondOldestBySeller }];
  }));
  return { forListing: (listing) => valuationFromIndex(listing, prepared, { now, resaleCosts, minProfit, minReturn, priceFeedback }) };
}

function valuationFromIndex(listing, buckets, { now, resaleCosts, minProfit, minReturn, priceFeedback }) {
  const keys = productKeys(listing);
  const current = Number(listing.current_price || 0);
  const condition = conditionClass(listing.condition);
  const bucket = keys.map((key) => buckets.get(`${key}|${condition}`)).find(Boolean) || { entries: [], byPrice: [], sellerPrices: new Map(), byGroup: new Map(), oldestBySeller: [], secondOldestBySeller: new Map() };
  const ownSeller = sellerIdentity(listing);
  const ownGroup = String(listing.duplicate_group_id || `${ownSeller}:${normalize(listing.title)}`);
  const sellerEntries = bucket.sellerPrices.get(ownSeller) || [];
  const ownGroupEntry = bucket.byGroup.get(ownGroup);
  const excludesGroupSeparately = ownGroupEntry && ownGroupEntry.seller !== ownSeller;
  const count = bucket.entries.length - sellerEntries.length - (excludesGroupSeparately ? 1 : 0);
  const sellerCount = bucket.sellerPrices.size - (sellerEntries.length ? 1 : 0)
    - (excludesGroupSeparately && bucket.sellerPrices.get(ownGroupEntry.seller)?.length === 1 ? 1 : 0);
  const kthPrice = (target) => {
    let low = 0; let high = bucket.byPrice.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const price = bucket.byPrice[mid].price;
      const available = countAtMost(bucket.byPrice, price) - countAtMost(sellerEntries, price)
        - (excludesGroupSeparately && ownGroupEntry.price <= price ? 1 : 0);
      if (available > target) high = mid; else low = mid + 1;
    }
    return bucket.byPrice[low]?.price ?? null;
  };
  const median = count ? count % 2 ? kthPrice(Math.floor(count / 2)) : (kthPrice(count / 2 - 1) + kthPrice(count / 2)) / 2 : null;
  const low = count ? kthPrice(0) : null;
  const high = count ? kthPrice(count - 1) : null;
  const oldestDate = oldestExternalDate(bucket, ownSeller, ownGroup);
  const supported = count >= 5 && sellerCount >= 3;
  const detail = String(listing.description || "").trim().length >= 25 && Boolean(listing.condition && listing.condition !== "unknown");
  const candidatePriceValid = current > 0 && Number.isFinite(current) && !PLACEHOLDERS.has(current);
  const riskFlags = [];
  if (!detail) riskFlags.push("insufficient_details");
  if (!candidatePriceValid) riskFlags.push("invalid_or_placeholder_price");
  if (!isCompatibleSale(listing)) riskFlags.push("service_or_incompatible_bundle");
  const savingRatio = median && candidatePriceValid ? (median - current) / median : null;
  const feedback = keys.map((key) => priceFeedback?.[key]).find((item) => Number(item?.count) >= 3) || null;
  const feedbackRatio = Number(feedback?.mean_price_ratio || 0);
  const learnedSavings = feedbackRatio >= 1 ? 1 - 1 / feedbackRatio : feedbackRatio > 0 ? 1 - feedbackRatio + 0.15 : 0.15;
  const requiredSavingsRatio = Number(Math.max(0.15, Math.min(0.35, learnedSavings)).toFixed(3));
  const safeCandidate = detail && candidatePriceValid && riskFlags.length === 0 && condition !== "unknown";
  const buyingEligible = supported && safeCandidate && savingRatio >= requiredSavingsRatio;
  const resaleEstimate = median ? Math.round(median * 0.9) : null;
  const totalCost = current + Number(resaleCosts);
  const resaleProfit = resaleEstimate === null || !candidatePriceValid ? null : Math.round(resaleEstimate - totalCost);
  const resaleReturn = resaleProfit === null || totalCost <= 0 ? null : resaleProfit / totalCost;
  return {
    asking_price_estimate: median,
    comparable_range: count ? { low, high } : null,
    comparable_count: count,
    independent_seller_count: sellerCount,
    oldest_comparable_days: count && oldestDate ? Math.max(0, Math.floor((new Date(now).getTime() - oldestDate) / 86400000)) : null,
    confidence: supported ? "high" : count ? "low" : "none",
    supported,
    buying_eligible: buyingEligible,
    buying_savings_ratio: savingRatio,
    required_savings_ratio: requiredSavingsRatio,
    price_feedback_count: Number(feedback?.count || 0),
    risk_flags: riskFlags,
    resale: { estimated_asking_price: resaleEstimate, costs: Number(resaleCosts), estimated_profit: resaleProfit, return_on_total_cost: resaleReturn,
      eligible: supported && safeCandidate && resaleProfit >= minProfit && resaleReturn >= minReturn }
  };
}

export function productKeys(listing = {}) {
  const variations = Array.isArray(listing.variations) ? listing.variations : [];
  const title = `${listing.title || ""} ${variations.map((v) => `${v.name || ""} ${v.value || ""}`).join(" ")}`.toLowerCase()
    .replace(/(\d+(?:\.\d+)?)\s*(?:gb|g\b)/g, "$1gb").replace(/(\d+(?:\.\d+)?)\s*(?:tb|t\b)/g, "$1tb")
    .replace(/\b\d+(?:\.\d+)?(?:gb|tb)\s*(?:ram|memory)\b/g, " ");
  const rawText = title.replace(/[^a-z0-9.]+/g, " ").replace(/\s+/g, " ").trim();
  const text = title.replace(/\b\d+(?:\.\d+)?(?:gb|tb)\s*(?:ram|memory)\b/g, " ")
    .replace(/iphone(?=\d)/g, "iphone ")
    .replace(/\b(rtx|gtx)(\d{4})/g, "$1 $2 ")
    .replace(/\btisuper(?=\d|\b)/g, "ti super ")
    .replace(/\bti(?=\d)/g, "ti ")
    .replace(/\bsuper(?=\d)/g, "super ")
    .replace(/(pro|max|plus|mini|air)(?=\d)/g, "$1 ")
    .replace(/(\d)(pro|max|plus|mini|air|ultra|fe|xl|ti|xtx|xt|super|x3d|kf|k|f)(?=\d|\b)/g, "$1 $2")
    .replace(/[^a-z0-9.]+/g, " ").replace(/\s+/g, " ").trim();
  const tokens = text.split(" ");
  let model = "";
  let family = "";
  if (/\biphone\b/.test(text)) {
    family = "iphone";
    const match = text.match(/\biphone\s*(\d{1,2})(?:\s*(pro|max|plus|mini|air))?(?:\s*(max))?/);
    if (!match) return [];
    model = `${match[1]}-${[match[2], match[3]].filter(Boolean).join("-")}`;
  } else if (/\b(?:rtx|gtx)\b/.test(text)) {
    family = text.match(/\b(rtx|gtx)\b/)[1];
    const match = text.match(/\b(?:rtx|gtx)\s*(\d{4})\b/);
    if (!match) return [];
    const suffix = /\bti\s+super\b/.test(text) ? "ti-super" : /\bsuper\b/.test(text) ? "super" : /\bti\b/.test(text) ? "ti" : "base";
    const memory = materialCapacities(text);
    if (memory.length !== 1) return [];
    model = `${match[1]}-${suffix}-${memory[0]}`;
  } else if (/\brx\s*\d{4}\b/.test(text)) {
    family = "radeon";
    const match = text.match(/\brx\s*(\d{4})(?:\s*(xtx|xt))?\b/);
    const memory = materialCapacities(text);
    if (!match || memory.length !== 1) return [];
    model = `${match[1]}-${match[2] || "base"}-${memory[0]}`;
  } else if (/\bpixel\s*\d/.test(text)) {
    family = "pixel"; model = text.match(/\bpixel\s*(\d{1,2})(?:\s*(pro)(?:\s*(xl))?|\s*(xl|a))?/)[0].replace(/\s+/g, "-");
  } else if (/\b(?:galaxy\s*)?s\s*\d{1,2}\b/.test(text)) {
    family = "galaxy-s"; model = text.match(/\bs\s*(\d{1,2})(?:\s*(ultra|plus|fe))?/)[0].replace(/\s+/g, "-");
  } else if (/\bryzen\s*[3579]\s*\d{4,5}/.test(text)) {
    family = "ryzen"; model = text.match(/\bryzen\s*([3579])\s*(\d{4,5})\s*(x3d|x|g)?/)[0].replace(/\s+/g, "-");
  } else if (/\b(?:core\s*)?i\s*[3579]-?\d{4,5}/.test(text)) {
    family = "intel-core"; model = text.match(/\b(?:core\s*)?i\s*([3579])-?(\d{4,5})\s*(kf|k|f)?/)[0].replace(/\s+/g, "-");
  } else if (/\bddr[45]\b/.test(rawText)) {
    family = "ram";
    const type = rawText.match(/\bddr[45]\b/)[0];
    const capacity = rawText.match(/\b(\d+(?:\.\d+)?)(gb|tb)\b/);
    const speed = rawText.match(/\b(\d{4,5})\s*mhz\b/);
    if (!capacity || !speed) return [];
    model = `${type}-${normalizeCapacity(capacity[0])}-${speed[1]}mhz`;
  } else return [];

  const capacities = materialCapacities(text);
  if (["iphone", "pixel", "galaxy-s"].includes(family)) {
    if (capacities.length !== 1) return [];
    model += `-${capacities[0]}`;
  }
  return [`${family}:${model}`];
}

function normalizeCapacity(value) { return String(value).replace(/\.0(?=(?:gb|tb)$)/, "").replace(/tb$/, "000gb"); }
function materialCapacities(text) { return [...new Set((text.match(/\b\d+(?:\.\d+)?(?:gb|tb)\b/g) || []).map(normalizeCapacity))]; }
function comparableDate(listing) { return new Date(listing.listed_at || listing.scraped_at || listing.details_scraped_at || 0).getTime(); }
function conditionClass(value) {
  const text = String(value || "unknown").toLowerCase().replace(/[_-]+/g, " ").trim();
  if (/^(?:brand )?new$|^sealed$/.test(text)) return "new";
  if (/^like new$/.test(text)) return "used";
  return /fair|poor|damaged|well used/.test(text) ? "worn" : /good|used|lightly used/.test(text) ? "used" : "unknown";
}
function normalize(value) { return String(value || "general").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }
function sellerIdentity(item) { return String(item.seller_id || item.seller_name || "").trim().toLowerCase(); }
function isCompatibleSale(listing = {}) {
  const text = `${listing.title || ""} ${listing.description || ""}`;
  const explicitType = String(listing.sale_type || listing.post_type || listing.classification?.post_type || "").trim().toLowerCase().replaceAll("_", " ");
  if (listing.classification?.is_filtered || SERVICE.test(text)) return false;
  return !explicitType || SALE_TYPES.has(explicitType);
}
function oldestExternalDate(bucket, ownSeller, ownGroup) {
  const first = bucket.oldestBySeller.find((item) => item.seller !== ownSeller);
  if (!first) return null;
  if (first.group !== ownGroup) return first.date;
  const secondFromSameSeller = bucket.secondOldestBySeller.get(first.seller);
  const nextSeller = bucket.oldestBySeller.find((item) => item.seller !== ownSeller && item.seller !== first.seller);
  if (!secondFromSameSeller) return nextSeller?.date ?? null;
  if (!nextSeller) return secondFromSameSeller.date;
  return Math.min(secondFromSameSeller.date, nextSeller.date);
}
function countAtMost(sorted, value) {
  let low = 0; let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const current = typeof sorted[mid] === "number" ? sorted[mid] : sorted[mid].price;
    if (current <= value) low = mid + 1; else high = mid;
  }
  return low;
}
