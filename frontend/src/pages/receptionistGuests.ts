import { isBedwiseAccommodationCategory } from "../accommodationType";

// Matches the booking upload limit and the largest configured hall (30 beds).
export const MAX_BOOKING_GUESTS = 30;

export const relationshipOptions = [
  { value: "SELF", label: "Self", limit: 1 },
  { value: "SPOUSE", label: "Spouse", limit: 1 },
  { value: "MOTHER", label: "Mother", limit: 1 },
  { value: "FATHER", label: "Father", limit: 1 },
  { value: "CHILD", label: "Child", limit: 3 },
  { value: "GUEST", label: "Guest", limit: 3 },
] as const;

export function normalizeRelationship(value: string) {
  const relationship = value.trim().toUpperCase();
  if (relationship === "WIFE" || relationship === "HUSBAND") return "SPOUSE";
  if (relationship === "SON" || relationship === "DAUGHTER") return "CHILD";
  return relationship === "OTHER" ? "GUEST" : relationship;
}

export function relationshipAvailable(
  guests: { relationship: string; extraChild?: boolean }[], value: string, currentIndex = -1
) {
  const option = relationshipOptions.find((item) => item.value === value);
  if (!option) return !value;
  return guests.filter((guest, index) => index !== currentIndex && !guest.extraChild && guest.relationship === value).length < option.limit;
}

export const isBedRoom = (room: { category_name: string } | null) =>
  Boolean(room && isBedwiseAccommodationCategory(room.category_name));

export interface GuestCapacity {
  total_beds: number;
  room_capacity?: number | null;
  bed_capacity?: number | null;
  available_beds: number;
}

export function roomGuestCapacity(room: GuestCapacity | null, isDormitory: boolean): number {
  if (!room) return 0;
  const capacities = [room.total_beds, room.room_capacity, room.bed_capacity];
  if (isDormitory) capacities.push(room.available_beds);
  const valid = capacities.filter((value): value is number =>
    value !== null && value !== undefined && Number.isFinite(value) && value >= 0
  );
  return valid.length ? Math.floor(Math.min(...valid)) : 0;
}

export function removeGuestAt<T>(guests: T[], bedIds: Record<string, string>, index: number): { guests: T[]; bedIds: Record<string, string> } {
  const remainingBeds: Record<string, string> = {};
  for (const [key, bedId] of Object.entries(bedIds)) {
    const oldIndex = Number(key);
    if (Number.isInteger(oldIndex) && oldIndex !== index) {
      remainingBeds[String(oldIndex > index ? oldIndex - 1 : oldIndex)] = bedId;
    }
  }
  return { guests: guests.filter((_, guestIndex) => guestIndex !== index), bedIds: remainingBeds };
}
