import { useCallback, useEffect, useMemo, useState } from "react";
import { apiFetch } from "../api";
import type { User } from "../App";
import "./ReceptionistAudit.css";

type AuditTab = "sessions" | "activities";

interface Props {
  user: User;
  initialTab: AuditTab;
  onBack: () => void;
  onLogout: () => void;
}

interface AuditOverview {
  total_receptionists: number;
  active_receptionists: number;
  logged_out_receptionists: number;
  todays_total_activities: number;
  todays_bookings_created: number;
  todays_booking_cancellations: number;
  todays_check_ins: number;
  todays_check_outs: number;
  todays_payment_count: number;
  todays_payment_amount: number | string;
  todays_refund_count: number;
  todays_refund_amount: number | string;
}

interface AuditActivity {
  id: string;
  user_id: string | null;
  receptionist_name: string;
  receptionist_username: string | null;
  session_id: string | null;
  booking_id: string | null;
  booking_reference: string | null;
  activity_type: string;
  details: Record<string, unknown>;
  action_result: "SUCCESS" | "FAILED";
  related_transaction_id: string | null;
  created_at: string;
}

interface AuditSession {
  id: string;
  user_id: string;
  receptionist_name: string;
  receptionist_username: string;
  login_at: string;
  logout_at: string | null;
  interrupted_at: string | null;
  last_activity_at: string;
  status: "ACTIVE" | "LOGGED_OUT" | "INTERRUPTED";
  total_duration_seconds: number | string;
  activity_count: number;
}

interface ActivityFilters {
  search: string;
  bookingReference: string;
  activityType: string;
  from: string;
  to: string;
}

interface SessionFilters {
  search: string;
  status: string;
  from: string;
  to: string;
  minDuration: string;
  maxDuration: string;
}

interface ApiList<T> {
  success: boolean;
  message?: string;
  total: number;
  records: T[];
}

interface SessionDetails {
  session: AuditSession;
  activities: AuditActivity[];
}

const pageSize = 50;

const activityOptions = [
  "BOOKING_CREATED",
  "BOOKING_MODIFIED",
  "BOOKING_CANCELLED",
  "CHECK_IN",
  "CHECK_OUT",
  "BED_WISE_CHECK_IN",
  "BED_WISE_CHECK_OUT",
  "PAYMENT_RECEIVED",
  "INVOICE_GENERATED",
  "FINAL_BILL_GENERATED",
  "REFUND_INITIATED",
  "REFUND_MEMO_SAVED",
  "REFUND_PROCESSED",
  "HOUSEKEEPING_ASSIGNED",
  "CLEANING_COMPLETED",
  "LOGIN",
  "LOGOUT",
  "FAILED_LOGIN_ATTEMPT",
  "UNAUTHORIZED_ACCESS_ATTEMPT",
];

const activityLabel = (value: string): string =>
  value.split("_").map((part) => part.charAt(0) + part.slice(1).toLowerCase()).join(" ");

const formatDateTime = (value: string | null | undefined): string => {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  });
};

const formatDate = (date: Date): string => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};

