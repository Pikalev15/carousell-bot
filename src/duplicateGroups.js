import { createHash } from "node:crypto";
import { isBadImageUrl } from "./listingDataQuality.js";

export const DUPLICATE_GROUP_LOOKBACK_DAYS = 30;
export const DUPLICATE_GROUP_LOOKBACK_MS = DUPLICATE_GROUP_LOOKBACK_DAYS * 24 * 60 * 60 * 1000;
const MIN_TITLE_TOKEN_OVERLAP = 2;

export function applyScopedDuplicateInfo(listings = [], options = {}) {
  const groups = buildScopedDuplicateGroups(listings, options);
  return listings.map((listing) => ({
    ...listing,
    ...(groups.get(Number(listing.id)) || singleDuplicateInfo(listing))
  }));
}

export function buildScopedDuplicateGroups(listings = [], options = {}) {
  const lookbackMs = Math.max(1, Number(options.lookbackMs || DUPLICATE_GROUP_LOOKBACK_MS));
  const overrides = normalizeOverrides(options.overrides || []);
  const candidates = Array.isArray(listings) ? listings : [];
  const ids = new Set(candidates.map((listing) => Number(listing.id)));
  const adjacency = new Map(candidates.map((listing) => [Number(listing.id), new Set()]));

  // Automatic evidence shares an ID, seller, or photo with two title-token
  // matches. Index those candidates and normalize/hash each listing once.
  const records = candidates.map((listing, index) => {
    const category = normalizeText(listing.category || "general");
    const seller = normalizeText(listing.seller_id || listing.seller_name || "");
    const tokens = titleTokens(listing.title);
    const counts = new Map();
    for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1);
    const images = new Set((listing.original_image_urls || listing.image_urls || []).map(duplicateImageIdentity).filter(Boolean));
    const carousellId = listing.carousell_id ? String(listing.carousell_id) : "";
    const keys = [];
    if (carousellId) keys.push(JSON.stringify(["id", carousellId]));
    if (seller) keys.push(JSON.stringify(["seller", category, seller]));
    return { listing, index, category, seller, tokens, counts, images, carousellId, time: getListingTime(listing), keys };
  });
  const buckets = new Map();
  const imageTokens = new Map();
  const addCandidate = (map, key, index) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(index);
  };
  for (const record of records) {
    for (const key of record.keys) addCandidate(buckets, key, record.index);
    for (const image of record.images) {
      for (const token of record.counts.keys()) addCandidate(imageTokens, JSON.stringify([record.category, image, token]), record.index);
    }
  }
  const seen = new Uint32Array(records.length);
  const overlapCounts = new Uint8Array(records.length);
  let pass = 0;
  for (const a of records) {
    const matches = new Set();
    for (const key of a.keys) {
      for (const index of buckets.get(key)) if (index > a.index) matches.add(index);
    }
    for (const image of a.images) {
      pass += 1;
      for (const token of a.counts.keys()) {
        for (const index of imageTokens.get(JSON.stringify([a.category, image, token]))) {
          if (index <= a.index || matches.has(index)) continue;
          if (seen[index] !== pass) { seen[index] = pass; overlapCounts[index] = 0; }
          overlapCounts[index] = Math.min(MIN_TITLE_TOKEN_OVERLAP, overlapCounts[index] + records[index].counts.get(token));
          if (overlapCounts[index] >= MIN_TITLE_TOKEN_OVERLAP) matches.add(index);
        }
      }
    }
    for (const index of [...matches].sort((x, y) => x - y)) {
      const b = records[index];
      if (!a.carousellId || a.carousellId !== b.carousellId) {
        if (a.category !== b.category) continue;
        if (a.time && b.time && Math.abs(a.time - b.time) > lookbackMs) continue;
        const sameSeller = Boolean(a.seller && a.seller === b.seller);
        const overlap = b.tokens.filter((token) => a.counts.has(token)).length;
        if (!sameSeller && overlap < MIN_TITLE_TOKEN_OVERLAP) continue;
        if (!(sameSeller && overlap >= MIN_TITLE_TOKEN_OVERLAP) && ![...b.images].some((image) => a.images.has(image))) continue;
      }
      addEdge(adjacency, Number(a.listing.id), Number(b.listing.id));
    }
  }

  for (const override of overrides.filter((item) => item.action === "split")) {
    removeEdge(adjacency, override.a, override.b);
  }
  for (const override of overrides.filter((item) => item.action === "merge")) {
    if (ids.has(override.a) && ids.has(override.b)) addEdge(adjacency, override.a, override.b);
  }

  const byId = new Map(candidates.map((listing) => [Number(listing.id), listing]));
  const visited = new Set();
  const output = new Map();
  let groupIndex = 1;

  for (const listing of candidates) {
    const id = Number(listing.id);
    if (visited.has(id)) continue;
    const component = collectComponent(id, adjacency, visited).map((itemId) => byId.get(itemId)).filter(Boolean);
    if (component.length < 2) {
      output.set(id, singleDuplicateInfo(listing));
      continue;
    }
    const sorted = component.sort((a, b) => getListingTime(b) - getListingTime(a));
    const groupId = `dup-${groupIndex}`;
    groupIndex += 1;
    sorted.forEach((item, index) => {
      output.set(Number(item.id), {
        duplicate_group_id: groupId,
        duplicate_count: sorted.length,
        duplicate_role: index === 0 ? "primary" : "secondary"
      });
    });
  }

  return output;
}

