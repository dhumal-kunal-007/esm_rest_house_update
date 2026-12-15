import { useEffect, useState } from "react";
import { apiFetch } from "../api";
import BrandLogo from "../components/BrandLogo";
import { useLanguage } from "../i18n/LanguageContext";
import type { User } from "../App";
import "./FinancialReport.css";

interface FinancialYearMonth {
  month: string;
  year: number;
  monthStart: string;
  cash: string;
  online: string;
  cheque: string;
  totalAmount: string;
  refundAmount: string;
  actualAmount: string;
}

interface FinancialYearReportData {
  success: boolean;
  financialYearStart: number;
  periodStart: string;
  periodEnd: string;
  months: FinancialYearMonth[];
  totals: Omit<FinancialYearMonth, "month" | "year" | "monthStart">;
  message?: string;
}

interface FinancialReportProps {
  user: User;
  onBack: () => void;
}

const getCurrentIndianFinancialYearStart = (): number => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "numeric",
  }).formatToParts(new Date());
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  return month >= 4 ? year : year - 1;
};

const FIRST_FINANCIAL_YEAR_START = 2026;

const formatMoney = (value: string): string => {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) {
    throw new Error("The financial report contains an invalid amount.");
  }
  const whole = new Intl.NumberFormat("en-IN").format(BigInt(match[2]));
  const fraction = (match[3] ?? "").padEnd(2, "0");
  return `${match[1] === "-" ? "-₹" : "₹"}${whole}${fraction !== "00" ? `.${fraction}` : ""}`;
};