const formatDuration = (value: number | string): string => {
  const totalMinutes = Math.max(0, Math.floor(Number(value || 0) / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${String(minutes).padStart(2, "0")}m`;
};

const money = (value: number | string): string =>
  `₹${Number(value || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const escapeHtml = (value: unknown): string =>
  String(value ?? "—")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const escapeXml = (value: unknown): string =>
  escapeHtml(value).replace(/&#39;/g, "&apos;");

const buildExcelXml = (sheetName: string, headers: string[], rows: unknown[][]): string => {
  const createRow = (cells: unknown[]) =>
    `<Row>${cells.map((cell) => `<Cell><Data ss:Type="String">${escapeXml(cell)}</Data></Cell>`).join("")}</Row>`;
  return `<?xml version="1.0"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="${escapeXml(sheetName.slice(0, 31))}">
  <Table>${createRow(headers)}${rows.map(createRow).join("")}</Table>
 </Worksheet>
</Workbook>`;
};

const downloadExcel = (fileName: string, xml: string) => {
  const url = URL.createObjectURL(new Blob([xml], { type: "application/vnd.ms-excel;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
};

const buildPdfHtml = (
  title: string,
  subtitle: string,
  headers: string[],
  rows: unknown[][],
): string => `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
body{font:12px Arial,sans-serif;color:#1f2d22;margin:24px}h1{color:#355d3b;margin:0 0 5px}
p{color:#59675a;margin:0 0 16px}table{width:100%;border-collapse:collapse}
th,td{border:1px solid #aebbad;padding:6px;text-align:left;vertical-align:top}
th{background:#edf4eb}footer{margin-top:16px;color:#59675a;font-size:10px}
</style></head><body><h1>ESM Rest House · ${escapeHtml(title)}</h1>
<p>${escapeHtml(subtitle)}</p><table><thead><tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr></thead>
<tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>
<footer>Generated ${escapeHtml(formatDateTime(new Date().toISOString()))} · ESM Rest House</footer></body></html>`;

const queryString = (params: Record<string, string | number>) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (String(value) !== "") query.set(key, String(value));
  }
  return query.toString();
};

function ReceptionistAudit({ user, initialTab, onBack, onLogout }: Props) {
  const [tab, setTab] = useState<AuditTab>(initialTab);
  const [overview, setOverview] = useState<AuditOverview | null>(null);
  const [activities, setActivities] = useState<AuditActivity[]>([]);
  const [sessions, setSessions] = useState<AuditSession[]>([]);
  const [activityTotal, setActivityTotal] = useState(0);
  const [sessionTotal, setSessionTotal] = useState(0);
  const [activityPage, setActivityPage] = useState(0);
  const [sessionPage, setSessionPage] = useState(0);
  const [activityFilters, setActivityFilters] = useState<ActivityFilters>({
    search: "", bookingReference: "", activityType: "", from: "", to: "",
  });
  const [sessionFilters, setSessionFilters] = useState<SessionFilters>({
    search: "", status: "", from: "", to: "", minDuration: "", maxDuration: "",
  });
  const [sessionPreset, setSessionPreset] = useState("all");
  const [activityPreset, setActivityPreset] = useState("all");
  const [selectedActivity, setSelectedActivity] = useState<AuditActivity | null>(null);
  const [sessionDetails, setSessionDetails] = useState<SessionDetails | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");

  const loadOverview = useCallback(async () => {
    const response = await apiFetch("http://localhost:5000/api/receptionist-audit/overview", {
      cache: "no-store",
    });
    const data = await response.json() as { success: boolean; overview?: AuditOverview; message?: string };
    if (!response.ok || !data.success || !data.overview) {
      throw new Error(data.message || "Unable to load receptionist overview.");
    }
    setOverview(data.overview);
  }, []);

  const loadActivities = useCallback(async (offset: number, limit = pageSize) => {
    const query = queryString({ ...activityFilters, limit, offset });
    const response = await apiFetch(`http://localhost:5000/api/receptionist-audit/activities?${query}`, {
      cache: "no-store",
    });
    const data = await response.json() as ApiList<AuditActivity> & { activities?: AuditActivity[] };
    if (!response.ok || !data.success || !Array.isArray(data.activities)) {
      throw new Error(data.message || "Unable to load activity records.");
    }
    setActivities(data.activities);
    setActivityTotal(Number(data.total || 0));
  }, [activityFilters]);

  const loadSessions = useCallback(async (offset: number, limit = pageSize) => {
    const query = queryString({ ...sessionFilters, limit, offset });
    const response = await apiFetch(`http://localhost:5000/api/receptionist-audit/sessions?${query}`, {
      cache: "no-store",
    });
    const data = await response.json() as ApiList<AuditSession> & { sessions?: AuditSession[] };
    if (!response.ok || !data.success || !Array.isArray(data.sessions)) {
      throw new Error(data.message || "Unable to load session records.");
    }
    setSessions(data.sessions);
    setSessionTotal(Number(data.total || 0));
  }, [sessionFilters]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      await Promise.all([
        loadOverview(),
        tab === "activities" ? loadActivities(activityPage * pageSize) : loadSessions(sessionPage * pageSize),
      ]);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load audit data.");
    } finally {
      setLoading(false);
    }
  }, [activityPage, loadActivities, loadOverview, loadSessions, sessionPage, tab]);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      void refresh();
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [refresh]);

  const openSession = async (sessionId: string) => {
    setError("");
    try {
      const response = await apiFetch(`http://localhost:5000/api/receptionist-audit/sessions/${sessionId}`, {
        cache: "no-store",
      });
      const data = await response.json() as { success: boolean; session?: AuditSession; activities?: AuditActivity[]; message?: string };
      if (!response.ok || !data.success || !data.session || !Array.isArray(data.activities)) {
        throw new Error(data.message || "Unable to load session details.");
      }
      setSessionDetails({ session: data.session, activities: data.activities });
    } catch (detailError) {
      setError(detailError instanceof Error ? detailError.message : "Unable to load session details.");
    }
  };

  const setDatePreset = (preset: string, target: "activity" | "session") => {
    const today = new Date();
    const end = formatDate(today);
    const startDate = new Date(today);
    if (preset === "yesterday") startDate.setDate(startDate.getDate() - 1);
    if (preset === "last7") startDate.setDate(startDate.getDate() - 6);
    if (preset === "month") startDate.setDate(1);
    const from = preset === "all" || preset === "custom" ? "" : formatDate(startDate);
    const to = preset === "all" ? "" : preset === "yesterday" ? from : end;
    if (target === "activity") {
      setActivityPreset(preset);
      setActivityPage(0);
      setActivityFilters((current) => ({ ...current, from, to }));
    } else {
      setSessionPreset(preset);
      setSessionPage(0);
      setSessionFilters((current) => ({ ...current, from, to }));
    }
  };

  const exportRows = async (type: AuditTab) => {
    setExporting(true);
    setError("");
    try {
      if (type === "activities") {
        const query = queryString({ ...activityFilters, limit: 10_000, offset: 0 });
        const response = await apiFetch(`http://localhost:5000/api/receptionist-audit/activities?${query}`, { cache: "no-store" });
        const data = await response.json() as { success: boolean; activities?: AuditActivity[]; message?: string };
        if (!response.ok || !data.success || !Array.isArray(data.activities)) throw new Error(data.message || "Unable to export activity log.");
        const headers = ["Date & Time", "Receptionist", "Username", "Booking Reference", "Activity Type", "Details", "Result", "Session ID", "Related Transaction"];
        const rows = data.activities.map((item) => [
          formatDateTime(item.created_at), item.receptionist_name, item.receptionist_username,
          item.booking_reference, activityLabel(item.activity_type), JSON.stringify(item.details),
          item.action_result, item.session_id, item.related_transaction_id,
        ]);
        return { headers, rows, title: "Receptionist Activity Log" };
      }
      const query = queryString({ ...sessionFilters, limit: 10_000, offset: 0 });
      const response = await apiFetch(`http://localhost:5000/api/receptionist-audit/sessions?${query}`, { cache: "no-store" });
      const data = await response.json() as { success: boolean; sessions?: AuditSession[]; message?: string };
      if (!response.ok || !data.success || !Array.isArray(data.sessions)) throw new Error(data.message || "Unable to export session log.");
      const headers = ["Receptionist", "Username", "Session ID", "Login Date & Time", "Logout Date & Time", "Last Activity", "Duration", "Status", "Activity Count"];
      const rows = data.sessions.map((session) => [
        session.receptionist_name, session.receptionist_username, session.id,
        formatDateTime(session.login_at), formatDateTime(session.logout_at ?? session.interrupted_at),
        formatDateTime(session.last_activity_at), formatDuration(session.total_duration_seconds),
        session.status, session.activity_count,
      ]);
      return { headers, rows, title: "Receptionist Session Log" };
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : "Unable to export audit records.");
      return null;
    } finally {
      setExporting(false);
    }
  };

  const exportExcel = async () => {
    const data = await exportRows(tab);
    if (!data) return;
    const generatedDate = formatDate(new Date());
    const xml = buildExcelXml(data.title, data.headers, data.rows);
    downloadExcel(`${data.title.replace(/\s+/g, "-")}-${generatedDate}.xls`, xml);
  };

  const exportPdf = async () => {
    const data = await exportRows(tab);
    if (!data) return;
    const html = buildPdfHtml(
      data.title,
      `Generated for ${user.name} · ${formatDateTime(new Date().toISOString())}`,
      data.headers,
      data.rows,
    );
    if (window.electronAPI?.saveReportPdf) {
      try {
        const saved = await window.electronAPI.saveReportPdf(
          `${data.title.replace(/\s+/g, "-")}-${formatDate(new Date())}`,
          html,
        );
        setError(`PDF saved: ${saved.filePath}`);
        return;
      } catch (saveError) {
        setError(saveError instanceof Error ? saveError.message : "Unable to save the PDF report.");
        return;
      }
    }
    const reportWindow = window.open("", "_blank");
    if (!reportWindow) {
      setError("Allow pop-ups to print or save this PDF report.");
      return;
    }
    reportWindow.document.write(html);
    reportWindow.document.close();
    reportWindow.focus();
    reportWindow.print();
  };

  const overviewCards = useMemo(() => {
    if (!overview) return [] as Array<[string, string | number]>;
    return [
      ["Total Receptionists", overview.total_receptionists],
      ["Currently Active", overview.active_receptionists],
      ["Logged Out Today", overview.logged_out_receptionists],
      ["Today's Activities", overview.todays_total_activities],
      ["Bookings Created", overview.todays_bookings_created],
      ["Booking Cancellations", overview.todays_booking_cancellations],
      ["Check-ins", overview.todays_check_ins],
      ["Check-outs", overview.todays_check_outs],
      ["Today's Payments", `${overview.todays_payment_count} · ${money(overview.todays_payment_amount)}`],
      ["Today's Processed Refunds", `${overview.todays_refund_count} · ${money(overview.todays_refund_amount)}`],
    ] as Array<[string, string | number]>;
  }, [overview]);

  const changeActivityFilter = (key: keyof ActivityFilters, value: string) => {
    setActivityPage(0);
    setActivityFilters((current) => ({ ...current, [key]: value }));
    if (key === "from" || key === "to") setActivityPreset("custom");
  };
  const changeSessionFilter = (key: keyof SessionFilters, value: string) => {
    setSessionPage(0);
    setSessionFilters((current) => ({ ...current, [key]: value }));
    if (key === "from" || key === "to") setSessionPreset("custom");
  };

  return (
    <main className="receptionist-audit-page">
      <header className="receptionist-audit-header">
        <div>
          <span>ADMINISTRATION · AUDIT</span>
          <h1>Receptionist Management</h1>
        </div>
        <div>
          <strong>{user.name}</strong>
          <button type="button" className="secondary-action" onClick={onBack}>Admin Dashboard</button>
          <button type="button" className="secondary-action" onClick={onLogout}>Logout</button>
        </div>
      </header>

      <section className="receptionist-audit-overview" aria-label="Receptionist overview">
        {overviewCards.map(([label, value]) => (
          <article key={String(label)}>
            <span>{String(label)}</span>
            <strong>{value}</strong>
          </article>
        ))}
        {!overview && <p>Loading receptionist overview…</p>}
      </section>

      <nav className="receptionist-audit-tabs" aria-label="Receptionist audit sections">
        <button type="button" className={tab === "activities" ? "active" : ""} onClick={() => { setTab("activities"); setActivityPage(0); }}>
          Receptionist Activity Log / Audit Trail
        </button>
        <button type="button" className={tab === "sessions" ? "active" : ""} onClick={() => { setTab("sessions"); setSessionPage(0); }}>
          Receptionist Session Log
        </button>
        <button type="button" className="secondary-action" disabled={exporting} onClick={() => void exportPdf()}>
          {exporting ? "Preparing…" : "Export PDF"}
        </button>
        <button type="button" className="secondary-action" disabled={exporting} onClick={() => void exportExcel()}>
          {exporting ? "Preparing…" : "Export Excel"}
        </button>
        <button type="button" className="secondary-action" disabled={loading} onClick={() => void refresh()}>
          Refresh
        </button>
      </nav>

      {error && <p className="receptionist-audit-error" role="alert">{error}</p>}

      {tab === "activities" ? (
        <section className="receptionist-audit-content">
          <div className="receptionist-audit-filters">
            <label>Search Receptionist<input value={activityFilters.search} onChange={(event) => changeActivityFilter("search", event.target.value)} /></label>
            <label>Booking Reference<input value={activityFilters.bookingReference} onChange={(event) => changeActivityFilter("bookingReference", event.target.value)} /></label>
            <label>Activity Type<select value={activityFilters.activityType} onChange={(event) => changeActivityFilter("activityType", event.target.value)}>
              <option value="">All activity types</option>
              {activityOptions.map((option) => <option key={option} value={option}>{activityLabel(option)}</option>)}
            </select></label>
            <label>Date Range<select value={activityPreset} onChange={(event) => setDatePreset(event.target.value, "activity")}>
              <option value="all">All dates</option><option value="today">Today</option><option value="yesterday">Yesterday</option>
              <option value="last7">Last 7 Days</option><option value="month">This Month</option><option value="custom">Custom</option>
            </select></label>
            <label>From<input type="date" value={activityFilters.from} onChange={(event) => changeActivityFilter("from", event.target.value)} /></label>
            <label>To<input type="date" value={activityFilters.to} onChange={(event) => changeActivityFilter("to", event.target.value)} /></label>
          </div>
          <div className="receptionist-audit-table-wrap">
            <table>
              <thead><tr><th>Sr. No.</th><th>Date &amp; Time</th><th>Receptionist</th><th>Booking Reference</th><th>Activity Type</th><th>Details</th><th>Result</th><th></th></tr></thead>
              <tbody>
                {activities.map((activity, index) => (
                  <tr key={activity.id}>
                    <td>{activityPage * pageSize + index + 1}</td>
                    <td>{formatDateTime(activity.created_at)}</td>
                    <td>{activity.receptionist_name}</td>
                    <td>{activity.booking_reference || "—"}</td>
                    <td>{activityLabel(activity.activity_type)}</td>
                    <td>{Object.keys(activity.details || {}).filter((key) => key !== "before_after").map((key) => `${activityLabel(key)}: ${String(activity.details[key])}`).join(" · ") || "—"}</td>
                    <td><span className={`audit-result ${activity.action_result.toLowerCase()}`}>{activity.action_result}</span></td>
                    <td><button type="button" className="secondary-action" onClick={() => setSelectedActivity(activity)}>View Details</button></td>
                  </tr>
                ))}
                {!loading && activities.length === 0 && <tr><td colSpan={8}>No matching activity records.</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="receptionist-audit-pagination">
            <span>{activityTotal} record(s)</span>
            <button type="button" disabled={activityPage === 0 || loading} onClick={() => setActivityPage((page) => page - 1)}>Previous</button>
            <span>Page {activityPage + 1} of {Math.max(1, Math.ceil(activityTotal / pageSize))}</span>
            <button type="button" disabled={(activityPage + 1) * pageSize >= activityTotal || loading} onClick={() => setActivityPage((page) => page + 1)}>Next</button>
          </div>
        </section>
      ) : (
        <section className="receptionist-audit-content">
          <div className="receptionist-audit-filters">
            <label>Search Receptionist<input value={sessionFilters.search} onChange={(event) => changeSessionFilter("search", event.target.value)} /></label>
            <label>Session Status<select value={sessionFilters.status} onChange={(event) => changeSessionFilter("status", event.target.value)}>
              <option value="">All statuses</option><option value="ACTIVE">Active</option><option value="LOGGED_OUT">Logged Out</option><option value="INTERRUPTED">Interrupted / Abnormal Logout</option>
            </select></label>
            <label>Login Date Range<select value={sessionPreset} onChange={(event) => setDatePreset(event.target.value, "session")}>
              <option value="all">All dates</option><option value="today">Today</option><option value="yesterday">Yesterday</option>
              <option value="last7">Last 7 Days</option><option value="month">This Month</option><option value="custom">Custom</option>
            </select></label>
            <label>From<input type="date" value={sessionFilters.from} onChange={(event) => changeSessionFilter("from", event.target.value)} /></label>
            <label>To<input type="date" value={sessionFilters.to} onChange={(event) => changeSessionFilter("to", event.target.value)} /></label>
            <label>Min Duration (minutes)<input type="number" min="0" value={sessionFilters.minDuration} onChange={(event) => changeSessionFilter("minDuration", event.target.value)} /></label>
            <label>Max Duration (minutes)<input type="number" min="0" value={sessionFilters.maxDuration} onChange={(event) => changeSessionFilter("maxDuration", event.target.value)} /></label>
          </div>
          <div className="receptionist-audit-table-wrap">
            <table>
              <thead><tr><th>Receptionist</th><th>Session ID</th><th>Login</th><th>Logout / Interrupted</th><th>Last Activity</th><th>Duration</th><th>Status</th><th>Activities</th><th></th></tr></thead>
              <tbody>
                {sessions.map((session) => (
                  <tr key={session.id}>
                    <td>{session.receptionist_name}</td>
                    <td className="audit-session-id">{session.id}</td>
                    <td>{formatDateTime(session.login_at)}</td>
                    <td>{formatDateTime(session.logout_at ?? session.interrupted_at)}</td>
                    <td>{formatDateTime(session.last_activity_at)}</td>
                    <td>{formatDuration(session.total_duration_seconds)}</td>
                    <td><span className={`audit-status ${session.status.toLowerCase()}`}>{activityLabel(session.status)}</span></td>
                    <td>{session.activity_count}</td>
                    <td><button type="button" className="secondary-action" onClick={() => void openSession(session.id)}>View Details</button></td>
                  </tr>
                ))}
                {!loading && sessions.length === 0 && <tr><td colSpan={9}>No matching session records.</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="receptionist-audit-pagination">
            <span>{sessionTotal} record(s)</span>
            <button type="button" disabled={sessionPage === 0 || loading} onClick={() => setSessionPage((page) => page - 1)}>Previous</button>
            <span>Page {sessionPage + 1} of {Math.max(1, Math.ceil(sessionTotal / pageSize))}</span>
            <button type="button" disabled={(sessionPage + 1) * pageSize >= sessionTotal || loading} onClick={() => setSessionPage((page) => page + 1)}>Next</button>
          </div>
        </section>
      )}

      {selectedActivity && (
        <div className="receptionist-audit-overlay" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setSelectedActivity(null);
        }}>
          <section className="receptionist-audit-dialog" role="dialog" aria-modal="true" aria-labelledby="audit-activity-title">
            <h2 id="audit-activity-title">Activity Details</h2>
            <dl>
              <div><dt>Receptionist</dt><dd>{selectedActivity.receptionist_name} ({selectedActivity.receptionist_username || "unknown"})</dd></div>
              <div><dt>Timestamp</dt><dd>{formatDateTime(selectedActivity.created_at)}</dd></div>
              <div><dt>Session ID</dt><dd>{selectedActivity.session_id || "Not associated with a session"}</dd></div>
              <div><dt>Booking Reference</dt><dd>{selectedActivity.booking_reference || "—"}</dd></div>
              <div><dt>Activity</dt><dd>{activityLabel(selectedActivity.activity_type)}</dd></div>
              <div><dt>Result</dt><dd>{selectedActivity.action_result}</dd></div>
              <div><dt>Related Transaction</dt><dd>{selectedActivity.related_transaction_id || "—"}</dd></div>
            </dl>
            {Boolean(selectedActivity.details.before_after) && typeof selectedActivity.details.before_after === "object" && (
              <div className="audit-before-after">
                <h3>Changed Values</h3>
                <table><thead><tr><th>Field</th><th>Previous Value</th><th>Updated Value</th></tr></thead>
                  <tbody>{Object.entries(selectedActivity.details.before_after as Record<string, { previous: unknown; updated: unknown }>).map(([field, change]) => (
                    <tr key={field}><td>{field}</td><td>{change.previous == null ? "—" : String(change.previous)}</td><td>{change.updated == null ? "—" : String(change.updated)}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            )}
            <pre>{JSON.stringify(Object.fromEntries(Object.entries(selectedActivity.details).filter(([key]) => key !== "before_after")), null, 2)}</pre>
            <button type="button" className="primary-action" onClick={() => setSelectedActivity(null)}>Close</button>
          </section>
        </div>
      )}

      {sessionDetails && (
        <div className="receptionist-audit-overlay" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setSessionDetails(null);
        }}>
          <section className="receptionist-audit-dialog session-detail" role="dialog" aria-modal="true" aria-labelledby="audit-session-title">
            <h2 id="audit-session-title">{sessionDetails.session.receptionist_name}</h2>
            <p className="audit-session-id">Session ID: {sessionDetails.session.id}</p>
            <div className="audit-session-summary">
              <span>Login: {formatDateTime(sessionDetails.session.login_at)}</span>
              <span>Logout / Interrupted: {formatDateTime(sessionDetails.session.logout_at ?? sessionDetails.session.interrupted_at)}</span>
              <span>Duration: {formatDuration(sessionDetails.session.total_duration_seconds)}</span>
              <span>Status: {activityLabel(sessionDetails.session.status)}</span>
              <span>Total Activities: {sessionDetails.activities.length}</span>
            </div>
            <h3>Session Activity (Chronological)</h3>
            <div className="receptionist-audit-table-wrap">
              <table>
                <thead><tr><th>Time</th><th>Activity</th><th>Booking</th><th>Result</th><th>Details</th></tr></thead>
                <tbody>{sessionDetails.activities.map((activity) => (
                  <tr key={activity.id}>
                    <td>{formatDateTime(activity.created_at)}</td><td>{activityLabel(activity.activity_type)}</td>
                    <td>{activity.booking_reference || "—"}</td><td>{activity.action_result}</td>
                    <td>{Object.keys(activity.details || {}).filter((key) => key !== "before_after").map((key) => `${activityLabel(key)}: ${String(activity.details[key])}`).join(" · ") || "—"}</td>
                  </tr>
                ))}
                {sessionDetails.activities.length === 0 && <tr><td colSpan={5}>No activity recorded in this session.</td></tr>}</tbody>
              </table>
            </div>
            <button type="button" className="primary-action" onClick={() => setSessionDetails(null)}>Close</button>
          </section>
        </div>
      )}
    </main>
  );
}

export default ReceptionistAudit;
