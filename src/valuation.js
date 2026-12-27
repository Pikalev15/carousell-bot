import { inferPreciseCategory } from "./relevanceClassifier.js";
import { marketEvidenceConfidence, spreadRatioForSortedValues } from "./scoringMath.js";

const PLACEHOLDERS = new Set([0, 1, 8, 12, 88, 111, 123, 888, 8888, 9999, 12345, 99999]);
const SERVICE = /\b(?:wtb|looking for|want to buy|repair service|servicing|for parts|accessory only|panel only|cable only|bundle|parts lot|mixed parts)\b/i;
const ACCESSORY_PRODUCT = /\b(?:front panel|side panel|glass panel|wood panel|panel only|riser|vertical gpu kit|bracket|mount|adapter|cable|screws?|dust filter|mesh kit|cover|tray|extension|upgrade kit|tempered glass)\b/i;
const ACCESSORY_ONLY = /\b(?:only|not\s+(?:the\s+)?full|add-?on|accessor(?:y|ies))\b/i;
const FULL_CASE_PATTERN = /\b(?:full case|complete case|whole case|case included|not\s+(?:the\s+)?full)\b/i;
const FULL_PC_DETECTION = /\b(?:gaming\s*pc|custom\s*pc|desktop\s*pc|pre-?built(?:\s*pc)?|full\s*(?:pc|build)|complete\s*build|gaming\s*desktop|pc\s*build|workstation|mini\s*itx\s*pc|itx\s*pc)\b/i;
const FULL_PC_FALLBACK = /\b(?:pc|desktop|computer|rig)\b/i;
const LAPTOP_EXCLUSION = /\b(?:laptop|notebook|macbook|thinkpad|chromebook)\b/i;
const SALE_TYPES = new Set(["wts", "sell", "selling", "sale", "for sale"]);