const formatDate = (value: string, locale: string): string =>
  new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${value}T00:00:00Z`));

export default function FinancialReport({ user, onBack }: FinancialReportProps) {
  const { language } = useLanguage();
  const currentFinancialYearStart = getCurrentIndianFinancialYearStart();
  const [financialYearStart, setFinancialYearStart] = useState(currentFinancialYearStart);
  const [report, setReport] = useState<FinancialYearReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshCounter, setRefreshCounter] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    void apiFetch(
      `http://localhost:5000/api/dashboard/financial-year-report?start_year=${financialYearStart}`,
      { cache: "no-store", signal: controller.signal }
    )
      .then(async (response) => {
        const data = (await response.json()) as FinancialYearReportData;
        if (!response.ok || !data.success) {
          throw new Error(data.message || "Unable to load the financial year report.");
        }
        if (data.months.length !== 12) {
          throw new Error("The financial year report did not return all 12 months.");
        }
        if (active) setReport(data);
      })
      .catch((loadError: unknown) => {
        if (controller.signal.aborted) return;
        setReport(null);
        setError(
          loadError instanceof Error
            ? loadError.message
            : "Unable to load the financial year report."
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [financialYearStart, refreshCounter]);

  const printReport = async () => {
    if (!report || loading) return;
    setError("");
    try {
      if (window.electronAPI) {
        await window.electronAPI.savePrintablePdf(
          "reports",
          `Financial-Report-${financialYearStart}-${financialYearStart + 1}`
        );
      }
    } catch (saveError: unknown) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Unable to save the financial report PDF."
      );
    } finally {
      window.print();
    }
  };

  const financialYearLabel = `FY ${financialYearStart}–${financialYearStart + 1}`;
  const periodLabel = report
    ? `${formatDate(report.periodStart, language === "mr" ? "mr-IN" : "en-IN")} – ${formatDate(report.periodEnd, language === "mr" ? "mr-IN" : "en-IN")}`
    : "";
  const yearOptions = Array.from(
    { length: Math.max(0, currentFinancialYearStart - FIRST_FINANCIAL_YEAR_START + 1) },
    (_, index) => currentFinancialYearStart - index
  );

  return (
    <main className="financial-year-report-screen">
      <header className="financial-year-report-toolbar">
        <div>
          <span>{language === "mr" ? "अहवाल" : "REPORTS"}</span>
          <h1>{language === "mr" ? "आर्थिक अहवाल" : "Financial Report"}</h1>
          <small>{user.name}</small>
        </div>
        <label>
          {language === "mr" ? "आर्थिक वर्ष" : "Financial year"}
          <select
            value={financialYearStart}
            onChange={(event) => {
              setReport(null);
              setError("");
              setLoading(true);
              setFinancialYearStart(Number(event.target.value));
            }}
          >
            {yearOptions.map((year) => (
              <option key={year} value={year}>
                FY {year}–{year + 1}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => {
            setReport(null);
            setError("");
            setLoading(true);
            setRefreshCounter((current) => current + 1);
          }}
          disabled={loading}
        >
          {language === "mr" ? "आता अपडेट करा" : "Refresh"}
        </button>
        <button type="button" onClick={onBack}>
          {language === "mr" ? "डॅशबोर्ड" : "Dashboard"}
        </button>
        <button type="button" onClick={() => void printReport()} disabled={!report || loading}>
          {language === "mr" ? "प्रिंट / PDF जतन करा" : "Print / Save PDF"}
        </button>
      </header>

      {error && <p className="financial-year-report-error" role="alert">{error}</p>}
      {loading && (
        <p className="financial-year-report-loading" role="status">
          {language === "mr" ? "अहवाल लोड होत आहे..." : "Loading financial report..."}
        </p>
      )}

      {report && !loading && (
        <article className="financial-year-report-printable">
          <header className="financial-year-report-heading">
            <BrandLogo className="financial-year-report-logo" alt="ESM Rest House" />
            <div>
              <p>ESM REST HOUSE</p>
              <h1>{language === "mr" ? "आर्थिक अहवाल" : "Financial Report"}</h1>
              <strong>{financialYearLabel}</strong>
              <span>
                {language === "mr" ? "अहवाल कालावधी" : "Report period"}: {periodLabel}
              </span>
            </div>
          </header>

          <table className="financial-year-report-table">
            <thead>
              <tr>
                <th rowSpan={2}>{language === "mr" ? "महिना" : "Month"}</th>
                <th colSpan={3}>{language === "mr" ? "प्राप्ती" : "Receipts"}</th>
                <th rowSpan={2}>{language === "mr" ? "एकूण रक्कम (₹)" : "Total Amount (₹)"}</th>
                <th rowSpan={2}>{language === "mr" ? "परतावा (₹)" : "Refund Amount (₹)"}</th>
                <th rowSpan={2} className="financial-year-report-actual">
                  {language === "mr" ? "वास्तविक रक्कम (₹)" : "Actual Amount (₹)"}
                </th>
              </tr>
              <tr>
                <th>{language === "mr" ? "रोख (₹)" : "Cash (₹)"}</th>
                <th>{language === "mr" ? "ऑनलाइन (₹)" : "Online (₹)"}</th>
                <th>{language === "mr" ? "धनादेश (₹)" : "Cheque (₹)"}</th>
              </tr>
            </thead>
            <tbody>
              {report.months.map((month) => (
                <tr key={month.monthStart}>
                  <th scope="row">{month.month} {month.year}</th>
                  <td>{formatMoney(month.cash)}</td>
                  <td>{formatMoney(month.online)}</td>
                  <td>{formatMoney(month.cheque)}</td>
                  <td>{formatMoney(month.totalAmount)}</td>
                  <td>{formatMoney(month.refundAmount)}</td>
                  <td className="financial-year-report-actual">{formatMoney(month.actualAmount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">{language === "mr" ? "आर्थिक वर्षाची एकूण" : "Financial Year Total"}</th>
                <td>{formatMoney(report.totals.cash)}</td>
                <td>{formatMoney(report.totals.online)}</td>
                <td>{formatMoney(report.totals.cheque)}</td>
                <td>{formatMoney(report.totals.totalAmount)}</td>
                <td>{formatMoney(report.totals.refundAmount)}</td>
                <td className="financial-year-report-actual">{formatMoney(report.totals.actualAmount)}</td>
              </tr>
            </tfoot>
          </table>

          <footer className="financial-year-report-formula">
            <span>
              {language === "mr" ? "कालावधी" : "Period"}: {periodLabel}
            </span>
          </footer>
        </article>
      )}
    </main>
  );
}
