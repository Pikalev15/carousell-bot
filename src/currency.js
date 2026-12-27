export const USD_TO_SGD = 1.35;

export function convertToSgd(amount, currency = "SGD") {
  const value = Number(amount || 0);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(currency.toUpperCase() === "USD" ? value * USD_TO_SGD : value);
}

// Hoisted so the pattern objects are not rebuilt on every call. parseMoney runs
// once per candidate object while walking a search page's Next data tree, so
// this is a hot path during scraping.
const MONEY_PATTERNS = [
  { currency: "USD", pattern: /(?:US\$|USD)\s?([\d,]+(?:\.\d+)?)/i },
  { currency: "SGD", pattern: /(?:S\$|SGD)\s?([\d,]+(?:\.\d+)?)/i },
  { pattern: /(?:^|[^\w])\$\s?([\d,]+(?:\.\d+)?)/i }
];

export function parseMoney(value, options = {}) {
  const text = String(value || "");

  for (const { currency, pattern } of MONEY_PATTERNS) {
    const match = text.match(pattern);
    if (!match) continue;
    const amount = Number(match[1].replaceAll(",", ""));
    if (!Number.isFinite(amount)) continue;
    const resolvedCurrency = currency || options.defaultCurrency || "SGD";
    return {
      amount: Math.round(amount),
      currency: resolvedCurrency,
      sgd: convertToSgd(amount, resolvedCurrency)
    };
  }

  return { amount: 0, currency: "", sgd: 0 };
}
