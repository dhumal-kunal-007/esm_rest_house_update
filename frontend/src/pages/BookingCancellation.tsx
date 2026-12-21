import { useCallback, useEffect, useRef, useState } from "react";
import "../App.css";
import "./BookingCancellation.css";
import { apiFetch } from "../api";
import type { User } from "../App";
import BookingDocumentScan from "../components/BookingDocumentScan";
import CancellationMemoButton, {
  type CancellationBankDetails,
  type CancellationRecord,
} from "../components/CancellationMemoButton";
import { formatMoney, formatTime } from "../components/cancellationFormat";

interface CancellableBooking {
  booking_id: string;
  booking_reference: string;
  booking_type: "CURRENT" | "ADVANCE";
  check_in_date: string;
  check_out_date: string;
  number_of_guests: number;
  booking_person_name?: string | null;
  room_details?: string | null;
}

type CancellationDetails = Pick<CancellationRecord,
  "booking_id" | "booking_reference" | "booking_person_name" | "room_details" |
  "scheduled_check_in_at" | "cancelled_at" | "total_amount" | "amount_paid" |
  "cancellation_rule" | "cancellation_charge" | "refund_amount"
>;

interface CancellationQuote extends CancellationDetails {
  quote_key: string;
}

interface BookingCancellationProps {
  user: User;
  onBack: () => void;
  initialBookingId?: string;
}

const endpoint = "http://localhost:5000/api/booking-cancellations";
const cancellationReasons = [
  "Guest is Willing to Vacate",
  "Disciplinary / Misbehavioural Reason",
  "Administrative Reason",
];

const formatDate = (value: string) => {
  const [year, month, day] = value.slice(0, 10).split("-");
  return year && month && day ? `${day}-${month}-${year}` : value;
};

function Summary({ details, preview = false, noRefund = false }: { details: CancellationDetails; preview?: boolean; noRefund?: boolean }) {
  return (
    <>
      <div className="booking-cancellation-summary">
        <div><span>Booking Reference</span><strong>{details.booking_reference}</strong></div>
        <div><span>Applicant Name</span><strong>{details.booking_person_name || "Not recorded"}</strong></div>
        <div className="cancellation-rooms"><span>Room Number / Bed</span><strong title={details.room_details ?? ""}>{details.room_details || "Room not assigned"}</strong></div>
        <div className="cancellation-time"><span>Scheduled Check-in</span><strong>{formatTime(details.scheduled_check_in_at)}</strong></div>
        <div className="cancellation-time"><span>Cancellation Date &amp; Time{preview && " (preview)"}</span><strong>{formatTime(details.cancelled_at)}</strong></div>
        <div><span>Total Booking Amount</span><strong>{formatMoney(details.total_amount)}</strong></div>
        <div><span>Amount Paid</span><strong>{formatMoney(details.amount_paid)}</strong></div>
        <div><span>Cancellation Deduction</span><strong>{formatMoney(details.cancellation_charge)}</strong></div>
        <div className="cancellation-refund"><span>Final Refund Amount</span><strong>{formatMoney(noRefund ? 0 : details.refund_amount)}</strong></div>
      </div>
      <div className="booking-cancellation-rule">
        <strong>Cancellation Rule</strong> · {details.cancellation_rule || "Not recorded"}
      </div>
    </>
  );
}

