import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../api";
import AppModal from "../components/AppModal";
import BrandLogo from "../components/BrandLogo";
import { useLanguage } from "../i18n/LanguageContext";
import type { User } from "../App";

const relationshipColumns = [
  ["self", "Self", "स्वतः"],
  ["spouse", "Spouse", "जोडीदार"],
  ["mother", "Mother", "आई"],
  ["father", "Father", "वडील"],
  ["child", "Child", "बालक"],
  ["guest", "Guest", "अतिथी"],
] as const;
type RelationshipCounts = Record<(typeof relationshipColumns)[number][0], number>;

interface DailyReportRoom extends OccupancyTotals {
  roomId: string;
  roomNumber: string;
  category: string;
  advanceAmount?: number;
  additionalAmount?: number;
}

interface UpcomingAdvanceBooking {
  bookingReference: string;
  serviceMember: string;
  guests: string;
  bookingStatus: string;
  approvalStatus: string;
  checkInDate: string;
  checkOutDate: string;
  checkInTime: string;
  checkOutTime: string;
  roomDetails: string;
  guestCount: number;
  bookingAmount: number;
  amountPaid: number;
}

interface OccupancyTotals {
  relationships?: RelationshipCounts;
  male: number;
  female: number;
  children: number;
  otherGuests: number;
  guests: number;
  amount: number;
}

interface DailyReportData {
  success: boolean;
  reportType: "DAILY" | "WEEKLY" | "MONTHLY";
  reportDate: string;
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  snapshotSaved: boolean;
  upcomingAdvanceBookings?: UpcomingAdvanceBooking[];
  rooms: DailyReportRoom[];
  totals: OccupancyTotals;
  genderTotals?: { male: number; female: number };
  activity: {
    eventType: "CHECK_IN" | "CHECK_OUT";
    eventTime: string;
    bookingReference: string;
    guestName: string;
    roomNumber: string;
    bedNumber: number | null;
    handledBy: string | null;
    remarks: string | null;
  }[];
  feedback: CheckoutFeedbackReportRow[];
  payments: {
    cash: number;
    upi: number;
    online: number;
    cheque: number;
    total: number;
    regular: { cash: number; upi: number; online: number; cheque: number; total: number };
    creditMemoSettlement: { cash: number; upi: number; online: number; cheque: number; total: number };
  };
  summaries: {
    acVacantRooms: number;
    nonAcVacantRooms: number;
    acOccupancy: OccupancyTotals;
    dormitoryOccupancy: OccupancyTotals;
  };
  message?: string;
}

type ReportType = DailyReportData["reportType"] | "ANNUAL";

interface AnnualGuestCounts {
  male: number;
  female: number;
  children: number;
  otherGuests: number;
  total: number;
}

interface AnnualReportMonth {
  monthStart: string;
  cashTotal: number;
  upiTotal: number;
  totalCollection: number;
  checkIns: AnnualGuestCounts;
  checkOuts: AnnualGuestCounts;
}

interface AnnualReportData {
  success: boolean;
  financialYearStart: number;
  periodStart: string;
  periodEnd: string;
  upcomingAdvanceBookings: UpcomingAdvanceBooking[];
  monthly: AnnualReportMonth[];
  totals: {
    cash: number;
    upi: number;
    totalCollection: number;
    checkIns: AnnualGuestCounts;
    checkOuts: AnnualGuestCounts;
  };
}

interface RoomFinancialAmounts {
  online: number;
  cash: number;
  cheque: number;
  other: number;
  totalReceipts: number;
  cancellationRefunds: number;
  netReceipts: number;
}

interface RoomFinancialReportData {
  success: boolean;
  periodType: "WEEKLY" | "MONTHLY" | "ANNUAL";
  periodStart: string;
  periodEnd: string;
  periodDays: number;
  financialYearStart?: number;
  rooms: Array<RoomFinancialAmounts & {
    roomId: string;
    roomNumber: string;
    categoryName: string;
    occupiedDays: number;
    periodDays: number;
  }>;
  unallocated: RoomFinancialAmounts;
  allocated: RoomFinancialAmounts;
  relationshipTotals: RelationshipCounts;
  currentOccupantTotals?: RelationshipCounts;
  totals: RoomFinancialAmounts & {
    occupiedDays: number;
    availableRoomDays: number;
  };
  collectionBreakdown: {
    regularBooking: { online: number; cash: number; cheque: number; other: number; totalReceipts: number };
    creditMemoSettlement: { online: number; cash: number; cheque: number; other: number; totalReceipts: number };
  };
  notes: string[];
}

interface CheckoutFeedbackReportRow {
  booking_id: string;
  booking_reference: string;
  service_name: string | null;
  staff_rating: number | null;
  housekeeping_rating: number | null;
  facilities_rating: number | null;
  food_rating: number | null;
  overall_rating: number | null;
  comments: string | null;
  feedback_status: "SUBMITTED" | "SKIPPED";
  submitted_at: string;
}

interface MonthlyPaymentTransaction {
  paymentDate: string;
  paymentTime: string;
  bookingReference: string;
  guestName: string;
  amount: number;
}

interface MonthlyPaymentPrintData {
  method: "CASH" | "UPI";
  transactions: MonthlyPaymentTransaction[];
  total: number;
  monthLabel: string;
  monthDate: string;
}

interface DailyReportProps {
  user: User;
  onBack: () => void;
  onFinancialReport: () => void;
  initialReportType: ReportType;
}

const getLocalDateValue = (): string => {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const FIRST_FINANCIAL_YEAR_START = 2026;
const financialYearDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
});

const getCurrentFinancialYearStart = (): number => {
  const parts = financialYearDate.formatToParts(new Date());
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  return month >= 4 ? year : year - 1;
};

const normalizeCategory = (value: string): string =>
  value.toUpperCase().replace(/[\s_-]/g, "");

