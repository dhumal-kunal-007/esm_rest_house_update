const displayDate = (value: string) => value.slice(0, 10).split("-").reverse().join("-");

export const formatExpectedStay = (date?: string | null, time?: string | null) =>
  date ? `${displayDate(date)} · ${time?.match(/^(?:[01]\d|2[0-3]):[0-5]\d/)?.[0] ?? "13:00"}` : "Not available";

export const formatActualStay = (localTimestamp?: string | null) => {
  if (!localTimestamp) return "Not available";
  const time = localTimestamp.slice(11, 19);
  return time ? `${displayDate(localTimestamp)} · ${time}` : displayDate(localTimestamp);
};