function CancellationReceipt({
  record, bankDetails, bankProofName, autoSavePdf = false,
}: {
  record: CancellationRecord;
  bankDetails?: CancellationBankDetails | null;
  bankProofName?: string | null;
  autoSavePdf?: boolean;
}) {
  const [pdfStatus, setPdfStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [pdfMessage, setPdfMessage] = useState("");

  const savePdf = useCallback(async () => {
    setPdfStatus("saving");
    setPdfMessage("");
    try {
      const savePrintablePdf = window.electronAPI?.savePrintablePdf;
      if (!savePrintablePdf) throw new Error("PDF saving is available in the desktop app.");
      const saved = await savePrintablePdf("refund-memos", `Cancellation-${record.booking_reference}`);
      setPdfStatus("saved");
      setPdfMessage(`Cancellation PDF saved: ${saved.filePath}`);
    } catch (saveError) {
      setPdfStatus("error");
      setPdfMessage(saveError instanceof Error ? saveError.message : "Unable to save cancellation PDF.");
    }
  }, [record.booking_reference]);

  useEffect(() => {
    if (!autoSavePdf) return;
    const frame = window.requestAnimationFrame(() => void savePdf());
    return () => window.cancelAnimationFrame(frame);
  }, [autoSavePdf, savePdf]);

  return (
    <>
      <h2>Booking Cancelled</h2>
      <Summary details={record} />
      <h3>Cancellation Reason</h3>
      <p className="cancellation-record-reason">{record.cancellation_reason}</p>
      <p className="booking-cancellation-success" role="status">
        {record.refund_status === "NOT_REQUIRED" ? "No refund due." :
          `Refund status · ${record.refund_status.replaceAll("_", " ")}`}
      </p>
      <div className="booking-cancellation-actions">
        <CancellationMemoButton cancellation={record} bankDetails={bankDetails} bankProofName={bankProofName} />
        {autoSavePdf && pdfStatus === "error" && (
          <button type="button" className="secondary-action" onClick={() => void savePdf()}>Retry PDF Save</button>
        )}
      </div>
      {autoSavePdf && <p className={pdfStatus === "error" ? "booking-cancellation-error" : "booking-cancellation-success"} role={pdfStatus === "error" ? "alert" : "status"}>
        {pdfMessage || "Saving cancellation PDF…"}
      </p>}
    </>
  );
}

const emptyBankDetails = {
  accountHolder: "",
  bankName: "",
  branch: "",
  ifsc: "",
  accountNumber: "",
};

interface CancellationFormProps {
  user: User;
  booking: CancellableBooking;
  saving: boolean;
  onSaving: (value: boolean) => void;
  onCancelled: (
    record: CancellationRecord,
    bankDetails: CancellationBankDetails | null,
    bankProofName: string | null,
  ) => void;
  onUnavailable: (message: string) => void;
}

function CancellationForm({
  user, booking, saving, onSaving, onCancelled, onUnavailable,
}: CancellationFormProps) {
  const [quote, setQuote] = useState<CancellationQuote | null>(null);
  const [reason, setReason] = useState("");
  const [passbook, setPassbook] = useState<File | null>(null);
  const [bankDetails, setBankDetails] = useState(emptyBankDetails);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const submitting = useRef(false);
  const noRefund = reason === "Disciplinary / Misbehavioural Reason";

  useEffect(() => {
    const controller = new AbortController();
    const loadQuote = async () => {
      try {
        const response = await apiFetch(`${endpoint}/${encodeURIComponent(booking.booking_id)}/quote`, {
          cache: "no-store", signal: controller.signal,
        });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok || data.quote?.booking_id !== booking.booking_id || !data.quote.quote_key) {
          throw new Error(data.message || "Unable to calculate cancellation charges.");
        }
        setQuote(data.quote);
      } catch (loadError) {
        if (!controller.signal.aborted) {
          setError(loadError instanceof Error ? loadError.message : "Unable to calculate cancellation charges.");
        }
      }
    };
    void loadQuote();
    return () => controller.abort();
  }, [booking.booking_id, retry]);

  const validBankDetails =
    bankDetails.accountHolder.trim() &&
    bankDetails.bankName.trim() &&
    bankDetails.branch.trim() &&
    /^[A-Z]{4}0[A-Z0-9]{6}$/i.test(bankDetails.ifsc.trim()) &&
    /^[0-9]{9,18}$/.test(bankDetails.accountNumber.trim());

  const cancelBooking = async () => {
    if (!quote || submitting.current) return;
    if (!cancellationReasons.includes(reason)) {
      setError("Select the cancellation reason.");
      return;
    }
    if (!noRefund && !passbook) {
      setError("Upload the passbook or bank proof.");
      return;
    }
    if (!noRefund && !validBankDetails) {
      setError("Enter valid refund bank details and IFSC.");
      return;
    }

    submitting.current = true;
    onSaving(true);
    setError("");
    try {
      const formData = new FormData();
      if (passbook) formData.append("passbook", passbook);
      formData.append(
        "payload",
        JSON.stringify({
          booking_id: booking.booking_id,
          quote_key: quote.quote_key,
          reason,
          cancelled_by: user.id,
          bank_details: noRefund ? null : {
            accountHolder: bankDetails.accountHolder.trim(),
            bankName: bankDetails.bankName.trim(),
            branch: bankDetails.branch.trim(),
            ifsc: bankDetails.ifsc.trim().toUpperCase(),
            accountNumber: bankDetails.accountNumber.trim(),
          },
        })
      );
      const response = await apiFetch(endpoint, { method: "POST", body: formData });
      const data = await response.json();
      if (response.status === 409) {
        // A changed fee (including crossing 24 hours) requires a new explicit confirmation.
        if (data.quote?.booking_id === booking.booking_id && data.quote.quote_key) {
          setQuote(data.quote);
          setError(data.message || "Charges changed. Review the updated amounts and confirm again.");
        } else {
          onUnavailable(data.message || "This booking is no longer eligible for cancellation.");
        }
        return;
      }
      if (!response.ok) throw new Error(data.message || "Booking cancellation failed.");
      onCancelled(data.cancellation, noRefund ? null : bankDetails, passbook?.name ?? null);
    } catch (cancelError) {
      setError(cancelError instanceof Error ? cancelError.message : "Booking cancellation failed.");
    } finally {
      submitting.current = false;
      onSaving(false);
    }
  };

  if (!quote) {
    return error ? (
      <>
        <p role="alert" className="booking-cancellation-error">{error}</p>
        <button type="button" className="secondary-action" onClick={() => {
          setError("");
          setRetry((value) => value + 1);
        }}>Retry</button>
      </>
    ) : <p role="status">Calculating cancellation charges…</p>;
  }

  const viewBankProof = () => {
    if (!passbook) return;
    const viewer = window.open("about:blank", "_blank");
    if (!viewer) {
      setError("Allow pop-ups to view the bank proof.");
      return;
    }
    const url = URL.createObjectURL(passbook);
    viewer.opener = null;
    viewer.location.replace(url);
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
    <>
      <h2>Cancellation Details</h2>
      <Summary details={quote} preview noRefund={noRefund} />
      <fieldset disabled={saving} className="booking-cancellation-documents">
        <label>
          Cancellation Reason *
          <select required value={reason} onChange={(event) => setReason(event.target.value)}>
            <option value="" disabled>Select cancellation reason</option>
            {cancellationReasons.map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
        {!noRefund && <div className="cancellation-bank-proof">
          <label htmlFor="cancellation-bank-proof">Passbook / Bank Proof *</label>
          <div className="cancellation-bank-proof-controls">
            <input id="cancellation-bank-proof" type="file" accept="application/pdf,image/jpeg,image/png"
              onChange={(event) => setPassbook(event.target.files?.[0] ?? null)} />
            <BookingDocumentScan target="bank proof" inputId="cancellation-bank-proof" disabled={saving} onConfirm={setPassbook} />
            <button type="button" className="secondary-action" aria-label="View bank proof" disabled={!passbook} onClick={viewBankProof}>View</button>
          </div>
        </div>}
      </fieldset>
      <p className="cancellation-print-reason">Cancellation Reason · {reason || "—"}</p>

      {!noRefund && <fieldset disabled={saving} className="booking-cancellation-bank">
        <legend>Refund Bank Details</legend>
        <label>Account Holder<input value={bankDetails.accountHolder} onChange={(event) => setBankDetails((current) => ({ ...current, accountHolder: event.target.value }))} /></label>
        <label>Bank Name<input value={bankDetails.bankName} onChange={(event) => setBankDetails((current) => ({ ...current, bankName: event.target.value }))} /></label>
        <label>Branch<input value={bankDetails.branch} onChange={(event) => setBankDetails((current) => ({ ...current, branch: event.target.value }))} /></label>
        <label>IFSC<input maxLength={11} value={bankDetails.ifsc} onChange={(event) => setBankDetails((current) => ({ ...current, ifsc: event.target.value.toUpperCase() }))} /></label>
        <label>Account Number<input inputMode="numeric" minLength={9} maxLength={18} value={bankDetails.accountNumber} onChange={(event) => setBankDetails((current) => ({ ...current, accountNumber: event.target.value.replace(/\D/g, "") }))} /></label>
      </fieldset>}
      {noRefund && <p className="booking-cancellation-success" role="status">No refund due for disciplinary / misbehavioural cancellation.</p>}
      <div className="booking-cancellation-actions">
        {error ? <p className="booking-cancellation-error" role="alert">{error}</p> :
          <small>Final cancellation time is recorded on confirmation.</small>}
        <button type="button" className="secondary-action" disabled={saving} onClick={() => window.print()}>Print Details</button>
        <button type="button" className="primary-action" disabled={saving} onClick={() => void cancelBooking()}>
          {saving ? "Cancelling…" : "Confirm Cancellation"}
        </button>
      </div>
    </>
  );
}

function BookingCancellation({ user, onBack, initialBookingId }: BookingCancellationProps) {
  const [history, setHistory] = useState(false);
  const [bookings, setBookings] = useState<CancellableBooking[]>([]);
  const [records, setRecords] = useState<CancellationRecord[]>([]);
  const [selectedId, setSelectedId] = useState(initialBookingId ?? "");
  const [receipt, setReceipt] = useState<CancellationRecord | null>(null);
  const [receiptBankDetails, setReceiptBankDetails] = useState<CancellationBankDetails | null>(null);
  const [receiptBankProofName, setReceiptBankProofName] = useState<string | null>(null);
  const [autoSaveReceiptPdf, setAutoSaveReceiptPdf] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const loadBookings = async () => {
      try {
        const response = await apiFetch(`${endpoint}/${history ? "history" : "eligible"}`, {
          cache: "no-store", signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || "Unable to load bookings.");
        if (controller.signal.aborted) return;
        if (history) setRecords(data.cancellations);
        else setBookings(data.bookings);
      } catch (loadError) {
        if (!controller.signal.aborted) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load bookings.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void loadBookings();
    return () => controller.abort();
  }, [history]);

  const selectedBooking = bookings.find((booking) => booking.booking_id === selectedId);
  const list = history ? records : bookings;

  const switchList = (showHistory: boolean) => {
    if (history === showHistory) return;
    setHistory(showHistory);
    setSelectedId("");
    setReceipt(null);
    setReceiptBankDetails(null);
    setReceiptBankProofName(null);
    setAutoSaveReceiptPdf(false);
    setError("");
    setLoading(true);
    setBookings([]);
    setRecords([]);
  };

  const removeSelected = () => {
    setBookings((current) => current.filter((booking) => booking.booking_id !== selectedId));
    setSelectedId("");
  };

  return (
    <main className="booking-cancellation-screen">
      <header className="booking-cancellation-header">
        <div>
          <span>Receptionist · Booking Cancellation</span>
          <h1>Cancel Booking &amp; Refund</h1>
          <p>Only current and advance bookings without a check-in can be cancelled.</p>
        </div>
        <button type="button" className="secondary-action" disabled={saving} onClick={onBack}>Back to Dashboard</button>
      </header>

      <section className="booking-cancellation-layout">
        <div className="booking-cancellation-bookings">
          <div className="cancellation-list-tabs">
            <button type="button" disabled={saving} aria-pressed={!history} onClick={() => switchList(false)}>Eligible Bookings</button>
            <button type="button" disabled={saving} aria-pressed={history} onClick={() => switchList(true)}>History</button>
          </div>
          {loading ? (
            <p>Loading bookings…</p>
          ) : list.length === 0 ? (
            <p>{history ? "No cancellations found." : "No cancellable bookings are available."}</p>
          ) : (
            <div className="booking-cancellation-list">
              {list.map((booking) => (
                <button
                  type="button"
                  key={booking.booking_id}
                  disabled={saving}
                  className={selectedId === booking.booking_id ? "selected" : ""}
                  onClick={() => {
                    setSelectedId(booking.booking_id);
                    setReceipt("cancellation_reason" in booking ? booking : null);
                    setReceiptBankDetails(null);
                    setReceiptBankProofName(null);
                    setAutoSaveReceiptPdf(false);
                    setError("");
                  }}
                >
                  <strong>{booking.booking_reference}</strong>
                  <span>{booking.booking_person_name || "Booking person"}</span>
                  <span>{"cancellation_reason" in booking ? formatTime(booking.cancelled_at) :
                    `${booking.booking_type} · ${formatDate(booking.check_in_date)} – ${formatDate(booking.check_out_date)}`}</span>
                  {!("cancellation_reason" in booking) && <small>Guests · {booking.number_of_guests}</small>}
                  <small>{booking.room_details || "Room not assigned"}</small>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="booking-cancellation-form">
          {error ? <p className="booking-cancellation-error" role="alert">{error}</p> :
            receipt ? <CancellationReceipt
              record={receipt}
              bankDetails={receiptBankDetails}
              bankProofName={receiptBankProofName}
              autoSavePdf={autoSaveReceiptPdf}
            /> :
            selectedBooking ? (
              <CancellationForm
                key={selectedBooking.booking_id}
                booking={selectedBooking}
                user={user}
                saving={saving}
                onSaving={setSaving}
                onCancelled={(record, bankDetails, bankProofName) => {
                  setHistory(true);
                  setRecords((current) => [record, ...current.filter((item) => item.id !== record.id)]);
                  setBookings((current) => current.filter((item) => item.booking_id !== record.booking_id));
                  setSelectedId(record.booking_id);
                  setReceipt(record);
                  setReceiptBankDetails(bankDetails);
                  setReceiptBankProofName(bankProofName);
                  setAutoSaveReceiptPdf(true);
                  setError("");
                }}
                onUnavailable={(message) => { removeSelected(); setError(message); }}
              />
            ) : selectedId && !loading ? (
              <p className="booking-cancellation-unavailable" role="status">
                This booking is no longer eligible for cancellation. Check History for completed cancellations.
              </p>
            ) : (
              <p>{history ? "Select a cancellation to review its details and print the memo." : "Select a booking from the list."}</p>
            )}
        </div>
      </section>
    </main>
  );
}

export default BookingCancellation;
