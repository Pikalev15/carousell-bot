// Budgets for local user input; scraped listing text is preserved in full.
export const INPUT_LIMITS = Object.freeze({ query: 200, category: 120, phrase: 200, reason: 500, notes: 1000 });

export function validateInputLengths(input, existing = {}) {
  for (const [field, max] of Object.entries(INPUT_LIMITS)) {
    if (input[field] === undefined || input[field] === existing[field]) continue;
    if (String(input[field] ?? "").trim().length > max) {
      const error = new Error(`${field} must be ${max} characters or fewer`);
      error.statusCode = 400;
      throw error;
    }
  }
}
