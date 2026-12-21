import { useEffect, useMemo, useState } from "react";
import "../App.css";
import { API_BASE_URL, apiFetch } from "../api";
import type { User } from "../App";
import "./RefundLog.css";

interface RefundRecord {
  id: string;
  booking_reference: string;
  booking_person_name: string;
  guest_names: string;
  entry_type: "CANCELLATION" | "REFUND";
  accommodation_type: "DM" | "ROOM";
  accommodation_details: string;
  original_amount: number | string;
  deduction_amount: number | string;
  refund_amount: number | string;
  refund_reason: string;
  refund_status: string;
  entry_date: string;
  memo_number: string;
}

interface RefundLogProps {
  user: User;
  onBack: () => void;
}

type RefundFilter = "ALL" | "DM" | "ROOM";

const formatMoney = (value: number | string) =>
  `₹${Number(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const formatDate = (value: string) =>
  new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

export default function RefundLog({ user, onBack }: RefundLogProps) {
  const [refunds, setRefunds] = useState<RefundRecord[]>([]);
  const [filter, setFilter] = useState<RefundFilter>("ALL");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      setLoading(true);
      setError("");
      try {
        const response = await apiFetch(`${API_BASE_URL}/api/refunds/log`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok || !data.success) {
          throw new Error(data.message || "Unable to load refund log.");
        }
        if (Array.isArray(data.refunds)) setRefunds(data.refunds as RefundRecord[]);
      } catch (loadError) {
        if (!controller.signal.aborted) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load refund log.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [refresh]);

  const visibleRefunds = useMemo(
    () => filter === "ALL" ? refunds : refunds.filter((refund) => refund.accommodation_type === filter),
    [filter, refunds],
  );

  return (
    <main className="recent-bookings-screen refund-log-screen">
      <header className="recent-bookings-header">
        <div>
          <span>Receptionist</span>
          <h1>Refund Log</h1>
          <p>Processed refunds and cancellation refunds for DM and room bookings.</p>
        </div>
        <div>
          <strong>{user.name}</strong>
          <button type="button" className="secondary-action" disabled={loading} onClick={() => setRefresh((value) => value + 1)}>
            Refresh
          </button>
          <button type="button" className="secondary-action" onClick={onBack}>
            Back to Dashboard
          </button>
        </div>
      </header>

      <nav className="refund-log-filters" aria-label="Filter refunds by accommodation">
        {(["ALL", "DM", "ROOM"] as const).map((value) => (
          <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
            {value === "ALL" ? "All" : value === "ROOM" ? "Room" : "DM"}
          </button>
        ))}
      </nav>

      {error && <p className="recent-bookings-error" role="alert">{error}</p>}
      {loading ? (
        <p className="recent-bookings-message">Loading refund log...</p>
      ) : visibleRefunds.length === 0 ? (
        <p className="recent-bookings-message">No refunds found for this category.</p>
      ) : (
        <div className="refund-log-table-wrap">
          <table className="refund-log-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Booking / Applicant</th>
                <th>Guests</th>
                <th>Entry</th>
                <th>Type</th>
                <th>DM / Room</th>
                <th>Original</th>
                <th>Deduction</th>
                <th>Refund</th>
                <th>Status</th>
                <th>Reason</th>
                <th>Memo</th>
              </tr>
            </thead>
            <tbody>
              {visibleRefunds.map((refund) => (
                <tr key={refund.id}>
                  <td>{formatDate(refund.entry_date)}</td>
                  <td><strong>{refund.booking_reference}</strong><br />{refund.booking_person_name || "—"}</td>
                  <td>{refund.guest_names || "—"}</td>
                  <td>{refund.entry_type === "CANCELLATION" ? "Cancellation" : "Refund"}</td>
                  <td>{refund.accommodation_type === "DM" ? "DM" : "Room"}</td>
                  <td>{refund.accommodation_details || "Not recorded"}</td>
                  <td>{formatMoney(refund.original_amount)}</td>
                  <td>{formatMoney(refund.deduction_amount)}</td>
                  <td><strong>{formatMoney(refund.refund_amount)}</strong></td>
                  <td>{refund.refund_status.replaceAll("_", " ")}</td>
                  <td>{refund.refund_reason || "—"}</td>
                  <td>{refund.memo_number || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
