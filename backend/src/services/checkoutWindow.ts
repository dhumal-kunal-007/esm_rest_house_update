import { BOOKING_CHECK_OUT_TIME } from "./bookingSchedule.js";
import { CHECKOUT_GRACE_MINUTES } from "./delayedCheckoutFine.js";

export const getCheckoutWindow = (checkoutDate: string, checkoutAt: Date) => {
  const startsAt = new Date(`${checkoutDate}T00:00:00+05:30`);
  const dueAt = new Date(`${checkoutDate}T${BOOKING_CHECK_OUT_TIME}:00+05:30`);
  const graceEndsAt = new Date(dueAt.getTime() + CHECKOUT_GRACE_MINUTES * 60_000);
  const type = checkoutAt < startsAt
    ? "PRE_CHECKOUT"
    : checkoutAt > graceEndsAt ? "DELAYED_CHECKOUT" : "SCHEDULED";

  return { type, dueAt, inGracePeriod: checkoutAt > dueAt && checkoutAt <= graceEndsAt };
};
