export const BOOKING_CHECK_IN_TIME = "13:00";
export const BOOKING_CHECK_OUT_TIME = "13:00";
export const BOOKING_TIME_ZONE = "Asia/Kolkata";
export const isBookingTime = (value: unknown): value is string =>
  typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

export function arrivalEligibilitySql(localNow: string, arrivalDate: string, expectedTime: string, fallbackTime: string) {
  const cutoff = `(CASE WHEN ${expectedTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    THEN ${expectedTime} ELSE ${fallbackTime} END)::time`;
  return `${localNow} >= (${arrivalDate} + ${cutoff}) AS check_in_available,
    ${localNow}::date = ${arrivalDate} AND ${localNow}::time < ${cutoff} AS pre_check_in_available`;
}