const BRANDS = [
  ["western digital", "wd"], ["western digital", "westerndigital"], ["sk hynix", "skhynix"], ["sk hynix", "hynix"],
  ["lian li", "lianli"], ["cooler master", "coolermaster"], ["fractal design", "fractal"], ["be quiet", "bequiet"],
  ["silicon power", "siliconpower"], ["team group", "teamgroup"], ["titan army", "titanarmy"], ["super flower", "superflower"],
  ["g.skill", "gskill"], ["alienware", "alienware"], ["viewsonic", "viewsonic"], ["thermalright", "thermalright"],
  ["segotep", "segotep"], ["deepcool", "deepcool"], ["silverstone", "silverstone"], ["thermaltake", "thermaltake"],
  ["phanteks", "phanteks"], ["montech", "montech"], ["darkflash", "darkflash"], ["aerocool", "aerocool"],
  ["sharkoon", "sharkoon"], ["tecware", "tecware"], ["gamdias", "gamdias"], ["cougar", "cougar"], ["antec", "antec"],
  ["jonsbo", "jonsbo"], ["samsung", "samsung"], ["kioxia", "kioxia"], ["transcend", "transcend"], ["verbatim", "verbatim"],
  ["kingston", "kingston"], ["crucial", "crucial"], ["seagate", "seagate"], ["sandisk", "sandisk"], ["adata", "adata"],
  ["lexar", "lexar"], ["toshiba", "toshiba"], ["sabrent", "sabrent"], ["fanxiang", "fanxiang"], ["netac", "netac"],
  ["orico", "orico"], ["ugreen", "ugreen"], ["hikvision", "hikvision"], ["teclast", "teclast"], ["kingfast", "kingfast"],
  ["kingbank", "kingbank"], ["patriot", "patriot"], ["micron", "micron"], ["intel", "intel"], ["amd", "amd"],
  ["gigabyte", "gigabyte"], ["aorus", "aorus"], ["asrock", "asrock"], ["asus", "asus"], ["msi", "msi"], ["acer", "acer"],
  ["dell", "dell"], ["lenovo", "lenovo"], ["benq", "benq"], ["philips", "philips"], ["xiaomi", "xiaomi"], ["huawei", "huawei"],
  ["honor", "honor"], ["prism+", "prismplus"], ["pixio", "pixio"], ["koorui", "koorui"], ["razer", "razer"], ["corsair", "corsair"],
  ["evga", "evga"], ["seasonic", "seasonic"], ["fsp", "fsp"], ["xpg", "xpg"], ["geil", "geil"], ["pny", "pny"],
  ["hp", "hp"], ["lg", "lg"], ["aoc", "aoc"], ["nzxt", "nzxt"], ["apple", "apple"], ["synology", "synology"]
].map(([alias, id]) => ({ alias, id, pattern: new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(alias).replace(/\s+/g, "\\s*")}(?=$|[^a-z0-9])`, "i") }))
  .sort((a, b) => b.alias.length - a.alias.length);

export function valueListing(listing, listings = [], options = {}) {
  return buildValuationIndex(listings, options).forListing(listing);
}

export function buildValuationIndex(listings = [], options = {}) {
  const { now = new Date(), maxAgeDays = 30, resaleCosts = 10, minProfit = 30, minReturn = 0.15, priceFeedback = {} } = options;
  const buckets = new Map();
  const validRecords = [];
  const nowMs = new Date(now).getTime();
  const maxAgeMs = Number(maxAgeDays) * 86400000;
  for (const comp of listings || []) {
    const price = Number(comp.current_price || 0);
    const seller = sellerIdentity(comp);
    const date = comparableDate(comp);
    const condition = conditionClass(comp.condition);
    if (!seller || PLACEHOLDERS.has(price) || price <= 0 || !isCompatibleSale(comp) || condition === "unknown") continue;
    if (!Number.isFinite(date) || date <= 0 || nowMs - date > maxAgeMs) continue;
    const group = String(comp.duplicate_group_id || `${seller}:${normalize(comp.title)}`);
    validRecords.push({ listing: comp, seller, price, date, condition, group, category: undefined });
    for (const key of productKeys(comp)) {
      addRecordToBucket(buckets, `${key}|${condition}`, group, seller, price, date);
    }
  }
  const prepared = new Map([...buckets].map(([key, groups]) => [key, prepareBucket(groups)]));
  const categoryBuckets = new Map();
  const categoryPrepared = new Map();
  const categoryForRecord = (record) => {
    if (record.category === undefined) record.category = categoryOfListing(record.listing);
    return record.category;
  };
  const getCategoryBucket = (category, condition) => {
    const cacheKey = `${category}|${condition}`;
    if (categoryPrepared.has(cacheKey)) return categoryPrepared.get(cacheKey);
    if (!categoryBuckets.has(cacheKey)) {
      const groups = new Map();
      for (const record of validRecords) {
        if (record.condition !== condition) continue;
        if (categoryForRecord(record) !== category) continue;
        const existing = groups.get(record.group);
        if (!existing || record.date > existing.date) {
          groups.set(record.group, { group: record.group, seller: record.seller, price: record.price, date: record.date });
        }
      }
      categoryBuckets.set(cacheKey, groups);
    }
    const groups = categoryBuckets.get(cacheKey);
    const bucket = groups.size ? prepareBucket(groups) : null;
    categoryPrepared.set(cacheKey, bucket);
    return bucket;
  };
  return {
    forListing: (listing) => valuationFromIndex(listing, prepared, {
      now, resaleCosts, minProfit, minReturn, priceFeedback, getCategoryBucket
    })
  };
}

function addRecordToBucket(buckets, bucketKey, group, seller, price, date) {
  let groups = buckets.get(bucketKey);
  if (!groups) {
    groups = new Map();
    buckets.set(bucketKey, groups);
  }
  const existing = groups.get(group);
  if (!existing || date > existing.date) groups.set(group, { group, seller, price, date });
}

function prepareBucket(groups) {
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
  const spreadRatio = spreadRatioForSortedValues(byPrice.map((entry) => entry.price));
  return {
    entries, byPrice, sellerPrices, byGroup, oldestBySeller, secondOldestBySeller, spreadRatio
  };
}

function valuationFromIndex(listing, buckets, { now, resaleCosts, minProfit, minReturn, priceFeedback, getCategoryBucket }) {
  const keys = productKeys(listing);
  const current = Number(listing.current_price || 0);
  const condition = conditionClass(listing.condition);
  const ownSeller = sellerIdentity(listing);
  const ownGroup = String(listing.duplicate_group_id || `${ownSeller}:${normalize(listing.title)}`);
  const nowMs = new Date(now).getTime();
  const productCandidates = [];
  for (const key of keys) {
    const bucket = buckets.get(`${key}|${condition}`);
    if (!bucket) continue;
    const stats = statsForBucket(bucket, ownSeller, ownGroup);
    productCandidates.push(evaluateBucket(stats, "product", key, nowMs));
  }
  let chosen = null;
  let comparableSource = "none";
  if (productCandidates.length > 0) {
    chosen = productCandidates[0];
    for (let index = 1; index < productCandidates.length; index += 1) {
      if (compareBucketCandidates(productCandidates[index], chosen) < 0) chosen = productCandidates[index];
    }
    comparableSource = chosen.key;
  } else if (keys.length === 0) {
    const category = categoryOfListing(listing);
    const categoryBucket = category && condition !== "unknown" ? getCategoryBucket(category, condition) : null;
    if (categoryBucket) {
      const stats = statsForBucket(categoryBucket, ownSeller, ownGroup);
      chosen = evaluateBucket(stats, "category", category, nowMs);
      comparableSource = `category:${category}`;
    }
  }
  if (!chosen) {
    chosen = evaluateBucket(emptyStats(), "none", null, nowMs);
  }
  const { count, sellerCount, median, low, high, oldestDate, spreadRatio, tier, supported, confidenceScore } = chosen;
  const detail = String(listing.description || "").trim().length >= 25 && Boolean(listing.condition && conditionClass(listing.condition) !== "unknown");
  const candidatePriceValid = current > 0 && Number.isFinite(current) && !PLACEHOLDERS.has(current);
  const riskFlags = [];
  if (!detail) riskFlags.push("insufficient_details");
  if (!candidatePriceValid) riskFlags.push("invalid_or_placeholder_price");
  if (isAccessoryLike(listing)) riskFlags.push("accessory_or_upgrade_part");
  else if (!isCompatibleSale(listing)) riskFlags.push("service_or_incompatible_bundle");
  const savingRatio = median && candidatePriceValid ? (median - current) / median : null;
  const feedback = keys.map((key) => priceFeedback?.[key]).find((item) => Number(item?.count) >= 3) || null;
  const feedbackRatio = Number(feedback?.mean_price_ratio || 0);
  const learnedSavings = feedbackRatio >= 1 ? 1 - 1 / feedbackRatio : feedbackRatio > 0 ? 1 - feedbackRatio + 0.15 : 0.15;
  const requiredSavingsRatio = Number(Math.max(0.15, Math.min(0.35, learnedSavings)).toFixed(3));
  const safeCandidate = detail && candidatePriceValid && riskFlags.length === 0 && condition !== "unknown" && confidenceScore >= 50;
  const buyingEligible = supported && safeCandidate && savingRatio !== null && savingRatio >= requiredSavingsRatio;
  const resaleEstimate = median ? Math.round(median * 0.9) : null;
  const totalCost = current + Number(resaleCosts);
  const resaleProfit = resaleEstimate === null || !candidatePriceValid ? null : Math.round(resaleEstimate - totalCost);
  const resaleReturn = resaleProfit === null || totalCost <= 0 ? null : resaleProfit / totalCost;
  const oldestComparableDays = count && oldestDate ? Math.max(0, Math.floor((new Date(now).getTime() - oldestDate) / 86400000)) : null;
  return {
    asking_price_estimate: median,
    comparable_range: count ? { low, high } : null,
    comparable_count: count,
    independent_seller_count: sellerCount,
    oldest_comparable_days: oldestComparableDays,
    confidence: supported && confidenceScore >= 50 ? "high" : count ? "low" : "none",
    confidence_score: confidenceScore,
    spread_ratio: count ? spreadRatio : null,
    comparable_tier: tier,
    comparable_source: comparableSource,
    category_fallback: tier === "category",
    supported,
    buying_eligible: buyingEligible,
    buying_savings_ratio: savingRatio,
    required_savings_ratio: requiredSavingsRatio,
    price_feedback_count: Number(feedback?.count || 0),
    risk_flags: riskFlags,
    resale: { estimated_asking_price: resaleEstimate, costs: Number(resaleCosts), estimated_profit: resaleProfit, return_on_total_cost: resaleReturn,
      eligible: supported && safeCandidate && resaleProfit !== null && resaleProfit >= minProfit && resaleReturn !== null && resaleReturn >= minReturn }
  };
}

function emptyStats() {
  return { bucket: null, count: 0, sellerCount: 0, median: null, low: null, high: null, oldestDate: null, spreadRatio: 0, tier: "none", supported: false, confidenceScore: 0, key: null };
}

function statsForBucket(bucket, ownSeller, ownGroup) {
  const sellerEntries = bucket.sellerPrices.get(ownSeller) || [];
  const ownGroupEntry = bucket.byGroup.get(ownGroup);
  const excludesGroupSeparately = ownGroupEntry && ownGroupEntry.seller !== ownSeller;
  const count = bucket.entries.length - sellerEntries.length - (excludesGroupSeparately ? 1 : 0);
  const sellerCount = bucket.sellerPrices.size - (sellerEntries.length ? 1 : 0)
    - (excludesGroupSeparately && bucket.sellerPrices.get(ownGroupEntry.seller)?.length === 1 ? 1 : 0);
  const kthPrice = (target) => {
    let low = 0;
    let high = bucket.byPrice.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const price = bucket.byPrice[mid].price;
      const available = countAtMost(bucket.byPrice, price) - countAtMost(sellerEntries, price)
        - (excludesGroupSeparately && ownGroupEntry.price <= price ? 1 : 0);
      if (available > target) high = mid;
      else low = mid + 1;
    }
    return bucket.byPrice[low]?.price ?? null;
  };
  const median = count > 0
    ? count % 2
      ? kthPrice(Math.floor(count / 2))
      : (kthPrice(count / 2 - 1) + kthPrice(count / 2)) / 2
    : null;
  const low = count > 0 ? kthPrice(0) : null;
  const high = count > 0 ? kthPrice(count - 1) : null;
  const oldestDate = oldestExternalDate(bucket, ownSeller, ownGroup);
  return { bucket, count, sellerCount, median, low, high, oldestDate, spreadRatio: bucket.spreadRatio || 0 };
}

function evaluateBucket(stats, tier, key, nowMs = Date.now()) {
  if (!stats.bucket) return { ...emptyStats(), tier, key };
  const supported = tier === "product" && stats.count >= 5 && stats.sellerCount >= 3;
  const oldestDays = stats.count && stats.oldestDate ? Math.max(0, Math.floor((nowMs - stats.oldestDate) / 86400000)) : null;
  const evidence = stats.count > 0
    ? marketEvidenceConfidence({
      sampleSize: stats.count,
      sellerCount: stats.sellerCount,
      oldestDays,
      spreadRatio: stats.spreadRatio,
      tier,
      supported
    })
    : { score: 0, label: "none" };
  return { ...stats, tier, supported, confidenceScore: evidence.score, key };
}

function compareBucketCandidates(a, b) {
  if (a.supported !== b.supported) return a.supported ? -1 : 1;
  if (b.confidenceScore !== a.confidenceScore) return b.confidenceScore - a.confidenceScore;
  if (b.count !== a.count) return b.count - a.count;
  if (b.sellerCount !== a.sellerCount) return b.sellerCount - a.sellerCount;
  if ((a.spreadRatio || 0) !== (b.spreadRatio || 0)) return (a.spreadRatio || 0) - (b.spreadRatio || 0);
  return String(a.key || "").localeCompare(String(b.key || ""));
}

export function productKeys(listing = {}) {
  const variations = Array.isArray(listing.variations) ? listing.variations : [];
  const combined = `${listing.title || ""} ${variations.map((v) => `${v.name || ""} ${v.value || ""}`).join(" ")}`.toLowerCase();
  const normalizedCombined = combined
    .replace(/(\d+(?:\.\d+)?)\s*(?:tb|t\b)/g, "$1tb")
    .replace(/(\d+(?:\.\d+)?)\s*(?:gb|g\b)/g, "$1gb");
  if (isFullPcListing(combined)) return fullPcKeys(combined, normalizedCombined);

  const title = normalizedCombined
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
  let key = "";
  let family = "";
  if (/\biphone\b/.test(text)) {
    family = "iphone";
    const match = text.match(/\biphone\s*(\d{1,2})(?:\s*(pro|max|plus|mini|air))?(?:\s*(max))?/);
    if (!match) return [];
    key = `${match[1]}-${[match[2], match[3]].filter(Boolean).join("-")}`;
  } else if (/\b(?:rtx|gtx)\b/.test(text)) {
    family = text.match(/\b(rtx|gtx)\b/)[1];
    const match = text.match(/\b(?:rtx|gtx)\s*(\d{4})\b/);
    if (!match) return [];
    const suffix = /\bti\s+super\b/.test(text) ? "ti-super" : /\bsuper\b/.test(text) ? "super" : /\bti\b/.test(text) ? "ti" : "base";
    const memory = materialCapacities(text);
    if (memory.length !== 1) return [];
    key = `${match[1]}-${suffix}-${memory[0]}`;
  } else if (/\brx\s*\d{4}\b/.test(text)) {
    family = "radeon";
    const match = text.match(/\brx\s*(\d{4})(?:\s*(xtx|xt))?\b/);
    const memory = materialCapacities(text);
    if (!match || memory.length !== 1) return [];
    key = `${match[1]}-${match[2] || "base"}-${memory[0]}`;
  } else if (/\bpixel\s*\d/.test(text)) {
    family = "pixel"; key = text.match(/\bpixel\s*(\d{1,2})(?:\s*(pro)(?:\s*(xl))?|\s*(xl|a))?/)[0].replace(/\s+/g, "-");
  } else if (/\b(?:galaxy\s*)?s\s*\d{1,2}\b/.test(text)) {
    family = "galaxy-s"; key = text.match(/\bs\s*(\d{1,2})(?:\s*(ultra|plus|fe))?/)[0].replace(/\s+/g, "-");
  } else if (/\bryzen\s*[3579]\s*\d{4,5}/.test(text)) {
    family = "ryzen"; key = text.match(/\bryzen\s*([3579])\s*(\d{4,5})\s*(x3d|x|g)?/)[0].replace(/\s+/g, "-");
  } else if (/\b(?:core\s*)?i\s*[3579]-?\d{4,5}/.test(text)) {
    family = "intel-core"; key = text.match(/\b(?:core\s*)?i\s*([3579])-?(\d{4,5})\s*(kf|k|f)?/)[0].replace(/\s+/g, "-");
  } else if (/\bddr[45]\b/.test(rawText)) {
    family = "ram";
    const type = rawText.match(/\bddr[45]\b/)[0];
    const capacity = rawText.match(/\b(\d+(?:\.\d+)?)(gb|tb)\b/);
    const speed = rawText.match(/\b(\d{4,5})\s*mhz\b/);
    if (!capacity || !speed) return [];
    key = `${type}-${normalizeCapacity(capacity[0])}-${speed[1]}mhz`;
  } else {
    const extended = extendedProductKeys(combined, normalizedCombined);
    return extended;
  }

  const capacities = materialCapacities(text);
  if (["iphone", "pixel", "galaxy-s"].includes(family)) {
    if (capacities.length !== 1) return [];
    key += `-${capacities[0]}`;
  }
  return [`${family}:${key}`];
}

function extendedProductKeys(combined, normalized) {
  const monitor = monitorProductKeys(combined);
  if (monitor) return monitor;
  const motherboard = motherboardProductKeys(combined);
  if (motherboard) return motherboard;
  const storage = storageProductKeys(combined, normalized);
  if (storage) return storage;
  const psu = psuProductKeys(combined);
  if (psu) return psu;
  const pcCase = caseProductKeys(combined);
  if (pcCase) return pcCase;
  const cooling = coolingProductKeys(combined);
  if (cooling) return cooling;
  return [];
}

function isFullPcListing(text) {
  if (LAPTOP_EXCLUSION.test(text)) return false;
  if (/\b(?:pc\s*case|case\s*only|chassis\s*only|motherboard|graphics card|gpu\b|ssd\b|nvme\b|power supply|psu\b)\b/i.test(text)
    && !/\b(?:gaming\s*pc|desktop\s*pc|custom\s*pc|pre-?built|full\s*build|complete\s*build|pc\s*build|gaming\s*desktop|workstation)\b/i.test(text)) {
    return false;
  }
  if (FULL_PC_DETECTION.test(text)) return true;
  if (!FULL_PC_FALLBACK.test(text)) return false;
  const hasCpuOrGpu = /\b(?:ryzen|core\s*i[3579]|i[3579]\s*[- ]?\d{4,5}|rtx|gtx|rx\s?\d{3,4})\b/i.test(text);
  const hasRam = /\b(?:ddr[345]|ram)\b/i.test(text) || /\b(?:8|16|32|64)\s*gb\b/i.test(text);
  const hasStorage = /\b(?:ssd|hdd|nvme|hard\s*drive|1tb|2tb|512gb)\b/i.test(text);
  return hasCpuOrGpu && (hasRam || hasStorage);
}

function fullPcKeys(combined, normalized) {
  const cpu = parseCpuIdentity(normalized);
  const gpu = parseGpuIdentity(combined);
  const keys = [];
  if (cpu && gpu) keys.push(`pc:${cpu}|${gpu}`);
  if (gpu) keys.push(`pc:gpu:${gpu}`);
  if (cpu) keys.push(`pc:cpu:${cpu}`);
  return [...new Set(keys)];
}

function parseGpuIdentity(text) {
  const nvidia = text.match(/\b(rtx|gtx)\s*(\d{4})\b/);
  if (nvidia) {
    const suffix = /\bti\s*super\b/.test(text) ? "ti-super" : /\bsuper\b/.test(text) ? "super" : /\bti\b/.test(text) ? "ti" : "base";
    return `${nvidia[1]}-${nvidia[2]}-${suffix}`;
  }
  const radeon = text.match(/\brx\s*(\d{4})\s*(xtx|xt)?\b/);
  if (radeon) return `rx-${radeon[1]}-${radeon[2] || "base"}`;
  return null;
}

function parseCpuIdentity(normalized) {
  const ryzen = normalized.match(/\bryzen\s*([3579])\s*(\d{4,5})\s*(x3d|xt|x|g)?\b/);
  if (ryzen) return `ryzen-${ryzen[1]}-${ryzen[2]}${ryzen[3] ? `-${ryzen[3]}` : ""}`;
  const intel = normalized.match(/\b(?:core\s*)?i\s*([3579])[- ]?(\d{4,5})\s*(kf|k|f)?\b/);
  if (intel) return `intel-${intel[1]}-${intel[2]}${intel[3] ? `-${intel[3]}` : ""}`;
  const x3d = normalized.match(/\b([3579])(\d{3})\s*x3d\b/);
  if (x3d) return `ryzen-${x3d[1]}-${x3d[1]}${x3d[2]}-x3d`;
  const amdSuffix = normalized.match(/\b([3579])(\d{3})\s*(xt|x|g)\b/);
  if (amdSuffix) return `ryzen-${amdSuffix[1]}-${amdSuffix[1]}${amdSuffix[2]}-${amdSuffix[3]}`;
  return null;
}

function monitorProductKeys(text) {
  if (!/\b(?:monitor|display|ultrawide)\b/.test(text)) return null;
  if (/\b(?:screen protector|monitor arm|monitor stand|monitor mount|cable|adapter)\b/.test(text)) return null;
  const brand = extractBrand(text)?.id || null;
  const model = extractMonitorModel(text);
  const size = extractScreenSize(text);
  const resolution = extractResolution(text);
  const keys = [];
  if (brand && model) keys.push(`monitor:${brand}-${model}`);
  if (brand && size) keys.push(`monitor:${brand}-${size}${resolution ? `-${resolution}` : ""}`);
  else if (size && resolution) keys.push(`monitor:generic-${size}-${resolution}`);
  else if (!keys.length && brand) keys.push(`monitor:${brand}-generic`);
  return keys.length ? [...new Set(keys)] : null;
}

function motherboardProductKeys(text) {
  const chipsetMatch = text.match(/\b(a320|a520|a620|b350|b450|b550|b650|b760|b860|x370|x399|x470|x570|x670|x870|z390|z490|z590|z690|z790|z890|h110|h310|h410|h510|h610|h670|h770|h810)(m|itx|i|e|p)?\b/i);
  if (!chipsetMatch) return null;
  const keyword = /\b(?:motherboard|mobo|mainboard)\b/i.test(text);
  if (!keyword && !/\b(?:b450|b550|b650|x570|x670|z690|z790|h610|a620|b760)\b/i.test(text)) return null;
  const chipset = chipsetMatch[1].toLowerCase();
  const suffix = chipsetMatch[2] ? chipsetMatch[2].toLowerCase() : "";
  const brand = extractBrand(text)?.id || null;
  const keys = [];
  if (brand) keys.push(`motherboard:${brand}-${chipset}${suffix === "m" ? "m" : ""}`);
  keys.push(`motherboard:${chipset}${suffix === "m" ? "m" : ""}`);
  if (suffix === "m") keys.push(`motherboard:${chipset}`);
  return [...new Set(keys)];
}

function storageProductKeys(text, normalized) {
  if (!/\b(?:ssd|nvme|hdd|hard\s*drive|harddisk|solid\s*state|m\.?2)\b/.test(text)) return null;
  if (/\b(?:ssd enclosure|nvme enclosure|enclosure|dock|caddy|cable|adapter|heatsink only)\b/.test(text)) return null;
  if (/\b(?:usb\s*flash|flash\s*drive|memory\s*card|microsd|sd\s*card)\b/.test(text)) return null;
  const capacities = materialCapacities(normalized);
  if (capacities.length !== 1) return null;
  const capacity = capacities[0];
  const brand = extractBrand(text);
  const iface = /\bnvme\b|\bm\.?2\b/.test(text)
    ? "nvme"
    : /\bhdd\b|hard\s*drive|harddisk/.test(text)
      ? "hdd"
      : /\bsata\b/.test(text)
        ? "sata"
        : /\b(?:external|portable)\b/.test(text)
          ? "external"
          : "ssd";
  const model = extractStorageModel(text, brand);
  if (!brand && !model) return null;
  const keys = [];
  if (brand && model) keys.push(`storage:${brand.id}-${model}-${capacity}-${iface}`);
  else if (model) keys.push(`storage:${model}-${capacity}-${iface}`);
  else if (brand) keys.push(`storage:${brand.id}-${capacity}-${iface}`);
  if (brand && model) keys.push(`storage:${brand.id}-${capacity}-${iface}`);
  return [...new Set(keys)];
}

function psuProductKeys(text) {
  const wattageMatch = text.match(/(?:^|[^a-z0-9])(\d{3,4})\s?w(?:att)?\b/i);
  if (!wattageMatch) return null;
  const wattage = Number(wattageMatch[1]);
  if (wattage < 150 || wattage > 3000) return null;
  const keyword = /\b(?:psu|power\s*supply|smps|80\s*\+?|gold|bronze|silver|platinum|titanium|modular|sfx)\b/i.test(text);
  if (!keyword) return null;
  const efficiency = (text.match(/\b(gold|bronze|silver|platinum|titanium)\b/i)?.[1] || "std").toLowerCase();
  const form = /\bsfx(?:-l)?\b/i.test(text) ? "sfx" : "atx";
  const brand = extractBrand(text)?.id || "generic";
  return [...new Set([
    `psu:${brand}-${form}-${wattage}w-${efficiency}`,
    `psu:${form}-${wattage}w-${efficiency}`
  ])];
}

function caseProductKeys(text) {
  if (!/\b(?:case|chassis|casing)\b/.test(text)) return null;
  if (isAccessoryLike({ title: text, description: "" })) return null;
  if (/\b(?:gpu|graphics card|motherboard)\s+(?:case|chassis)\b/.test(text)) return null;
  const brand = extractBrand(text);
  const form = /\b(?:mini[- ]?itx|itx|sff)\b/.test(text)
    ? "itx"
    : /\b(?:m-?atx|matx|micro[- ]?atx)\b/.test(text)
      ? "matx"
      : /\b(?:e-?atx|eatx)\b/.test(text)
        ? "eatx"
        : /\batx\b/.test(text)
          ? "atx"
          : null;
  const model = extractCaseModel(text);
  const keys = [];
  if (brand && model) keys.push(`case:${brand.id}-${model}`);
  if (brand && form) keys.push(`case:${brand.id}-${form}`);
  else if (!brand && model) keys.push(`case:${model}`);
  else if (brand && !keys.length) keys.push(`case:${brand.id}-generic`);
  return keys.length ? [...new Set(keys)] : null;
}

function coolingProductKeys(text) {
  if (!/\b(?:aio|liquid\s*cooler|cpu\s*cooler|air\s*cooler|heatsink|cooler|radiator|case\s*fan|rgb\s*fan|reverse\s*fan|fan\s*pack|fans?)\b/.test(text)) return null;
  if (/\b(?:monitor|gpu|graphics card|motherboard|psu|power supply|laptop)\b/.test(text)) return null;
  const type = /\b(?:aio|liquid|radiator)\b/.test(text) ? "aio" : /\bfans?\b/.test(text) ? "fan" : "air";
  const sizeMatch = text.match(/\b(120|140|240|280|360|420)\s*mm\b/) || (type === "aio" ? text.match(/\b(120|140|240|280|360|420)\b/) : null);
  const size = sizeMatch ? `${sizeMatch[1]}` : null;
  const brand = extractBrand(text)?.id || null;
  if (type === "fan" && !size && !brand) return null;
  const keys = [];
  if (brand && size) keys.push(`cooling:${brand}-${type}-${size}`);
  if (brand && !size) keys.push(`cooling:${brand}-${type}`);
  if (!brand && size) keys.push(`cooling:${type}-${size}`);
  return keys.length ? [...new Set(keys)] : null;
}

function extractBrand(text) {
  for (const brand of BRANDS) {
    if (brand.pattern.test(text)) return brand;
  }
  return null;
}

function tokenizeRaw(text) {
  return String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
}

function brandWords(brand) {
  if (!brand) return new Set();
  const words = new Set(tokenizeRaw(brand.alias));
  for (const word of tokenizeRaw(brand.id)) words.add(word);
  return words;
}

function extractMonitorModel(text) {
  const tokens = tokenizeRaw(text);
  for (const token of tokens) {
    if (token.length < 3 || token.length > 18) continue;
    if (!/[a-z]/.test(token) || !/\d/.test(token)) continue;
    if (/^(?:\d+(?:gb|tb|mm|cm|hz|w|k|p|inch|in)|\d+hz|\d+k|\d+p)$/.test(token)) continue;
    if (/^(?:1080|1440|2160|720)[pi]?$/.test(token)) continue;
    if (/^\d{3,4}x\d{3,4}$/.test(token)) continue;
    if (/^(?:19|20)\d{2}$/.test(token)) continue;
    return token;
  }
  return null;
}

function extractScreenSize(text) {
  const match = text.match(/\b(\d{2}(?:\.\d+)?)\s*(?:inch(?:es)?|in\b|["\u201d\u2033])/i);
  return match ? String(Number(match[1])) : null;
}

function extractResolution(text) {
  if (/\b(?:4k|2160p|uhd)\b/i.test(text)) return "4k";
  if (/\b(?:1440p|qhd\+?|wqhd|2k)\b/i.test(text)) return "1440p";
  if (/\b(?:1080p|fhd|full\s*hd)\b/i.test(text)) return "1080p";
  return null;
}

function extractStorageModel(text, brand) {
  const remove = brandWords(brand);
  const generic = new Set([
    "ssd", "nvme", "hdd", "sata", "m2", "pcie", "gen", "gen3", "gen4", "gen5", "x2", "x4", "internal", "external",
    "portable", "solid", "state", "drive", "hard", "disk", "diskdrive", "for", "with", "and", "the", "new", "used",
    "pc", "laptop", "computer", "gaming", "upgrade", "heatsink", "ps5", "ps4", "read", "write", "up", "to", "series",
    "plus", "pro", "evo", "ultra", "extreme"
  ]);
  const tokens = tokenizeRaw(text).filter((token) => {
    if (remove.has(token) || generic.has(token)) return false;
    if (/^\d+(?:\.\d+)?(?:gb|tb|mb|gbs|mbs|mbps|gbps|mhz|rpm)$/.test(token)) return false;
    if (/^(?:pcie|gen)\d+$/.test(token)) return false;
    if (token.length <= 1) return false;
    if (/^\d+$/.test(token) && token.length === 1) return false;
    return true;
  });
  const meaningful = tokens.filter((token) => /\d/.test(token));
  const chosen = [];
  for (const token of [...meaningful, ...tokens]) {
    if (chosen.includes(token)) continue;
    chosen.push(token);
    if (chosen.length >= 3) break;
  }
  if (!chosen.length) return null;
  return chosen.join("-");
}

function extractCaseModel(text) {
  const match = text.match(/\b(?:dan\s*a[34]|a3(?:[- ]?matx)?|a4(?:[- ]?h2o)?|o11(?:\s*(?:dynamic|air|mini|evo))?|nr200p?|d3[123]|d41|meshify(?:\s*\d)?|north|pop\s*air|h[57](?:\s*flow)?|4000d|5000d|xt\s*m3|ap201|terra|formd\s*t1|ch160|q300l|q500l)\b/i);
  if (!match) return null;
  return match[0].toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function categoryOfListing(listing) {
  const text = `${listing.title || ""} ${listing.description || ""}`;
  if (isFullPcListing(`${listing.title || ""}`.toLowerCase()) || (FULL_PC_DETECTION.test(text.toLowerCase()) && !LAPTOP_EXCLUSION.test(text.toLowerCase()))) return "full_pc";
  if (isAccessoryLike(listing)) return "pc case accessory";
  return inferPreciseCategory(listing, normalize(listing.category) || "general");
}

function isAccessoryLike(listing = {}) {
  const text = `${listing.title || ""} ${listing.description || ""}`.toLowerCase();
  if (!ACCESSORY_PRODUCT.test(text)) return false;
  if (ACCESSORY_ONLY.test(text)) return true;
  if (FULL_CASE_PATTERN.test(text)) return false;
  return /\b(?:panel|riser|vertical gpu kit|bracket|mount|dust filter|mesh kit|screws?|sleeved cable|upgrade kit|tempered glass)\b/.test(text);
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
  if (listing.classification?.is_filtered || SERVICE.test(text) || isAccessoryLike(listing)) return false;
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
function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
