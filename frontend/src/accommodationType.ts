const BEDWISE_CATEGORIES = new Set(["DM", "DORMITORY", "HALL"]);

export function normalizeAccommodationCategory(category: string | null | undefined) {
  return String(category ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
}

export function isBedwiseAccommodationCategory(category: string | null | undefined) {
  const normalized = normalizeAccommodationCategory(category);
  return BEDWISE_CATEGORIES.has(normalized) ||
    /(^|_)HALL($|_)/.test(normalized) ||
    normalized.includes("DORMITORY") ||
    /(^|_)DM($|_)/.test(normalized);
}
