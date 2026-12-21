const BEDWISE_CATEGORIES = new Set(["DM", "DORMITORY", "HALL"]);

export type AccommodationUnit = "ROOM" | "BED";

export function normalizeAccommodationCategory(category: string | null | undefined) {
  return String(category ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
}

export function isBedwiseAccommodation(category: string | null | undefined) {
  const normalized = normalizeAccommodationCategory(category);
  return BEDWISE_CATEGORIES.has(normalized) ||
    /(^|_)HALL($|_)/.test(normalized) ||
    normalized.includes("DORMITORY") ||
    /(^|_)DM($|_)/.test(normalized);
}

export function accommodationUnit(category: string | null | undefined): AccommodationUnit {
  return isBedwiseAccommodation(category) ? "BED" : "ROOM";
}

export function isWholeRoomCategory(category: string | null | undefined) {
  return accommodationUnit(category) === "ROOM";
}

export function accommodationConflictPredicate(
  existingBedId: string,
  requestedBedId: string,
) {
  return `(${requestedBedId} IS NULL OR ${existingBedId} IS NULL OR ${existingBedId} = ${requestedBedId})`;
}

export function validateAccommodationSelection(
  category: string | null | undefined,
  bedId: unknown,
): string | null {
  if (bedId !== null && bedId !== undefined) {
    if (typeof bedId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bedId)) {
      return "Selected bed ID is invalid.";
    }
  }

  if (isBedwiseAccommodation(category) && !bedId) {
    return "Select a bed for every guest assigned to a DM/HALL room.";
  }

  if (!isBedwiseAccommodation(category) && bedId) {
    return "This room is booked as a whole. Do not select an individual bed.";
  }

  return null;
}

export function isReservableBedStatus(status: string) {
  return ["AVAILABLE", "BOOKED", "RESERVED", "OCCUPIED"].includes(
    status.trim().toUpperCase(),
  );
}
