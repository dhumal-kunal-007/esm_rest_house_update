import { BOOKING_CHECK_OUT_TIME } from "./bookingSchedule.js";
import { CHECKOUT_GRACE_MINUTES } from "./delayedCheckoutFine.js";

export const getCheckoutWindow = (
  checkoutDate: string,
  checkoutAt: Date,
  checkoutTime = BOOKING_CHECK_OUT_TIME,
  graceMinutes = CHECKOUT_GRACE_MINUTES,
) => {
  const startsAt = new Date(`${checkoutDate}T00:00:00+05:30`);
  const normalizedTime = checkoutTime.match(/^(?:[01]\d|2[0-3]):[0-5]\d/)?.[0] ?? BOOKING_CHECK_OUT_TIME;
  const dueAt = new Date(`${checkoutDate}T${normalizedTime}:00+05:30`);
  const graceEndsAt = new Date(dueAt.getTime() + graceMinutes * 60_000);
  const type = checkoutAt < startsAt
    ? "PRE_CHECKOUT"
    : checkoutAt > graceEndsAt ? "DELAYED_CHECKOUT" : "SCHEDULED";

  return { type, dueAt, inGracePeriod: checkoutAt > dueAt && checkoutAt <= graceEndsAt };
};
