import { apiFetch } from "./api";

interface ReportRoom {
  roomNumber: string;
  category: string;
  male: number;
  female: number;
  children: number;
  otherGuests: number;
  guests: number;
  amount: number;
}

interface DailyReportResponse {
  success: boolean;
  reportDate: string;
  periodStart: string;
  periodEnd: string;
  rooms: ReportRoom[];
  totals: {
    male: number;
    female: number;
    children: number;
    otherGuests: number;
    guests: number;
    amount: number;
  };
  payments: {
    cash: number;
    upi: number;
    online: number;
    cheque: number;
    total: number;
  };
  activity: Array<{
    eventType: "CHECK_IN" | "CHECK_OUT";
    eventTime: string;
    bookingReference: string;
    guestName: string;
    roomNumber: string;
    bedNumber: number | null;
  }>;
  message?: string;
}

const escapeHtml = (value: unknown): string =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const formatDateTime = (value: string): string =>
  value
    ? new Date(value).toLocaleString("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "-";

const formatMoney = (value: number): string =>
  `₹${Number(value || 0).toLocaleString("en-IN", {
    maximumFractionDigits: 2,
  })}`;

const buildReportHtml = (report: DailyReportResponse): string => {
  const roomRows = report.rooms
    .map(
      (room) => `
        <tr>
          <td>${escapeHtml(room.roomNumber)}</td>
          <td>${escapeHtml(room.category)}</td>
          <td>${room.male}</td>
          <td>${room.female}</td>
          <td>${room.children}</td>
          <td>${room.otherGuests}</td>
          <td>${room.guests}</td>
          <td>${formatMoney(room.amount)}</td>
        </tr>`
    )
    .join("");

  const activityRows = report.activity
    .map(
      (item) => `
        <tr>
          <td>${item.eventType === "CHECK_IN" ? "Check-in" : "Check-out"}</td>
          <td>${formatDateTime(item.eventTime)}</td>
          <td>${escapeHtml(item.bookingReference)}</td>
          <td>${escapeHtml(item.guestName)}</td>
          <td>${escapeHtml(item.roomNumber)}${item.bedNumber ? ` / Bed ${item.bedNumber}` : ""}</td>
        </tr>`
    )
    .join("");

  return `
    <!doctype html>
    <html>
      <head>
        <meta charset="utf-8">
        <title>Daily Report ${escapeHtml(report.reportDate)}</title>
        <style>
          body { font-family: Arial, sans-serif; color: #1f2d22; margin: 28px; }
          h1, h2 { color: #355d3b; }
          h1 { margin-bottom: 4px; }
          p { margin-top: 4px; color: #59675a; }
          table { width: 100%; border-collapse: collapse; margin: 12px 0 22px; }
          th, td { border: 1px solid #aebbad; padding: 7px; font-size: 11px; text-align: left; }
          th { background: #edf4eb; }
          .summary { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
          .summary div { padding: 10px; border: 1px solid #d5ddd2; background: #f8faf7; }
          .summary strong { display: block; color: #355d3b; font-size: 16px; }
        </style>
      </head>
      <body>
        <h1>ESM Rest House · Daily Report</h1>
        <p>Report date: ${escapeHtml(report.reportDate)} · Period: ${formatDateTime(report.periodStart)} to ${formatDateTime(report.periodEnd)}</p>
        <div class="summary">
          <div>Male<strong>${report.totals.male}</strong></div>
          <div>Female<strong>${report.totals.female}</strong></div>
          <div>Children<strong>${report.totals.children}</strong></div>
          <div>Guests<strong>${report.totals.guests}</strong></div>
        </div>
        <h2>Room Occupancy</h2>
        <table>
          <thead><tr><th>Room</th><th>Category</th><th>M</th><th>F</th><th>C</th><th>G</th><th>Total</th><th>Amount</th></tr></thead>
          <tbody>${roomRows || '<tr><td colspan="8">No occupancy records.</td></tr>'}</tbody>
        </table>
        <h2>Payments</h2>
        <table>
          <tbody>
            <tr><th>Cash</th><td>${formatMoney(report.payments.cash)}</td><th>UPI</th><td>${formatMoney(report.payments.upi)}</td></tr>
            <tr><th>Online</th><td>${formatMoney(report.payments.online)}</td><th>Cheque</th><td>${formatMoney(report.payments.cheque)}</td></tr>
            <tr><th>Total</th><td colspan="3"><strong>${formatMoney(report.payments.total)}</strong></td></tr>
          </tbody>
        </table>
        <h2>Check-in / Check-out Activity</h2>
        <table>
          <thead><tr><th>Type</th><th>Time</th><th>Booking</th><th>Guest</th><th>Room</th></tr></thead>
          <tbody>${activityRows || '<tr><td colspan="5">No activity records.</td></tr>'}</tbody>
        </table>
      </body>
    </html>`;
};

const localDate = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate()
  ).padStart(2, "0")}`;

export const scheduleDailyReportPdfAutoSave = (): (() => void) => {
  if (!window.electronAPI) return () => undefined;

  let timeout: number | undefined;
  let cancelled = false;

  const saveForDate = async (date: string) => {
    const storageKey = `esm:auto-daily-report-pdf:${date}`;
    if (window.localStorage.getItem(storageKey)) return;
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/dashboard/daily-report?date=${date}&period=daily`,
        { cache: "no-store" }
      );
      const report = (await response.json()) as DailyReportResponse;
      if (!response.ok || !report.success) {
        throw new Error(report.message || "Unable to load the daily report.");
      }
      await window.electronAPI?.saveReportPdf(
        `DAILY-Report-${date}`,
        buildReportHtml(report)
      );
      window.localStorage.setItem(storageKey, "saved");
    } catch (error) {
      console.error("Automatic daily report PDF save failed:", error);
    }
  };

  const scheduleNext = () => {
    const now = new Date();
    const next = new Date(now);
    next.setHours(21, 0, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    timeout = window.setTimeout(() => {
      if (cancelled) return;
      void saveForDate(localDate(new Date())).finally(scheduleNext);
    }, next.getTime() - now.getTime());
  };

  const now = new Date();
  if (now.getHours() >= 21) {
    void saveForDate(localDate(now)).finally(scheduleNext);
  } else {
    scheduleNext();
  }
  return () => {
    cancelled = true;
    if (timeout !== undefined) window.clearTimeout(timeout);
  };
};
