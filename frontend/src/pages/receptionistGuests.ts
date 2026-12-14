// Matches the booking upload limit and the largest configured hall (30 beds).
export const MAX_BOOKING_GUESTS = 30;

export const isBedRoom = (room: { category_name: string } | null) =>
  Boolean(room && ["DM", "DORMITORY", "HALL"].includes(
    room.category_name.trim().toUpperCase().replace(/[\s-]+/g, "_")
  ));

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
