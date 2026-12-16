import { getRoomFinancialReport, type RoomFinancialAmounts, type RoomFinancialReport } from "./roomFinancialReport.js";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { pool } from "../config/db.js";
import {
  FIRST_FINANCIAL_YEAR_START,
  getUpcomingAdvanceBookings,
  buildLiveDailyReportSnapshot,
  dailyRelationshipColumns,
  persistDailyReportSnapshot,
  type DailyReportSnapshot,
  type DailyReportType,
  type UpcomingAdvanceBooking,
} from "./dailyReport.js";

const execFile = promisify(execFileCallback);
const businessTimeZone = "Asia/Kolkata";
const reportRoot = "C:\\ESM_REST_HOUSE\\ESM_REPORT";

const reportDirectories: Record<DailyReportType | "ANNUAL", string> = {
  DAILY: path.join(reportRoot, "Daily Report"),
  WEEKLY: path.join(reportRoot, "Weekly Report"),
  MONTHLY: path.join(reportRoot, "Monthly Report"),
  ANNUAL: path.join(reportRoot, "Annually Report"),
};

const escapeHtml = (value: unknown): string =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const money = (value: number): string =>
  `₹${Number(value || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const dateLabel = (value: string): string =>
  new Date(`${value.slice(0, 10)}T12:00:00+05:30`).toLocaleDateString(
    "en-IN",
    { timeZone: businessTimeZone, day: "2-digit", month: "short", year: "numeric" }
  );

const dateTimeLabel = (value: string): string =>
  new Date(value).toLocaleString("en-IN", {
    timeZone: businessTimeZone,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

const table = (headers: string[], rows: string[][]): string => `
  <table>
    <thead><tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr></thead>
    <tbody>${rows.length
      ? rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")
      : `<tr><td colspan="${headers.length}" class="empty">No records</td></tr>`}
    </tbody>
  </table>`;

const upcomingTable = (bookings: UpcomingAdvanceBooking[]): string =>
  table(
    ["Booking No.", "Booking / Guests", "Status", "Stay", "Room / Bed", "Booking Amount", "Amount Paid"],
    bookings.map((booking) => [
      escapeHtml(booking.bookingReference),
      `<strong>${escapeHtml(booking.serviceMember)}</strong><br>${escapeHtml(booking.guests)} (${booking.guestCount})`,
      `${escapeHtml(booking.bookingStatus)} / ${escapeHtml(booking.approvalStatus)}`,
      `${escapeHtml(dateLabel(booking.checkInDate))} · ${escapeHtml(booking.checkInTime)}<br>– ${escapeHtml(dateLabel(booking.checkOutDate))} · ${escapeHtml(booking.checkOutTime)}`,
      escapeHtml(booking.roomDetails),
      money(booking.bookingAmount),
      money(booking.amountPaid),
    ])
  );

const htmlDocument = (title: string, body: string): string => `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
@page { size: A4 portrait; margin: 10mm; }
* { box-sizing: border-box; }
body { color: #172b4d; font: 10px Arial, sans-serif; margin: 0; }
h1 { font-size: 17px; margin: 0 0 5px; text-align: center; }
h2 { background: #eaf0f5; border: 1px solid #667085; break-after: avoid; font-size: 11px; margin: 15px 0 0; padding: 6px; text-align: center; }
p { margin: 4px 0; }
.header { border-bottom: 1px solid #8090a2; margin-bottom: 10px; padding-bottom: 8px; text-align: center; }
.meta { color: #4b5d72; }
table { border-collapse: collapse; font-size: 9px; margin: 0; table-layout: fixed; width: 100%; }
th, td { border: 1px solid #788698; overflow-wrap: anywhere; padding: 4px 5px; text-align: center; vertical-align: top; }
thead { display: table-header-group; }
thead th { background: #f1f5f9; font-weight: 700; }
tbody tr { break-inside: avoid; }
td:first-child { text-align: left; }
.empty { color: #667085; text-align: center !important; }
.summary { border: 1px solid #788698; display: flex; justify-content: space-around; margin-top: 8px; padding: 7px; }
.summary span { font-weight: 700; }
.note { color: #667085; font-size: 8px; margin-top: 16px; text-align: right; }
</style></head><body>${body}</body></html>`;

const dailyHtml = (
  snapshot: DailyReportSnapshot,
  upcomingBookings: UpcomingAdvanceBooking[],
  generationNote = "Generated automatically at 9:00 PM · ESM Rest House"
): string => {
  const typeLabel = snapshot.reportType[0] + snapshot.reportType.slice(1).toLowerCase();
  const occupancyColumns = snapshot.reportType === "DAILY"
    ? dailyRelationshipColumns.map(([key, label]) => ({
        label,
        count: (row: DailyReportSnapshot["totals"]) => row.relationships?.[key] ?? 0,
      }))
    : [
        { label: "Male", count: (row: DailyReportSnapshot["totals"]) => row.male },
        { label: "Female", count: (row: DailyReportSnapshot["totals"]) => row.female },
        { label: "Child", count: (row: DailyReportSnapshot["totals"]) => row.children },
        { label: "Guest (Other)", count: (row: DailyReportSnapshot["totals"]) => row.otherGuests ?? 0 },
      ];
  const roomRows = snapshot.rooms.map((room) => [
    escapeHtml(room.roomNumber),
    escapeHtml(room.category),
    ...occupancyColumns.map(({ count }) => String(count(room))),
    String(room.guests),
    money(room.amount),
  ]);
  const genderTotals = snapshot.reportType === "DAILY" && snapshot.genderTotals
    ? `<div class="summary"><span>Total Male: ${snapshot.genderTotals.male}</span><span>Total Female: ${snapshot.genderTotals.female}</span></div>`
    : "";
  const activityRows = snapshot.activity.map((event) => [
    escapeHtml(dateTimeLabel(event.eventTime)),
    event.eventType === "CHECK_IN" ? "Check-in" : "Check-out",
    escapeHtml(event.bookingReference),
    escapeHtml(event.guestName),
    `${escapeHtml(event.roomNumber)}${event.bedNumber === null ? "" : ` / Bed ${event.bedNumber}`}`,
    escapeHtml(event.handledBy || "—"),
    escapeHtml(event.remarks || "—"),
  ]);
  const feedbackRows = snapshot.feedback.map((item) => [
    escapeHtml(item.booking_reference),
    escapeHtml(item.service_name || "—"),
    String(item.staff_rating ?? "—"),
    String(item.housekeeping_rating ?? "—"),
    String(item.facilities_rating ?? "—"),
    String(item.food_rating ?? "—"),
    String(item.overall_rating ?? "—"),
    escapeHtml(item.feedback_status === "SKIPPED" ? "Skipped" : item.comments || "—"),
  ]);
  const sections = [
    `<header class="header"><h1>${escapeHtml(typeLabel.toUpperCase())} REPORT · ESM REST HOUSE</h1><p>AS ON: ${escapeHtml(dateLabel(snapshot.reportDate))}</p><p class="meta">REPORTING PERIOD: ${escapeHtml(dateTimeLabel(snapshot.periodStart))} – ${escapeHtml(dateTimeLabel(snapshot.periodEnd))}</p></header>`,
    `<h2>ROOM-WISE OCCUPANCY</h2>${table(["Room", "Category", ...occupancyColumns.map(({ label }) => label), "Total Guests", "Amount"], roomRows)}<div class="summary">${occupancyColumns.map(({ label, count }) => `<span>${label}: ${count(snapshot.totals)}</span>`).join("")}<span>Total guests: ${snapshot.totals.guests}</span><span>Amount: ${money(snapshot.totals.amount)}</span></div>${genderTotals}`,
    `<h2>CHECK-IN / CHECK-OUT ACTIVITY</h2>${table(["Time", "Action", "Booking", "Guest", "Room / Bed", "Handled by", "Remarks"], activityRows)}`,
    `<h2>UPCOMING / ADVANCE BOOKINGS</h2>${upcomingTable(upcomingBookings)}`,
  ];
  if (snapshot.reportType === "MONTHLY") {
    sections.push(`<h2>MONTHLY COLLECTION SUMMARY</h2>${table(["Cash", "UPI", "Online", "Cheque", "Total"], [[money(snapshot.payments.cash), money(snapshot.payments.upi), money(snapshot.payments.online), money(snapshot.payments.cheque), money(snapshot.payments.total)]])}`);
  }
  if (snapshot.feedback.length > 0) {
    sections.push(`<h2>CHECK-OUT GUEST FEEDBACK</h2>${table(["Booking", "Booking Person", "Staff", "Housekeeping", "Facilities", "Food", "Overall", "Comments / Status"], feedbackRows)}`);
  }
  sections.push(`<p class="note">${escapeHtml(generationNote)}</p>`);
  return htmlDocument(`${typeLabel} Report ${snapshot.reportDate}`, sections.join("\n"));
};

export const roomOccupancyReportHtml = (report: RoomFinancialReport): string => {
  const columns = ["Room", "Occupancy / Days", "Online / UPI", "Cash", "Cheque", "Other",
    "Total Receipts", "Cancellation Refunds", "Net Receipts"];
  const amounts = (row: RoomFinancialAmounts) => [
    row.online, row.cash, row.cheque, row.other, row.totalReceipts,
    row.cancellationRefunds, row.netReceipts,
  ].map(money);
  const rows = report.rooms.map((room) => [
    escapeHtml(room.roomNumber), `${room.occupiedDays} / ${room.periodDays}`, ...amounts(room),
  ]);
  if (report.unallocated.totalReceipts || report.unallocated.cancellationRefunds) {
    rows.push(["Unallocated", "&mdash;", ...amounts(report.unallocated)]);
  }
  const footer = [
    "All Rooms", `${report.totals.occupiedDays} / ${report.totals.availableRoomDays}`, ...amounts(report.allocated),
  ];
  const occupancyTable = table(columns, rows).replace("</table>",
    `<tfoot><tr>${footer.map((value) => `<td>${value}</td>`).join("")}</tr></tfoot></table>`
  );
  const period = `${dateLabel(report.periodStart)} &ndash; ${dateLabel(report.periodEnd)}`;
  const financialYear = report.financialYearStart
    ? ` &middot; FY ${report.financialYearStart}&ndash;${report.financialYearStart + 1}` : "";
  const title = "Room Occupancy and Receipts";
  return htmlDocument(title, `
    <style>
      .room-occupancy th { background: #173451; color: #fff; }
      .room-occupancy tbody tr:nth-child(even) { background: #f5f8fb; }
      .room-occupancy td:nth-child(7) { background: #dbf0eb; font-weight: bold; }
      .room-occupancy tfoot { background: #dce7f2; font-weight: bold; }
    </style>
    <header class="header"><h1>${title}</h1><p>${report.periodType}${financialYear}</p>
      <p>${period} &middot; ${report.periodDays} days</p></header>
    <div class="room-occupancy">${occupancyTable}</div>
    <div class="summary"><strong>Net Receipts</strong>
      <span>${money(report.totals.totalReceipts)} received &minus;
        ${money(report.totals.cancellationRefunds)} refunded = ${money(report.totals.netReceipts)}</span></div>
  `);
};

const getEdgeExecutable = (): string => {
  const candidates = [
    process.env["ProgramFiles(x86)"] && path.join(process.env["ProgramFiles(x86)"]!, "Microsoft", "Edge", "Application", "msedge.exe"),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  const edge = candidates.find(existsSync);
  if (!edge) {
    throw new Error("Microsoft Edge is required to generate scheduled report PDFs.");
  }
  return edge;
};

const savePdf = async (outputPath: string, html: string): Promise<void> => {
  await mkdir(path.dirname(outputPath), { recursive: true });
  try {
    const existing = await stat(outputPath);
    if (existing.size > 1024) return;
    await unlink(outputPath);
  } catch {
    // The report has not been exported yet.
  }

  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "esm-report-"));
  const htmlPath = path.join(tempDirectory, "report.html");
  const profilePath = path.join(tempDirectory, "edge-profile");
  try {
    await writeFile(htmlPath, html, "utf8");
    await execFile(getEdgeExecutable(), [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-pdf-header-footer",
      `--user-data-dir=${profilePath}`,
      `--print-to-pdf=${outputPath}`,
      pathToFileURL(htmlPath).href,
    ], { windowsHide: true, timeout: 120_000 });
    const generated = await stat(outputPath);
    if (generated.size < 1024) {
      throw new Error(`Generated PDF is unexpectedly small: ${outputPath}`);
    }
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
};

const outputFile = (type: DailyReportType, date: string): string => {
  if (type === "MONTHLY") {
    return path.join(reportDirectories.MONTHLY, `Monthly Report - ${date.slice(0, 7)}.pdf`);
  }
  if (type === "WEEKLY") {
    return path.join(reportDirectories.WEEKLY, `Weekly Report - ${date}.pdf`);
  }
  return path.join(reportDirectories.DAILY, `Daily Report - ${date}.pdf`);
};

export const exportDailyReportPreview = async (
  reportDate: string
): Promise<string> => {
  const parsedDate = new Date(`${reportDate}T00:00:00.000Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(reportDate) ||
    Number.isNaN(parsedDate.getTime()) ||
    parsedDate.toISOString().slice(0, 10) !== reportDate
  ) {
    throw new Error("A valid report date in YYYY-MM-DD format is required.");
  }

  const clock = await pool.query<{ today: string }>(`
    SELECT (CURRENT_TIMESTAMP AT TIME ZONE '${businessTimeZone}')::DATE::TEXT AS today
  `);
  if (reportDate !== clock.rows[0]?.today) {
    throw new Error("A live report preview can only be generated for today.");
  }

  const snapshot = await buildLiveDailyReportSnapshot(reportDate);
  const upcomingBookings = await getUpcomingAdvanceBookings();
  const timestamp = snapshot.generatedAt.replace(/[:.]/g, "-");
  const destination = path.join(
    reportDirectories.DAILY,
    `Daily Report - ${reportDate} - INTERIM ${timestamp}.pdf`
  );
  const generationNote =
    `Interim snapshot generated at ${dateTimeLabel(snapshot.generatedAt)} · ` +
    "official report is generated at 9:00 PM";

  await savePdf(
    destination,
    dailyHtml(snapshot, upcomingBookings, generationNote)
  );
  return destination;
};

const ensureDailySnapshotExported = async (
  reportDate: string,
  type: DailyReportType
): Promise<void> => {
  const destination = outputFile(type, reportDate);
  try {
    if ((await stat(destination)).size > 1024) return;
  } catch {
    // Export missing report below.
  }
  const html = type === "DAILY"
    ? dailyHtml(await persistDailyReportSnapshot(reportDate, type), await getUpcomingAdvanceBookings())
    : roomOccupancyReportHtml(await getRoomFinancialReport(type, reportDate, undefined));
  await savePdf(destination, html);
  console.info(`Saved ${type} report PDF: ${destination}`);
};

const firstSundayOnOrAfter = (date: string): string => {
  const value = new Date(`${date}T12:00:00Z`);
  const daysUntilSunday = (7 - value.getUTCDay()) % 7;
  value.setUTCDate(value.getUTCDate() + daysUntilSunday);
  return value.toISOString().slice(0, 10);
};

const dateAfter = (date: string, days = 1): string => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

const monthEnd = (date: string): string => {
  const [year, month] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
};

export const exportDueReportPdfs = async (): Promise<void> => {
  const schedule = await pool.query<{
    activation_date: string;
    completed_through: string;
  }>(`
    SELECT
      (activated_at AT TIME ZONE '${businessTimeZone}')::DATE::TEXT AS activation_date,
      CASE
        WHEN (CURRENT_TIMESTAMP AT TIME ZONE '${businessTimeZone}')::TIME >= TIME '21:00'
          THEN (CURRENT_TIMESTAMP AT TIME ZONE '${businessTimeZone}')::DATE::TEXT
        ELSE ((CURRENT_TIMESTAMP AT TIME ZONE '${businessTimeZone}')::DATE - 1)::TEXT
      END AS completed_through
    FROM daily_report_scheduler_state
    WHERE id = 1
  `);
  const { activation_date: activationDate, completed_through: completedThrough } = schedule.rows[0];
  if (completedThrough < activationDate) return;

  let dailyDate = activationDate;
  while (dailyDate <= completedThrough) {
    await ensureDailySnapshotExported(dailyDate, "DAILY");
    dailyDate = dateAfter(dailyDate);
  }

  let weeklyDate = firstSundayOnOrAfter(activationDate);
  while (weeklyDate <= completedThrough) {
    await ensureDailySnapshotExported(weeklyDate, "WEEKLY");
    weeklyDate = dateAfter(weeklyDate, 7);
  }

  let monthlyDate = monthEnd(activationDate);
  while (monthlyDate <= completedThrough) {
    await ensureDailySnapshotExported(monthlyDate, "MONTHLY");
    const [year, month] = monthlyDate.split("-").map(Number);
    monthlyDate = new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10);
  }

  const completedDate = new Date(`${completedThrough}T12:00:00Z`);
  const currentYear = completedDate.getUTCFullYear();
  const annualStart = completedThrough >= `${currentYear}-03-31`
    ? currentYear - 1
    : currentYear - 2;
  if (annualStart < FIRST_FINANCIAL_YEAR_START) return;
  const annualDestination = path.join(
    reportDirectories.ANNUAL,
    `Annual Report - FY ${annualStart}-${annualStart + 1}.pdf`
  );
  try {
    if ((await stat(annualDestination)).size > 1024) return;
  } catch {
    // Export the latest completed financial year below.
  }
  const annual = await getRoomFinancialReport("ANNUAL", undefined, annualStart);
  await savePdf(annualDestination, roomOccupancyReportHtml(annual));
  console.info(`Saved ANNUAL report PDF: ${annualDestination}`);
};
