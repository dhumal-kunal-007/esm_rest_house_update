import { isWholeRoomCategory } from "./accommodationType.js";

export function isLateCheckoutChargeable(categoryName: string | null | undefined) {
  return isWholeRoomCategory(categoryName);
}