function DailyReport({ user, onBack, onFinancialReport, initialReportType }: DailyReportProps) {
  const { language } = useLanguage();
  const today = getLocalDateValue();
  const currentFinancialYearStart = getCurrentFinancialYearStart();
  const [reportType, setReportType] = useState<ReportType>(initialReportType);
  const [date, setDate] = useState(today);
  const [selectedFinancialYear, setSelectedFinancialYear] = useState<number | null>(null);
  const financialYearStart = selectedFinancialYear ?? currentFinancialYearStart;
  const [report, setReport] = useState<DailyReportData | null>(null);
  const [annualReport, setAnnualReport] =
    useState<AnnualReportData | null>(null);
  const [roomFinancialReport, setRoomFinancialReport] =
    useState<RoomFinancialReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshCounter, setRefreshCounter] = useState(0);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [paymentPrint, setPaymentPrint] =
    useState<MonthlyPaymentPrintData | null>(null);
  const [annualPaymentDetails, setAnnualPaymentDetails] =
    useState<MonthlyPaymentPrintData | null>(null);
  const [annualPaymentLoading, setAnnualPaymentLoading] =
    useState<string | null>(null);
  const [printingPaymentMethod, setPrintingPaymentMethod] =
    useState<"CASH" | "UPI" | null>(null);
  const hasReport = useRef(false);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setRefreshCounter((current) => current + 1);
    }, 30_000);

    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const loadReport = async () => {
      if (!hasReport.current) {
        setLoading(true);
      }
      setError("");
      try {
        const endpoint = reportType === "DAILY"
          ? `http://localhost:5000/api/dashboard/daily-report?date=${encodeURIComponent(date)}&period=daily`
          : reportType === "ANNUAL"
            ? `http://localhost:5000/api/dashboard/room-financial-report?period=annual&start_year=${financialYearStart}`
            : `http://localhost:5000/api/dashboard/room-financial-report?date=${encodeURIComponent(date)}&period=${reportType.toLowerCase()}`;
        const response = await apiFetch(endpoint, { cache: "no-store" });
        const data = await response.json();
        if (!response.ok || !data.success) {
          throw new Error(
            data.message ||
              (reportType === "DAILY"
                ? "Unable to load the daily report."
                : "Unable to load the report.")
          );
        }
        if (!cancelled) {
          if (reportType === "DAILY") {
            setReport(data as DailyReportData);
            setRoomFinancialReport(null);
            setAnnualReport(null);
          } else {
            setRoomFinancialReport(data as RoomFinancialReportData);
            setReport(null);
            setAnnualReport(null);
          }
          hasReport.current = true;
          setLastUpdated(new Date());
        }
      } catch (loadError) {
        if (!cancelled) {
          setReport(null);
          setAnnualReport(null);
          setRoomFinancialReport(null);
          hasReport.current = false;
          setError(
            loadError instanceof Error
              ? loadError.message
              : reportType === "DAILY"
                ? "Unable to load the daily report."
                : "Unable to load the report."
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void loadReport();
    return () => {
      cancelled = true;
    };
  }, [date, financialYearStart, refreshCounter, reportType]);

  useEffect(() => {
    if (!paymentPrint) return;

    const clearPaymentPrint = () => setPaymentPrint(null);
    const printTimer = window.setTimeout(() => {
      void (async () => {
        try {
          if (window.electronAPI) {
            await window.electronAPI.savePrintablePdf(
              "payment-transactions",
              `${paymentPrint.monthDate}-${paymentPrint.method}-Transactions`
            );
          }
        } catch (saveError) {
          setError(
            saveError instanceof Error
              ? saveError.message
              : "Unable to save the payment transactions PDF."
          );
        } finally {
          window.print();
        }
      })();
    }, 250);
    window.addEventListener("afterprint", clearPaymentPrint);

    return () => {
      window.clearTimeout(printTimer);
      window.removeEventListener("afterprint", clearPaymentPrint);
    };
  }, [paymentPrint]);

  const formatDate = (value: string) =>
    new Date(`${value}T12:00:00`).toLocaleDateString(
      language === "mr" ? "mr-IN" : "en-IN",
      { day: "2-digit", month: "2-digit", year: "numeric" }
    );

  const formatMonth = (value: string) =>
    new Date(`${value}T12:00:00`).toLocaleDateString(
      language === "mr" ? "mr-IN" : "en-IN",
      { month: "long", year: "numeric" }
    );

  const formatDateTime = (value: string) =>
    new Date(value).toLocaleString(
      language === "mr" ? "mr-IN" : "en-IN",
      {
        timeZone: "Asia/Kolkata",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }
    );

  const formatAmount = (amount: number) =>
    amount.toLocaleString("en-IN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

  const printPaymentTransactions = async (
    method: "CASH" | "UPI",
    monthDate = date
  ) => {
    setPrintingPaymentMethod(method);
    setError("");
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/dashboard/monthly-payment-transactions?date=${encodeURIComponent(monthDate)}&method=${method}`,
        { cache: "no-store" }
      );
      const data: {
        success: boolean;
        transactions?: MonthlyPaymentTransaction[];
        total?: number;
        message?: string;
      } = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.message || "Unable to load payment transactions.");
      }
      setPaymentPrint({
        method,
        transactions: data.transactions ?? [],
        total: Number(data.total ?? 0),
        monthLabel: formatMonth(monthDate),
        monthDate,
      });
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Unable to load payment transactions."
      );
    } finally {
      setPrintingPaymentMethod(null);
    }
  };

  const openAnnualPaymentDetails = async (
    month: AnnualReportMonth,
    method: "CASH" | "UPI"
  ) => {
    const requestKey = `${month.monthStart}-${method}`;
    setAnnualPaymentLoading(requestKey);
    setError("");
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/dashboard/monthly-payment-transactions?date=${encodeURIComponent(month.monthStart)}&method=${method}`,
        { cache: "no-store" }
      );
      const data: {
        success: boolean;
        transactions?: MonthlyPaymentTransaction[];
        total?: number;
        message?: string;
      } = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.message || "Unable to load payment transactions.");
      }
      setAnnualPaymentDetails({
        method,
        transactions: data.transactions ?? [],
        total: Number(data.total ?? 0),
        monthLabel: formatMonth(month.monthStart),
        monthDate: month.monthStart,
      });
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Unable to load payment transactions."
      );
    } finally {
      setAnnualPaymentLoading(null);
    }
  };

  const groupRooms = (side: "rooms" | "dormitory") => {
    const selected = report?.rooms ?? [];
    return selected.filter((room) => {
      const category = normalizeCategory(room.category);
      if (side === "rooms") {
        return [
          "AC",
          "VIP",
          "ACVIP",
          "NAC",
          "NONAC",
          "NONAIRCONDITIONED",
        ].includes(category);
      }
      return [
        "DM",
        "DORM",
        "DORMITORY",
        "DORMITORIES",
        "HALL",
      ].includes(category);
    });
  };

  const showRelationships = report?.reportType === "DAILY";
  const displayColumn = (english: string, marathi: string) => language === "mr" ? marathi : english;
  const columns = showRelationships
    ? relationshipColumns.map(([key, english, marathi]) => ({
        label: displayColumn(english, marathi),
        count: (totals: OccupancyTotals) => totals.relationships?.[key] ?? 0,
      }))
    : [
        { label: displayColumn("Male", "पुरुष"), count: (row: OccupancyTotals) => row.male },
        { label: displayColumn("Female", "महिला"), count: (row: OccupancyTotals) => row.female },
        { label: displayColumn("Child", "बालक"), count: (row: OccupancyTotals) => row.children },
        { label: displayColumn("Guest (Other)", "इतर अतिथी"), count: (row: OccupancyTotals) => row.otherGuests ?? 0 },
      ];
  const columnLabels = showRelationships
    ? columns.map(({ label }) => label).join(" / ")
    : "M / F / CH / G";
  const countSummary = (totals: OccupancyTotals) => columns.map(({ count }) => count(totals)).join(" / ");

  const renderRoomTable = (rooms: DailyReportRoom[], title: string) => {
    const guestTotal = rooms.reduce((total, room) => total + room.guests, 0);
    const amountTotal = rooms.reduce((total, room) => total + room.amount, 0);
    const advanceAmountTotal = rooms.reduce((total, room) => total + (room.advanceAmount ?? 0), 0);
    const additionalAmountTotal = rooms.reduce((total, room) => total + (room.additionalAmount ?? 0), 0);
    return (
      <section className={showRelationships ? "daily-report-column daily-report-relationships" : "daily-report-column"}>
        <h2>{title}</h2>
        <table>
          <thead>
            <tr>
              <th>{language === "mr" ? "खोली क्र." : "Room No"}</th>
              {columns.map(({ label }) => <th key={label}>{label}</th>)}
              <th>{language === "mr" ? "एकूण" : "Total"}</th>
              <th>{language === "mr" ? "रक्कम" : "Amt"}</th>
              {showRelationships && <th>{language === "mr" ? "आगाऊ रक्कम" : "Advance Amount"}</th>}
              {showRelationships && <th>{language === "mr" ? "अतिरिक्त रक्कम" : "Additional Amount"}</th>}
            </tr>
          </thead>
          <tbody>
            {rooms.map((room) => (
              <tr key={room.roomId}>
                <th scope="row">{room.roomNumber}</th>
                {columns.map(({ label, count }) => <td key={label}>{count(room)}</td>)}
                <td>{room.guests}</td>
                <td>{formatAmount(room.amount)}</td>
                {showRelationships && <td>{formatAmount(room.advanceAmount ?? 0)}</td>}
                {showRelationships && <td>{formatAmount(room.additionalAmount ?? 0)}</td>}
              </tr>
            ))}
            {rooms.length === 0 && (
              <tr>
                <td colSpan={columns.length + (showRelationships ? 5 : 3)} className="daily-report-empty">
                  {language === "mr" ? "खोल्या उपलब्ध नाहीत" : "No rooms configured"}
                </td>
              </tr>
            )}
            <tr className="daily-report-total-row">
              <th scope="row">{language === "mr" ? "एकूण" : "Total"}</th>
              {columns.map(({ label, count }) => (
                <td key={label}>{rooms.reduce((total, room) => total + count(room), 0)}</td>
              ))}
              <td>{guestTotal}</td>
              <td>{formatAmount(amountTotal)}</td>
              {showRelationships && <td>{formatAmount(advanceAmountTotal)}</td>}
              {showRelationships && <td>{formatAmount(additionalAmountTotal)}</td>}
            </tr>
          </tbody>
        </table>
      </section>
    );
  };

  const upcomingAdvanceBookings =
    report?.upcomingAdvanceBookings ??
    annualReport?.upcomingAdvanceBookings ??
    [];
  const renderUpcomingAdvanceBookings = () => (
    <section className="daily-report-activity">
      <h2>
        {language === "mr" ? "आगामी / आगाऊ बुकिंग" : "UPCOMING / ADVANCE BOOKINGS"}
      </h2>
      <table>
        <thead>
          <tr>
            <th>{language === "mr" ? "बुकिंग क्र." : "Booking No."}</th>
            <th>{language === "mr" ? "बुकिंग तपशील" : "Booking Details"}</th>
            <th>{language === "mr" ? "स्थिती" : "Status"}</th>
            <th>{language === "mr" ? "मुक्काम" : "Stay"}</th>
            <th>{language === "mr" ? "खोली / बेड" : "Room / Bed"}</th>
            <th>{language === "mr" ? "बुकिंग रक्कम" : "Booking Amount"}</th>
            <th>{language === "mr" ? "भरलेली रक्कम" : "Amount Paid"}</th>
          </tr>
        </thead>
        <tbody>
          {upcomingAdvanceBookings.map((booking) => (
            <tr key={booking.bookingReference}>
              <th scope="row">{booking.bookingReference}</th>
              <td>
                <strong>{booking.serviceMember}</strong>
                <br />
                {booking.guests} · {booking.guestCount} {language === "mr" ? "अतिथी" : "guest(s)"}
              </td>
              <td>{booking.bookingStatus} / {booking.approvalStatus}</td>
              <td>
                <div>{formatDate(booking.checkInDate)} · {booking.checkInTime}</div>
                <div>– {formatDate(booking.checkOutDate)} · {booking.checkOutTime}</div>
              </td>
              <td>{booking.roomDetails}</td>
              <td>₹{formatAmount(booking.bookingAmount)}</td>
              <td>₹{formatAmount(booking.amountPaid)}</td>
            </tr>
          ))}
          {upcomingAdvanceBookings.length === 0 && (
            <tr>
              <td colSpan={7} className="daily-report-empty">
                {language === "mr" ? "आगामी आगाऊ बुकिंग नाही." : "No upcoming advance bookings."}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );

  const leftRooms = groupRooms("rooms");
  const rightRooms = groupRooms("dormitory");
  const feedbackReport = report?.feedback ?? [];
  const reportTypeLabel =
    reportType === "DAILY"
      ? language === "mr" ? "दैनिक" : "DAILY"
      : reportType === "WEEKLY"
        ? language === "mr" ? "साप्ताहिक" : "WEEKLY"
        : reportType === "MONTHLY"
          ? language === "mr" ? "मासिक" : "MONTHLY"
          : language === "mr" ? "वार्षिक" : "ANNUAL";
  const reportTypeMarathi =
    reportType === "DAILY"
      ? "दैनिक"
      : reportType === "WEEKLY"
        ? "साप्ताहिक"
        : reportType === "MONTHLY"
          ? "मासिक"
          : "वार्षिक";
  const printReport = async () => {
    try {
      if (window.electronAPI) {
        const fileName = reportType === "ANNUAL"
          ? `Annual-Report-${financialYearStart}-${financialYearStart + 1}`
          : `${reportType}-Report-${date}`;
        await window.electronAPI.savePrintablePdf("reports", fileName);
      }
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Unable to save the report PDF."
      );
    } finally {
      window.print();
    }
  };

  return (
    <main
      className={`daily-report-screen${paymentPrint ? " daily-report-payment-print-active" : ""}`}
    >
      <header className="daily-report-toolbar">
        <div>
          <span className="daily-report-eyebrow">
            {language === "mr" ? `${reportTypeMarathi} अहवाल` : `${reportTypeLabel} REPORT`}
          </span>
          <h1>{language === "mr" ? "ESM विश्रामगृह" : "ESM Rest House"}</h1>
          <p>{user.name} · {user.role}</p>
        </div>
        <div className="daily-report-controls">
          <span className="daily-report-live-status">
            <i aria-hidden="true" />
            {reportType === "ANNUAL"
              ? language === "mr"
                ? "आर्थिक वर्षाचा थेट अहवाल"
                : "Live financial-year report"
              : report?.snapshotSaved
              ? reportType === "DAILY"
                ? language === "mr"
                  ? "मागील २४ तासांचा अहवाल · रात्री ९ वाजता जतन"
                  : "Previous 24 hours · saved daily at 9 PM"
                : language === "mr"
                  ? "जतन केलेला अहवाल · रात्री ९ वाजता"
                  : "Saved report · generated at 9 PM"
              : language === "mr"
                ? "थेट पूर्वावलोकन · रात्री ९ वाजता आपोआप जतन"
                : "Live preview · automatically saved at 9 PM"}
            {lastUpdated && (
              <small>
                {language === "mr" ? "शेवटचे अपडेट:" : "Updated:"}{" "}
                {lastUpdated.toLocaleTimeString(
                  language === "mr" ? "mr-IN" : "en-IN",
                  { hour: "2-digit", minute: "2-digit", second: "2-digit" }
                )}
              </small>
            )}
          </span>
          <button
            type="button"
            className="daily-report-secondary"
            onClick={() => setRefreshCounter((current) => current + 1)}
          >
            {language === "mr" ? "आता अपडेट करा" : "Refresh now"}
          </button>
          <label>
            {language === "mr" ? "अहवाल प्रकार" : "Report type"}
            <select
              value={reportType}
              onChange={(event) => {
                if (event.target.value === "FINANCIAL_REPORT") {
                  onFinancialReport();
                  return;
                }
                hasReport.current = false;
                setReport(null);
                setRoomFinancialReport(null);
                setSelectedFinancialYear(null);
                setReportType(event.target.value as ReportType);
              }}
            >
              <option value="DAILY">{language === "mr" ? "दैनिक" : "Daily"}</option>
              <option value="WEEKLY">{language === "mr" ? "साप्ताहिक" : "Weekly"}</option>
              <option value="MONTHLY">{language === "mr" ? "मासिक" : "Monthly"}</option>
              <option value="ANNUAL">{language === "mr" ? "वार्षिक" : "Annual"}</option>
              <option value="FINANCIAL_REPORT">{language === "mr" ? "आर्थिक अहवाल" : "Financial Report"}</option>
            </select>
          </label>
          {reportType === "ANNUAL" ? (
            <label>
              {language === "mr" ? "आर्थिक वर्ष" : "Financial year"}
              <select
                value={financialYearStart}
                onChange={(event) => {
                  hasReport.current = false;
                  setAnnualReport(null);
                  setRoomFinancialReport(null);
                  setSelectedFinancialYear(Number(event.target.value));
                }}
              >
                {Array.from(
                  { length: currentFinancialYearStart - FIRST_FINANCIAL_YEAR_START + 1 },
                  (_, index) => currentFinancialYearStart - index
                ).map((year) => (
                  <option key={year} value={year}>
                    FY {year}–{String(year + 1).slice(-2)}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              {reportType === "DAILY"
                ? language === "mr" ? "तारीख" : "Report date"
                : reportType === "WEEKLY"
                  ? language === "mr" ? "आठवड्यातील तारीख" : "Date in week"
                  : language === "mr" ? "महिन्यातील तारीख" : "Date in month"}
              <input
                type="date"
                value={date}
                max={today}
                onChange={(event) => {
                  hasReport.current = false;
                  setReport(null);
                  setRoomFinancialReport(null);
                  setDate(event.target.value);
                }}
              />
            </label>
          )}
          <button type="button" className="daily-report-secondary" onClick={onBack}>
            {language === "mr" ? "डॅशबोर्ड" : "Dashboard"}
          </button>
          <button
            type="button"
            className="daily-report-primary"
            onClick={() => void printReport()}
            disabled={(!report && !annualReport && !roomFinancialReport) || loading}
          >
            {language === "mr" ? "प्रिंट / PDF जतन करा" : "Print / Save as PDF"}
          </button>
        </div>
      </header>

      {error && <p className="daily-report-error" role="alert">{error}</p>}
      {loading && <p className="daily-report-loading">{language === "mr" ? "अहवाल लोड होत आहे..." : "Loading report..."}</p>}

      {report && !loading && (
        <article
          className={`daily-report-printable${report.reportType === "DAILY" ? " daily-report-daily-printable" : ""}`}
        >
          <div className="daily-report-first-page">
          <header className="daily-report-sheet-header">
            <BrandLogo className="daily-report-sheet-logo" />
            <h1>
              {language === "mr"
                ? `ESM विश्रामगृह ${reportTypeMarathi} अहवाल`
                : `${reportTypeLabel} REPORT OF ESM REST HOUSE`}
            </h1>
            <p>
              {language === "mr" ? "दिनांक :" : "AS ON:"} {formatDate(report.reportDate)}
            </p>
            <p className="daily-report-period">
              {language === "mr" ? "अहवाल कालावधी:" : "REPORTING PERIOD:"}{" "}
              {formatDateTime(report.periodStart)} – {formatDateTime(report.periodEnd)}
              {report.snapshotSaved
                ? language === "mr"
                  ? " · जतन केलेला snapshot"
                  : " · Saved snapshot"
                : language === "mr"
                  ? " · live preview"
                  : " · Live preview"}
            </p>
            {!showRelationships && <small>
              {language === "mr"
                ? "बालक: निवडलेला Child प्रकार किंवा पूर्वीच्या नोंदीनुसार १२ वर्षांखालील; Guest (Other) स्वतंत्र मोजला जातो."
                : "Children include the selected Child category and legacy guests under 12; Guest (Other) is counted separately."}
            </small>}
          </header>

          <div className="daily-report-tables">
            {renderRoomTable(leftRooms, language === "mr" ? "AC / NAC कक्ष" : "AC / NAC ROOMS")}
            {renderRoomTable(rightRooms, language === "mr" ? "वसतिगृह / हॉल" : "DORMITORY / HALL")}
          </div>

          {showRelationships && report.genderTotals && (
            <section className="daily-report-grand-total">
              <strong>{displayColumn("Total by Gender", "लिंगानुसार एकूण")}</strong>
              <span>
                {displayColumn("Male", "पुरुष")}: {report.genderTotals.male}
                {" · "}
                {displayColumn("Female", "महिला")}: {report.genderTotals.female}
              </span>
            </section>
          )}
          </div>

          <div className="daily-report-continuation">
          <section className="daily-report-summary">
            <div>
              <strong>{language === "mr" ? "AC रिक्त खोल्या" : "AC Vacant Rooms"}</strong>
              <span>{report.summaries.acVacantRooms}</span>
            </div>
            <div>
              <strong>{language === "mr" ? "Non-AC रिक्त खोल्या" : "Non-AC Vacant Rooms"}</strong>
              <span>{report.summaries.nonAcVacantRooms}</span>
            </div>
            <div>
              <strong>AC STR · {columnLabels}</strong>
              <span>{countSummary(report.summaries.acOccupancy)}</span>
            </div>
            <div>
              <strong>DM STR · {columnLabels}</strong>
              <span>{countSummary(report.summaries.dormitoryOccupancy)}</span>
            </div>
            <div>
              <strong>{language === "mr" ? "एकूण अतिथी" : "TOTAL GUESTS"}</strong>
              <span>{report.totals.guests}</span>
            </div>
          </section>
          <section className="daily-report-activity">
            <h2>
              {reportType === "DAILY"
                ? language === "mr"
                  ? "मागील २४ तासांतील चेक-इन / चेक-आउट"
                  : "CHECK-IN / CHECK-OUT — PREVIOUS 24 HOURS"
                : language === "mr"
                  ? `${reportTypeLabel} कालावधीतील चेक-इन / चेक-आउट`
                  : `CHECK-IN / CHECK-OUT — ${reportTypeLabel} PERIOD`}
            </h2>
            <table>
              <thead>
                <tr>
                  <th>{language === "mr" ? "वेळ" : "Time"}</th>
                  <th>{language === "mr" ? "प्रकार" : "Action"}</th>
                  <th>{language === "mr" ? "बुकिंग" : "Booking"}</th>
                  <th>{language === "mr" ? "अतिथी" : "Guest"}</th>
                  <th>{language === "mr" ? "खोली / बेड" : "Room / Bed"}</th>
                  <th>{language === "mr" ? "नोंद करणारे" : "Handled by"}</th>
                  <th>{language === "mr" ? "शेरा" : "Remarks"}</th>
                </tr>
              </thead>
              <tbody>
                {report.activity.map((item, index) => (
                  <tr key={`${item.eventType}-${item.eventTime}-${item.bookingReference}-${index}`}>
                    <td>{formatDateTime(item.eventTime)}</td>
                    <td>
                      {item.eventType === "CHECK_IN"
                        ? language === "mr" ? "चेक-इन" : "Check-in"
                        : language === "mr" ? "चेक-आउट" : "Check-out"}
                    </td>
                    <td>{item.bookingReference}</td>
                    <td>{item.guestName}</td>
                    <td>
                      {item.roomNumber}
                      {item.bedNumber !== null ? ` / ${item.bedNumber}` : ""}
                    </td>
                    <td>{item.handledBy || "—"}</td>
                    <td>{item.remarks || "—"}</td>
                  </tr>
                ))}
                {report.activity.length === 0 && (
                  <tr>
                    <td colSpan={7} className="daily-report-empty">
                      {reportType === "DAILY"
                        ? language === "mr"
                          ? "या २४ तासांत चेक-इन / चेक-आउट नोंद नाही"
                          : "No check-ins or check-outs in this 24-hour period"
                        : language === "mr"
                          ? "या कालावधीत चेक-इन / चेक-आउट नोंद नाही"
                          : "No check-ins or check-outs in this report period"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </section>
          {renderUpcomingAdvanceBookings()}
          {reportType === "MONTHLY" && (
            <section className="daily-report-payment-summary">
              <h2>
                {language === "mr"
                  ? "मासिक जमा रक्कम"
                  : "MONTHLY COLLECTION SUMMARY"}
              </h2>
              <div>
                <strong>{language === "mr" ? "रोख जमा" : "CASH COLLECTED"}</strong>
                <span>₹{formatAmount(report.payments.cash)}</span>
                <button
                  type="button"
                  className="daily-report-transaction-print"
                  onClick={() => void printPaymentTransactions("CASH")}
                  disabled={printingPaymentMethod !== null}
                >
                  {printingPaymentMethod === "CASH"
                    ? language === "mr" ? "व्यवहार लोड होत आहेत..." : "Loading transactions..."
                    : language === "mr" ? "रोख व्यवहार प्रिंट करा" : "Print cash transactions"}
                </button>
              </div>
              <div>
                <strong>{language === "mr" ? "UPI जमा" : "UPI COLLECTED"}</strong>
                <span>₹{formatAmount(report.payments.upi)}</span>
                <button
                  type="button"
                  className="daily-report-transaction-print"
                  onClick={() => void printPaymentTransactions("UPI")}
                  disabled={printingPaymentMethod !== null}
                >
                  {printingPaymentMethod === "UPI"
                    ? language === "mr" ? "व्यवहार लोड होत आहेत..." : "Loading transactions..."
                    : language === "mr" ? "UPI व्यवहार प्रिंट करा" : "Print UPI transactions"}
                </button>
              </div>
              <div>
                <strong>{language === "mr" ? "एकूण रोख + UPI" : "TOTAL CASH + UPI"}</strong>
                <span>
                  ₹{formatAmount(report.payments.cash + report.payments.upi)}
                </span>
              </div>
            </section>
          )}
          <section className="daily-report-payment-summary">
            <h2>{language === "mr" ? "जमा तपशील" : "COLLECTION BREAKDOWN"}</h2>
            <div><strong>{language === "mr" ? "नियमित बुकिंग जमा" : "Regular Booking Collection"}</strong>
              <span>₹{formatAmount(report.payments.regular.total)}</span></div>
            <div><strong>{language === "mr" ? "क्रेडिट मेमो रोख" : "Credit Memo Cash"}</strong>
              <span>₹{formatAmount(report.payments.creditMemoSettlement.cash)}</span></div>
            <div><strong>{language === "mr" ? "क्रेडिट मेमो UPI / Online" : "Credit Memo UPI / Online"}</strong>
              <span>₹{formatAmount(report.payments.creditMemoSettlement.upi + report.payments.creditMemoSettlement.online)}</span></div>
            <div><strong>{language === "mr" ? "क्रेडिट मेमो धनादेश" : "Credit Memo Cheque"}</strong>
              <span>₹{formatAmount(report.payments.creditMemoSettlement.cheque)}</span></div>
            <div><strong>{language === "mr" ? "क्रेडिट मेमो जमा" : "Credit Memo Settlement Collection"}</strong>
              <span>₹{formatAmount(report.payments.creditMemoSettlement.total)}</span></div>
            <div><strong>{language === "mr" ? "एकूण प्राप्ती" : "Total Receipts"}</strong>
              <span>₹{formatAmount(report.payments.total)}</span></div>
          </section>
          {user.role === "ADMIN" && (
            <section className="daily-report-feedback">
              <h2>{language === "mr" ? "चेक-आउट अतिथी अभिप्राय" : "CHECK-OUT GUEST FEEDBACK"}</h2>
              <table>
                  <thead>
                    <tr>
                      <th>{language === "mr" ? "बुकिंग" : "Booking"}</th>
                      <th>{language === "mr" ? "बुकिंग व्यक्ती" : "Booking person"}</th>
                      <th>{language === "mr" ? "कर्मचारी" : "Staff"}</th>
                      <th>{language === "mr" ? "हाऊसकीपिंग" : "Housekeeping"}</th>
                      <th>{language === "mr" ? "सुविधा" : "Facilities"}</th>
                      <th>{language === "mr" ? "जेवण" : "Food"}</th>
                      <th>{language === "mr" ? "एकूण" : "Overall"}</th>
                      <th>{language === "mr" ? "स्थिती / अभिप्राय" : "Status / comments"}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {feedbackReport.map((item) => (
                      <tr key={item.booking_id}>
                        <th scope="row">{item.booking_reference}</th>
                        <td>{item.service_name || "-"}</td>
                        <td>{item.staff_rating ?? "-"}</td>
                        <td>{item.housekeeping_rating ?? "-"}</td>
                        <td>{item.facilities_rating ?? "-"}</td>
                        <td>{item.food_rating ?? "-"}</td>
                        <td>{item.overall_rating ?? "-"}</td>
                        <td>
                          {item.feedback_status === "SKIPPED"
                            ? language === "mr" ? "वगळले" : "Skipped"
                            : item.comments || "-"}
                        </td>
                      </tr>
                    ))}
                    {feedbackReport.length === 0 && (
                      <tr>
                        <td colSpan={8} className="daily-report-empty">
                          {language === "mr"
                            ? "या २४ तासांत अभिप्राय नोंद नाही"
                            : "No feedback recorded in this 24-hour period"}
                        </td>
                      </tr>
                    )}
                  </tbody>
              </table>
            </section>
          )}
          <div className="daily-report-grand-total">
            <strong>
              {displayColumn("GRAND TOTAL", "एकत्रित एकूण")} · {columnLabels} / {displayColumn("TOTAL / AMT", "एकूण / रक्कम")}
            </strong>
            <span>
              {countSummary(report.totals)} / {report.totals.guests} · ₹{formatAmount(report.totals.amount)}
            </span>
          </div>
          <div className="daily-report-signoff">
            <span>{language === "mr" ? "DVR :" : "DVR:"}</span>
            <span>{language === "mr" ? "सूचना :" : "Remarks:"}</span>
          </div>
          <footer className="daily-report-sheet-footer">
            {language === "mr" ? "अहवाल तयार केला:" : "Report generated"}{" "}
            {formatDateTime(report.generatedAt)}
          </footer>
          </div>
        </article>
      )}
      {annualReport && reportType === "ANNUAL" && !loading && (
        <article className="daily-report-printable annual-report-printable">
          <header className="daily-report-sheet-header">
            <BrandLogo className="daily-report-sheet-logo" />
            <h1>
              {language === "mr"
                ? "ESM विश्रामगृह वार्षिक आर्थिक अहवाल"
                : "ANNUAL FINANCIAL REPORT · ESM REST HOUSE"}
            </h1>
            <p>
              {language === "mr" ? "आर्थिक वर्ष:" : "FINANCIAL YEAR:"}{" "}
              {annualReport.financialYearStart}–{annualReport.financialYearStart + 1}
            </p>
            <p className="daily-report-period">
              {formatDate(annualReport.periodStart)} – {formatDate(annualReport.periodEnd)}
            </p>
          </header>

          <section className="annual-report-section">
            <h2>{language === "mr" ? "महिन्यानुसार जमा" : "MONTHLY COLLECTION SUMMARY"}</h2>
            <table>
              <thead>
                <tr>
                  <th>{language === "mr" ? "महिना" : "Month"}</th>
                  <th>{language === "mr" ? "रोख एकूण" : "Cash Total"}</th>
                  <th>{language === "mr" ? "UPI एकूण" : "UPI Total"}</th>
                  <th>{language === "mr" ? "एकूण जमा" : "Total Collection"}</th>
                </tr>
              </thead>
              <tbody>
                {annualReport.monthly.map((month) => (
                  <tr key={month.monthStart}>
                    <th scope="row">{formatMonth(month.monthStart)}</th>
                    <td>
                      <button
                        type="button"
                        className="annual-report-amount-button"
                        disabled={annualPaymentLoading !== null}
                        onClick={() => void openAnnualPaymentDetails(month, "CASH")}
                      >
                        ₹{formatAmount(month.cashTotal)}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="annual-report-amount-button"
                        disabled={annualPaymentLoading !== null}
                        onClick={() => void openAnnualPaymentDetails(month, "UPI")}
                      >
                        ₹{formatAmount(month.upiTotal)}
                      </button>
                    </td>
                    <td className="annual-report-money">
                      ₹{formatAmount(month.totalCollection)}
                    </td>
                  </tr>
                ))}
                <tr className="daily-report-total-row">
                  <th scope="row">{language === "mr" ? "आर्थिक वर्ष एकूण" : "FINANCIAL YEAR TOTAL"}</th>
                  <td>₹{formatAmount(annualReport.totals.cash)}</td>
                  <td>₹{formatAmount(annualReport.totals.upi)}</td>
                  <td>₹{formatAmount(annualReport.totals.totalCollection)}</td>
                </tr>
              </tbody>
            </table>
          </section>

          <section className="annual-report-section annual-report-movement">
            <h2>{language === "mr" ? "अतिथी आवक-जावक सारांश" : "MONTHLY GUEST MOVEMENT · M / F / CHILD / GUEST / TOTAL"}</h2>
            <table>
              <thead>
                <tr>
                  <th>{language === "mr" ? "महिना" : "Month"}</th>
                  <th>{language === "mr" ? "चेक-इन · पु / स्त्री / बालक / अतिथी / एकूण" : "Check-ins · M / F / Child / Guest / Total"}</th>
                  <th>{language === "mr" ? "चेक-आउट · पु / स्त्री / बालक / अतिथी / एकूण" : "Check-outs · M / F / Child / Guest / Total"}</th>
                </tr>
              </thead>
              <tbody>
                {annualReport.monthly.map((month) => (
                  <tr key={month.monthStart}>
                    <th scope="row">{formatMonth(month.monthStart)}</th>
                    <td>
                      {month.checkIns.male} / {month.checkIns.female} / {month.checkIns.children} / {month.checkIns.otherGuests} / {month.checkIns.total}
                    </td>
                    <td>
                      {month.checkOuts.male} / {month.checkOuts.female} / {month.checkOuts.children} / {month.checkOuts.otherGuests} / {month.checkOuts.total}
                    </td>
                  </tr>
                ))}
                <tr className="daily-report-total-row">
                  <th scope="row">{language === "mr" ? "आर्थिक वर्ष एकूण" : "FINANCIAL YEAR TOTAL"}</th>
                  <td>
                    {annualReport.totals.checkIns.male} / {annualReport.totals.checkIns.female} / {annualReport.totals.checkIns.children} / {annualReport.totals.checkIns.otherGuests} / {annualReport.totals.checkIns.total}
                  </td>
                  <td>
                    {annualReport.totals.checkOuts.male} / {annualReport.totals.checkOuts.female} / {annualReport.totals.checkOuts.children} / {annualReport.totals.checkOuts.otherGuests} / {annualReport.totals.checkOuts.total}
                  </td>
                </tr>
              </tbody>
            </table>
          </section>
          {renderUpcomingAdvanceBookings()}
          <footer className="daily-report-sheet-footer">
            {language === "mr" ? "अहवाल तयार केला:" : "Report generated"}{" "}
            {formatDateTime(new Date().toISOString())}
          </footer>
        </article>
      )}
      {roomFinancialReport && reportType !== "DAILY" && !loading && (
        <article className="daily-report-printable room-financial-printable">
          <header className="daily-report-sheet-header">
            <BrandLogo className="daily-report-sheet-logo" />
            <h1>
              {language === "mr"
                ? `ESM विश्रामगृह ${reportTypeMarathi} कक्ष / आर्थिक अहवाल`
                : `Room Occupancy and Receipts · ${reportTypeLabel}`}
            </h1>
            <p>
              {reportType === "ANNUAL"
                ? language === "mr" ? "आर्थिक वर्ष:" : "FINANCIAL YEAR:"
                : language === "mr" ? "कालावधी:" : "PERIOD:"}{" "}
              {reportType === "ANNUAL" && roomFinancialReport.financialYearStart
                ? `${roomFinancialReport.financialYearStart}–${roomFinancialReport.financialYearStart + 1} · ${formatDate(roomFinancialReport.periodStart)} – ${formatDate(roomFinancialReport.periodEnd)}`
                : `${formatDate(roomFinancialReport.periodStart)} – ${formatDate(roomFinancialReport.periodEnd)}`}
            </p>
            <p className="daily-report-period">
              {roomFinancialReport.periodDays} {language === "mr" ? "दिवस" : "days"}
              {" · "}
              {language === "mr"
                ? "प्रति खोलीचे व्यापलेले दिवस / कालावधीतील दिवस"
                : "Occupied days / period days per room"}
            </p>
          </header>

          <div className="room-financial-table-wrap">
            <table className="room-financial-table">
              <colgroup>
                <col className="room-financial-room-col" />
                <col className="room-financial-days-col" />
                <col className="room-financial-online-col" />
                <col className="room-financial-cash-col" />
                <col className="room-financial-cheque-col" />
                <col className="room-financial-other-col" />
                <col className="room-financial-total-col" />
                <col className="room-financial-refund-col" />
                <col className="room-financial-net-col" />
              </colgroup>
              <thead>
                <tr>
                  <th rowSpan={2}>{language === "mr" ? "खोली" : "Room"}</th>
                  <th rowSpan={2}>Occupancy / Days</th>
                  <th colSpan={5}>{language === "mr" ? "प्राप्ती" : "Receipts"}</th>
                  <th rowSpan={2}>{language === "mr" ? "परतावा" : "Refunds"}</th>
                  <th rowSpan={2}>{language === "mr" ? "निव्वळ प्राप्ती" : "Net receipts"}</th>
                </tr>
                <tr>
                  <th>{language === "mr" ? "ऑनलाइन" : "Online / UPI"}</th>
                  <th>{language === "mr" ? "रोख" : "Cash"}</th>
                  <th>{language === "mr" ? "धनादेश" : "Cheque"}</th>
                  <th>{language === "mr" ? "इतर" : "Other"}</th>
                  <th>{language === "mr" ? "एकूण" : "Total Receipts"}</th>
                </tr>
              </thead>
              <tbody>
                {roomFinancialReport.rooms.map((room) => (
                  <tr key={room.roomId}>
                    <th scope="row">
                      {room.roomNumber}
                    </th>
                    <td>{room.occupiedDays} / {room.periodDays}</td>
                    <td>₹{formatAmount(room.online)}</td>
                    <td>₹{formatAmount(room.cash)}</td>
                    <td>₹{formatAmount(room.cheque)}</td>
                    <td>₹{formatAmount(room.other)}</td>
                    <td className="room-financial-receipts">₹{formatAmount(room.totalReceipts)}</td>
                    <td>₹{formatAmount(room.cancellationRefunds)}</td>
                    <td>₹{formatAmount(room.netReceipts)}</td>
                  </tr>
                ))}
                {roomFinancialReport.rooms.length === 0 && (
                  <tr><td colSpan={9}>No rooms configured</td></tr>
                )}
                {(roomFinancialReport.unallocated.totalReceipts !== 0 || roomFinancialReport.unallocated.cancellationRefunds !== 0) && (
                  <tr>
                    <th scope="row">Unallocated</th>
                    <td>—</td>
                    <td>₹{formatAmount(roomFinancialReport.unallocated.online)}</td>
                    <td>₹{formatAmount(roomFinancialReport.unallocated.cash)}</td>
                    <td>₹{formatAmount(roomFinancialReport.unallocated.cheque)}</td>
                    <td>₹{formatAmount(roomFinancialReport.unallocated.other)}</td>
                    <td className="room-financial-receipts">₹{formatAmount(roomFinancialReport.unallocated.totalReceipts)}</td>
                    <td>₹{formatAmount(roomFinancialReport.unallocated.cancellationRefunds)}</td>
                    <td>₹{formatAmount(roomFinancialReport.unallocated.netReceipts)}</td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{language === "mr" ? "एकूण" : "All Rooms"}</th>
                  <td>
                    {roomFinancialReport.totals.occupiedDays} / {roomFinancialReport.totals.availableRoomDays}
                  </td>
                  <td>₹{formatAmount(roomFinancialReport.allocated.online)}</td>
                  <td>₹{formatAmount(roomFinancialReport.allocated.cash)}</td>
                  <td>₹{formatAmount(roomFinancialReport.allocated.cheque)}</td>
                  <td>₹{formatAmount(roomFinancialReport.allocated.other)}</td>
                  <td className="room-financial-receipts">₹{formatAmount(roomFinancialReport.allocated.totalReceipts)}</td>
                  <td>₹{formatAmount(roomFinancialReport.allocated.cancellationRefunds)}</td>
                  <td>₹{formatAmount(roomFinancialReport.allocated.netReceipts)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <section className="daily-report-grand-total">
            <strong>Net Receipts</strong>
            <span>
              ₹{formatAmount(roomFinancialReport.totals.totalReceipts)} received
              {" − "}₹{formatAmount(roomFinancialReport.totals.cancellationRefunds)} refunded
              {" = "}₹{formatAmount(roomFinancialReport.totals.netReceipts)}
            </span>
          </section>
          <section className="daily-report-grand-total collection-breakdown">
            <strong>{language === "mr" ? "जमा तपशील" : "Collection Breakdown"}</strong>
            <span>
              {language === "mr" ? "नियमित बुकिंग" : "Regular Booking"} ₹{formatAmount(roomFinancialReport.collectionBreakdown.regularBooking.totalReceipts)}
              <span className="collection-breakdown-separator">·</span>{language === "mr" ? "क्रेडिट मेमो" : "Credit Memo Settlement"} ₹{formatAmount(roomFinancialReport.collectionBreakdown.creditMemoSettlement.totalReceipts)}
              <span className="collection-breakdown-separator">·</span>{language === "mr" ? "एकूण प्राप्ती" : "Total Receipts"} ₹{formatAmount(roomFinancialReport.totals.totalReceipts)}
            </span>
            <span>
              {language === "mr" ? "क्रेडिट मेमो पद्धत" : "Credit Memo by mode"}:
              {" Cash ₹"}{formatAmount(roomFinancialReport.collectionBreakdown.creditMemoSettlement.cash)}
              <span className="collection-breakdown-separator">·</span>UPI / Online ₹{formatAmount(roomFinancialReport.collectionBreakdown.creditMemoSettlement.online)}
              <span className="collection-breakdown-separator">·</span>{language === "mr" ? "धनादेश ₹" : "Cheque ₹"}{formatAmount(roomFinancialReport.collectionBreakdown.creditMemoSettlement.cheque)}
            </span>
          </section>
          <section className="room-financial-relationships">
            <strong>
              {language === "mr" ? "नात्यानुसार चेक-इन अतिथी" : "Checked-in guests by relationship"}
            </strong>
            <span>
              {language === "mr" ? "एकूण अतिथी" : "Total Guests"}:{" "}
              {relationshipColumns.reduce((total, [key]) => total + roomFinancialReport.relationshipTotals[key], 0)}
            </span>
            {relationshipColumns.map(([key, english, marathi]) => (
              <span key={key}>
                {language === "mr" ? marathi : english}: {roomFinancialReport.relationshipTotals[key]}
              </span>
            ))}
          </section>
          {roomFinancialReport.periodType === "WEEKLY" && roomFinancialReport.currentOccupantTotals && (
            <section className="room-financial-relationships">
              <strong>
                {language === "mr" ? "सध्या वास्तव्यास असलेले अतिथी" : "Currently staying"}
              </strong>
              {relationshipColumns.map(([key, english, marathi]) => (
                <span key={key}>
                  {language === "mr" ? marathi : english}: {roomFinancialReport.currentOccupantTotals?.[key]}
                </span>
              ))}
            </section>
          )}
          <footer className="daily-report-sheet-footer">
            {language === "mr" ? "अहवाल तयार केला:" : "Report generated"}{" "}
            {formatDateTime(new Date().toISOString())}
          </footer>
        </article>
      )}
      {paymentPrint && (report || annualReport) && (
        <article className="daily-report-payment-printable">
          <header className="daily-report-payment-print-header">
            <BrandLogo className="daily-report-payment-print-logo" />
            <h1>
              {language === "mr"
                ? `ESM विश्रामगृह · ${paymentPrint.method === "CASH" ? "रोख" : "UPI"} जमा व्यवहार`
                : `ESM REST HOUSE · ${paymentPrint.method} COLLECTION TRANSACTIONS`}
            </h1>
            <p>
              {language === "mr" ? "महिना:" : "MONTH:"} {paymentPrint.monthLabel}
            </p>
          </header>
          <table>
            <thead>
              <tr>
                <th>{language === "mr" ? "दिनांक" : "Date"}</th>
                <th>{language === "mr" ? "वेळ" : "Time"}</th>
                <th>{language === "mr" ? "बुकिंग क्र." : "Booking No."}</th>
                <th>{language === "mr" ? "अतिथीचे नाव" : "Guest Name"}</th>
                <th>{language === "mr" ? "रक्कम (₹)" : "Amount (₹)"}</th>
              </tr>
            </thead>
            <tbody>
              {paymentPrint.transactions.map((transaction, index) => (
                <tr key={`${transaction.bookingReference}-${transaction.paymentDate}-${transaction.paymentTime}-${index}`}>
                  <td>{formatDate(transaction.paymentDate)}</td>
                  <td>{transaction.paymentTime}</td>
                  <td>{transaction.bookingReference}</td>
                  <td>{transaction.guestName}</td>
                  <td className="daily-report-payment-amount">
                    {formatAmount(transaction.amount)}
                  </td>
                </tr>
              ))}
              {paymentPrint.transactions.length === 0 && (
                <tr>
                  <td colSpan={5} className="daily-report-empty">
                    {language === "mr"
                      ? "या महिन्यात यशस्वी व्यवहार नोंदलेले नाहीत"
                      : "No successful transactions recorded for this month"}
                  </td>
                </tr>
              )}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={4}>{language === "mr" ? "एकूण जमा" : "TOTAL COLLECTED"}</th>
                <th className="daily-report-payment-amount">
                  ₹{formatAmount(paymentPrint.total)}
                </th>
              </tr>
            </tfoot>
          </table>
          <footer className="daily-report-sheet-footer">
            {language === "mr" ? "अहवाल तयार केला:" : "Report generated"}{" "}
            {formatDateTime(new Date().toISOString())}
          </footer>
        </article>
      )}
      {annualPaymentDetails && (
        <AppModal
          type="info"
          title={`${annualPaymentDetails.method} · ${annualPaymentDetails.monthLabel}`}
          onClose={() => setAnnualPaymentDetails(null)}
          showCancel={false}
          closeOnOverlayClick
        >
          <div className="annual-payment-details">
            <table>
              <thead>
                <tr>
                  <th>{language === "mr" ? "दिनांक" : "Date"}</th>
                  <th>{language === "mr" ? "वेळ" : "Time"}</th>
                  <th>{language === "mr" ? "बुकिंग क्र." : "Booking No."}</th>
                  <th>{language === "mr" ? "अतिथी" : "Guest Name"}</th>
                  <th>{language === "mr" ? "रक्कम" : "Amount"}</th>
                </tr>
              </thead>
              <tbody>
                {annualPaymentDetails.transactions.map((transaction, index) => (
                  <tr key={`${transaction.bookingReference}-${transaction.paymentDate}-${transaction.paymentTime}-${index}`}>
                    <td>{formatDate(transaction.paymentDate)}</td>
                    <td>{transaction.paymentTime}</td>
                    <td>{transaction.bookingReference}</td>
                    <td>{transaction.guestName}</td>
                    <td>₹{formatAmount(transaction.amount)}</td>
                  </tr>
                ))}
                {annualPaymentDetails.transactions.length === 0 && (
                  <tr>
                    <td colSpan={5}>
                      {language === "mr" ? "यशस्वी व्यवहार नोंदलेले नाहीत" : "No successful transactions recorded"}
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={4}>{language === "mr" ? "एकूण जमा" : "TOTAL COLLECTED"}</th>
                  <th>₹{formatAmount(annualPaymentDetails.total)}</th>
                </tr>
              </tfoot>
            </table>
            <button
              type="button"
              className="daily-report-primary annual-payment-print-button"
              onClick={() => setPaymentPrint(annualPaymentDetails)}
            >
              {language === "mr" ? "व्यवहार प्रिंट / PDF" : "Print / Save transactions PDF"}
            </button>
          </div>
        </AppModal>
      )}
    </main>
  );
}

export default DailyReport;
