const displayDate = (value: string) => value.slice(0, 10).split("-").reverse().join("-");

const scheduledTimestamp = (value: string): number | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?$/.exec(value);
  if (!match) return null;

  const [, yearText, monthText, dayText, hourText, minuteText, secondText = "0"] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }

  return date.getTime() +
    (Number(hourText) * 3600 + Number(minuteText) * 60 + Number(secondText)) * 1000;
};

export const calculateAccommodationDays = (checkIn: string, checkOut: string): number => {
  const checkInTimestamp = scheduledTimestamp(checkIn);
  const checkOutTimestamp = scheduledTimestamp(checkOut);
  if (checkInTimestamp === null || checkOutTimestamp === null || checkOutTimestamp < checkInTimestamp) {
    return 0;
  }

  return Math.max(1, Math.ceil((checkOutTimestamp - checkInTimestamp) / 86_400_000));
};

export const formatExpectedStay = (date?: string | null, time?: string | null) =>
  date ? `${displayDate(date)} · ${time?.match(/^(?:[01]\d|2[0-3]):[0-5]\d/)?.[0] ?? "13:00"}` : "Not available";

export const formatActualStay = (localTimestamp?: string | null) => {
  if (!localTimestamp) return "Not available";
  const time = localTimestamp.slice(11, 19);
  return time ? `${displayDate(localTimestamp)} · ${time}` : displayDate(localTimestamp);
};
