const ist = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

export const formatTime = (value: string | null) =>
  value ? `${ist.format(new Date(value))} IST` : "Not recorded";

export const formatMoney = (value: number | string | null) =>
  value == null ? "Not recorded" : `₹${Number(value).toLocaleString("en-IN", {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  })}`;
