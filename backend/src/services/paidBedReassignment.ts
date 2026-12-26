import { isBedwiseAccommodation } from "./accommodationType.js";

export type PaidBedReassignment = {
  previousRoomId: string;
  previousBedId: string | null;
  roomId: string;
  bedId: string | null;
  previousGuestType: string | null;
  guestType: string | null;
  approvalStatus: string;
  category: string;
  acceptedGuestCount: number;
  requiredGuestCount: number;
  totalPaid: number;
};

export function canReassignPaidBed(selection: PaidBedReassignment) {
  return Boolean(
    selection.previousBedId &&
    selection.bedId &&
    selection.previousBedId !== selection.bedId &&
    selection.previousRoomId === selection.roomId &&
    selection.guestType !== null &&
    selection.previousGuestType === selection.guestType &&
    selection.approvalStatus === "APPROVED" &&
    isBedwiseAccommodation(selection.category) &&
    selection.acceptedGuestCount === selection.requiredGuestCount &&
    Number.isFinite(selection.totalPaid) &&
    selection.totalPaid > 0
  );
}
