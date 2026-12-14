export const BOOKING_CHECK_IN_TIME = "13:00";
export const BOOKING_CHECK_OUT_TIME = "13:00";
export const BOOKING_TIME_ZONE = "Asia/Kolkata";
export const isBookingTime = (value: unknown): value is string =>
  typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
