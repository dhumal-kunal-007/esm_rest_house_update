export const isFinalBookingReference = (value: unknown): value is string =>
    typeof value === "string" && /^ESM-[0-9]{12,}$/.test(value);

export const isBillNumber = (value: unknown): value is string =>
    isFinalBookingReference(value) || (typeof value === "string" && /^[0-9]{8}$/.test(value));