export function duplicateImageIdentity(rawUrl) {
  const text = String(rawUrl || "").trim();
  if (!text || isBadImageUrl(text)) return "";
  try {
    const parsed = new URL(text);
    const path = `${parsed.hostname.toLowerCase()}${decodeURIComponent(parsed.pathname)}`;
    return createHash("sha256").update(path).digest("hex").slice(0, 24);
  } catch {
    const stripped = text.split("?")[0];
    return createHash("sha256").update(stripped).digest("hex").slice(0, 24);
  }
}

export function duplicateGroupHistogram(listings = []) {
  const counts = new Map();
  for (const listing of listings) {
    const key = listing.duplicate_group_id || `single-${listing.id}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const histogram = { 1: 0, 2: 0, 3: 0, "4+": 0 };
  for (const size of counts.values()) {
    if (size >= 4) histogram["4+"] += 1;
    else histogram[size] = (histogram[size] || 0) + 1;
  }
  return histogram;
}

export function normalizeOverrides(overrides = []) {
  return (Array.isArray(overrides) ? overrides : [])
    .map((item) => ({
      a: Number(item.listing_id_a ?? item.a ?? item.listingA),
      b: Number(item.listing_id_b ?? item.b ?? item.listingB),
      action: String(item.action || "").toLowerCase() === "merge" ? "merge" : String(item.action || "").toLowerCase() === "split" ? "split" : ""
    }))
    .filter((item) => item.a && item.b && item.a !== item.b && item.action);
}

function addEdge(adjacency, a, b) {
  if (!adjacency.has(a) || !adjacency.has(b)) return;
  adjacency.get(a).add(b);
  adjacency.get(b).add(a);
}

function removeEdge(adjacency, a, b) {
  adjacency.get(a)?.delete(b);
  adjacency.get(b)?.delete(a);
}

function getListingTime(listing) {
  const value = listing.listed_at || listing.scraped_at || listing.updated_at || listing.created_at || "";
  const time = value ? new Date(value).getTime() : 0;
  if (Number.isFinite(time) && time > 0) return time;
  if (listing.days_listed !== null && listing.days_listed !== undefined) {
    return Date.now() - Number(listing.days_listed || 0) * 24 * 60 * 60 * 1000;
  }
  return 0;
}

function titleTokens(title) {
  return normalizeText(title)
    .split(" ")
    .filter((token) => token.length > 1 && !["with", "and", "for", "the", "only", "brand", "new"].includes(token));
}

function normalizeText(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function collectComponent(startId, adjacency, visited) {
  const stack = [startId];
  const result = [];
  while (stack.length) {
    const id = stack.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    result.push(id);
    for (const next of adjacency.get(id) || []) {
      if (!visited.has(next)) stack.push(next);
    }
  }
  return result;
}

function singleDuplicateInfo(listing) {
  return { duplicate_group_id: `single-${listing.id}`, duplicate_count: 1, duplicate_role: "primary" };
}
