import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { apiFetch } from "../api";
import { useLanguage } from "../i18n/LanguageContext";
import BrandLogo from "../components/BrandLogo";
import "./CreditMemoSettlement.css";

type SettlementRow = {
  id: string;
  booking_id: string;
  credit_memo_reference: string;
  booking_reference: string;
  booking_date: string;
  check_in_date?: string;
  expected_check_out_date?: string;
  room_numbers?: string;
  applicant_name: string;
  original_amount: string;
  total_settled: string;
  outstanding_balance: string;
  status: "PENDING" | "PARTIALLY_PAID" | "SETTLED";
};

type SettlementPayment = {
  id: string;
  payment_date: string;
  payment_mode: "CASH" | "UPI" | "CHEQUE";
  amount: string;
  receipt_number: string;
  transaction_reference: string | null;
  created_at: string;
  created_by: string;
};

type SettlementDetails = {
  success: boolean;
  settlement: SettlementRow;
  history: SettlementPayment[];
};

type PaymentPayload = {
  payment_date: string;
  payment_mode: "CASH" | "UPI" | "CHEQUE";
  amount: string;
  transaction_reference: string;
};

type PendingSubmission = {
  key: string;
  fingerprint: string;
  payload: PaymentPayload;
};

const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Kolkata" });
const paymentTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" });
};
const money = (value: string | number) =>
  `₹${Number(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pendingStorageKey = (settlementId: string) => `credit-memo-settlement:pending-payment:${settlementId}`;
const paymentFingerprint = (payload: PaymentPayload) => JSON.stringify([
  payload.payment_date,
  payload.payment_mode,
  payload.amount,
  payload.transaction_reference,
]);

const isPendingSubmission = (value: unknown): value is PendingSubmission => {
  if (!value || typeof value !== "object") return false;
  const pending = value as Partial<PendingSubmission>;
  const payload = pending.payload as Partial<PaymentPayload> | undefined;
  return typeof pending.key === "string" &&
    typeof pending.fingerprint === "string" &&
    typeof payload?.payment_date === "string" &&
    ["CASH", "UPI", "CHEQUE"].includes(payload.payment_mode ?? "") &&
    typeof payload.amount === "string" &&
    typeof payload.transaction_reference === "string";
};

const fetchSettlementRegister = async (preferredId: string, showSettledBills = false) => {
  const response = await apiFetch("http://localhost:5000/api/credit-memo-settlements", { cache: "no-store" });
  const data = await response.json();
  if (!response.ok || !data.success) throw new Error(data.message || "Unable to load Credit Memo settlements.");
  const rows = data.settlements as SettlementRow[];
  const visibleRows = rows.filter(row => showSettledBills ? row.status === "SETTLED" : row.status !== "SETTLED");
  const selectedId = visibleRows.some((row) => row.id === preferredId)
    ? preferredId
    : visibleRows[0]?.id ?? "";
  return { rows, selectedId };
};

const fetchSettlementDetails = async (id: string): Promise<SettlementDetails> => {
  const response = await apiFetch(`http://localhost:5000/api/credit-memo-settlements/${encodeURIComponent(id)}`, { cache: "no-store" });
  const data = await response.json();
  if (!response.ok || !data.success) throw new Error(data.message || "Unable to load settlement history.");
  return data as SettlementDetails;
};

export default function CreditMemoSettlement({ onBack }: { onBack: () => void }) {
  const { language } = useLanguage();
  const marathi = language === "mr";
  const [rows, setRows] = useState<SettlementRow[]>([]);
  const [showSettledBills, setShowSettledBills] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [detailsState, setDetailsState] = useState<{
    id: string;
    details: SettlementDetails;
  } | null>(null);
  const details = detailsState?.id === selectedId
    ? detailsState.details
    : null;
  const visibleRows = rows.filter((row) => showSettledBills
    ? row.status === "SETTLED"
    : row.status !== "SETTLED");
  const [paymentDate, setPaymentDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [mode, setMode] = useState<"CASH" | "UPI" | "CHEQUE">("CASH");
  const [reference, setReference] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [pendingLocked, setPendingLocked] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const submission = useRef<PendingSubmission | null>(null);
  const submittingLock = useRef(false);
  const selectedIdRef = useRef("");

  const restorePaymentDraft = useCallback((id: string) => {
    submission.current = null;
    setPendingLocked(false);
    if (!id) {
      setPaymentDate(today());
      setAmount("");
      setMode("CASH");
      setReference("");
      return;
    }

    try {
      const saved = localStorage.getItem(pendingStorageKey(id));
      if (!saved) {
        setPaymentDate(today());
        setAmount("");
        setMode("CASH");
        setReference("");
        return;
      }
      const pending: unknown = JSON.parse(saved);
      if (!isPendingSubmission(pending) || pending.fingerprint !== paymentFingerprint(pending.payload)) {
        throw new Error("Saved payment retry data is invalid.");
      }
      submission.current = pending;
      setPaymentDate(pending.payload.payment_date);
      setAmount(pending.payload.amount);
      setMode(pending.payload.payment_mode);
      setReference(pending.payload.transaction_reference);
      setPendingLocked(true);
    } catch (storageError) {
      setPendingLocked(true);
      setError(storageError instanceof Error ? storageError.message : "Unable to restore the pending payment.");
    }
  }, []);

  const selectSettlement = useCallback((id: string) => {
    if (selectedIdRef.current === id) return;
    selectedIdRef.current = id;
    setSelectedId(id);
    restorePaymentDraft(id);
  }, [restorePaymentDraft]);
  const printFinalSettlement = () => {
    if (details?.settlement.status !== "SETTLED") return;
    window.print();
  };
  const saveFinalSettlement = async () => {
    if (details?.settlement.status !== "SETTLED") return;
    if (!window.electronAPI?.savePrintablePdf) {
      setError("PDF saving is available only in the desktop app.");
      return;
    }
    try {
      await window.electronAPI.savePrintablePdf(
        "reports",
        `Credit-Memo-Final-${details.settlement.booking_reference}`,
      );
      setNotice("Final settlement PDF saved.");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save final settlement PDF.");
    }
  };

  const loadRegister = useCallback(async (preferredId: string, settledView = showSettledBills) => {
    const register = await fetchSettlementRegister(preferredId, settledView);
    setRows(register.rows);
    selectSettlement(register.selectedId);
    return register.selectedId;
  }, [selectSettlement, showSettledBills]);

  const loadDetails = useCallback(async (id: string) => {
    if (!id) return;
    const details = await fetchSettlementDetails(id);
    setDetailsState({ id, details });
  }, []);

  const refresh = useCallback(async (preferredId: string, settledView = showSettledBills) => {
    try {
      const id = await loadRegister(preferredId, settledView);
      return id;
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load Credit Memo settlements.");
    } finally {
      setLoading(false);
    }
  }, [loadRegister]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const register = await fetchSettlementRegister("");
        if (cancelled) return;
        setRows(register.rows);
        selectSettlement(register.selectedId);
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load Credit Memo settlements.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [selectSettlement]);

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    const load = async () => {
      try {
        const loadedDetails = await fetchSettlementDetails(selectedId);
        if (!cancelled) setDetailsState({ id: selectedId, details: loadedDetails });
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load settlement history.");
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const submitPayment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!details || details.settlement.status === "SETTLED" || submittingLock.current) return;
    setError("");
    setNotice("");
    if (pendingLocked && !submission.current) return;
    const settlementId = selectedId;
    const payload: PaymentPayload = {
      payment_date: paymentDate,
      payment_mode: mode,
      amount,
      transaction_reference: reference.trim(),
    };
    const fingerprint = paymentFingerprint(payload);
    const pending = submission.current?.fingerprint === fingerprint
      ? submission.current
      : { key: crypto.randomUUID(), fingerprint, payload };
    if (submission.current !== pending) {
      try {
        localStorage.setItem(pendingStorageKey(settlementId), JSON.stringify(pending));
        submission.current = pending;
      } catch (storageError) {
        setError(storageError instanceof Error ? storageError.message : "Unable to save payment retry data.");
        return;
      }
    }
    submittingLock.current = true;
    setSubmitting(true);
    setPendingLocked(true);
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/credit-memo-settlements/${encodeURIComponent(settlementId)}/payments`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": pending.key,
          },
          body: JSON.stringify(pending.payload),
        }
      );
      const data = await response.json();
      if (!response.ok || !data.success) {
        if (response.status !== 409 && response.status < 500) setPendingLocked(false);
        throw new Error(data.message || "Unable to record settlement payment.");
      }
      let cleared = true;
      try {
        const saved = localStorage.getItem(pendingStorageKey(settlementId));
        if (saved) {
          const stored: unknown = JSON.parse(saved);
          if (isPendingSubmission(stored) && stored.key === pending.key) {
            localStorage.removeItem(pendingStorageKey(settlementId));
          }
        }
      } catch {
        cleared = false;
      }
      if (cleared) {
        submission.current = null;
        setPendingLocked(false);
        setAmount("");
        setReference("");
      }
      setNotice(`${marathi ? "पावती" : "Receipt"} ${data.receiptNumber} ${marathi ? "जतन झाली" : "saved"}.`);
      if (data.status === "SETTLED") setShowSettledBills(true);
      try {
        const refreshedId = await refresh(settlementId, data.status === "SETTLED");
        if (refreshedId) await loadDetails(refreshedId);
      } catch (refreshError) {
        setError(refreshError instanceof Error ? refreshError.message : "Payment succeeded, but details could not be refreshed.");
      }
      if (!cleared) setError("Payment succeeded, but retry data could not be cleared. Retry safely to confirm the same receipt.");
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Unable to record settlement payment.");
    } finally {
      submittingLock.current = false;
      setSubmitting(false);
    }
  };

  return (
    <main className="credit-memo-page">
      <header className="credit-memo-header">
        <div>
          <span>{marathi ? "प्रशासन" : "ADMINISTRATION"}</span>
          <h1>{marathi ? "क्रेडिट मेमो सेटलमेंट" : "Credit Memo Settlement"}</h1>
        </div>
        <button type="button" onClick={onBack}>{marathi ? "डॅशबोर्ड" : "Back to Dashboard"}</button>
      </header>

      {error && <p className="credit-memo-message error" role="alert">{error}</p>}
      {notice && <p className="credit-memo-message success" role="status">{notice}</p>}
      {loading ? <p>{marathi ? "लोड होत आहे..." : "Loading..."}</p> : (
        <div className="credit-memo-layout">
          <section className="credit-memo-card">
            <h2>{marathi ? "सेटलमेंट रजिस्टर" : "Settlement Register"}</h2>
            <div className="credit-memo-register-tabs" role="group" aria-label="Settlement register view">
              <button type="button" className={!showSettledBills ? "active" : ""} aria-pressed={!showSettledBills}
                onClick={() => { setShowSettledBills(false); selectSettlement(rows.find(item => item.status !== "SETTLED")?.id ?? ""); }}>Unpaid / Partially Paid</button>
              <button type="button" className={showSettledBills ? "active" : ""} aria-pressed={showSettledBills}
                onClick={() => { setShowSettledBills(true); selectSettlement(rows.find(item => item.status === "SETTLED")?.id ?? ""); }}>Settled Bills</button>
            </div>
            {visibleRows.length === 0 ? <p>{showSettledBills ? "No settled Credit Memo bills." : "No unpaid or partially paid Credit Memo bills."}</p> : (
              <div className="credit-memo-table-wrap">
                <table>
                  <thead><tr>
                    <th>{marathi ? "बुकिंग संदर्भ" : "Booking Ref"}</th>
                    <th>{marathi ? "अर्जदार" : "Applicant"}</th>
                    <th>{marathi ? "मूळ रक्कम" : "Original"}</th>
                    <th>{marathi ? "भरले" : "Paid"}</th>
                    <th>{marathi ? "बाकी" : "Outstanding"}</th>
                    <th>{marathi ? "स्थिती" : "Status"}</th>
                  </tr></thead>
                  <tbody>{visibleRows.map((row) => (
                    <tr key={row.id} className={selectedId === row.id ? "selected" : ""}>
                      <td><button className="credit-memo-row-select" disabled={submitting} onClick={() => selectSettlement(row.id)}>{row.booking_reference}</button></td>
                      <td>{row.applicant_name}</td>
                      <td>{money(row.original_amount)}</td>
                      <td>{money(row.total_settled)}</td>
                      <td>{money(row.outstanding_balance)}</td>
                      <td>{row.status.replace("_", " ")}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </section>

          {details && (
            <section className="credit-memo-card">
              {details.settlement.status === "SETTLED" && (
                <div className="credit-memo-final-header">
                  <BrandLogo alt="ESM Rest House" />
                  <div>
                    <strong>GOVERNMENT REST HOUSE</strong>
                    <h2>Final Credit Memo Settlement</h2>
                    <span>ESM REST HOUSE · PUNE</span>
                  </div>
                </div>
              )}
              <h2>{marathi ? "बुकिंग तपशील" : "Booking Details"}</h2>
              <dl className="credit-memo-details">
                <div><dt>{marathi ? "क्रेडिट मेमो" : "Credit Memo Ref"}</dt><dd>{details.settlement.credit_memo_reference}</dd></div>
                <div><dt>{marathi ? "बुकिंग संदर्भ" : "Booking Ref"}</dt><dd>{details.settlement.booking_reference}</dd></div>
                <div><dt>{marathi ? "अर्जदार" : "Applicant"}</dt><dd>{details.settlement.applicant_name}</dd></div>
                <div><dt>{marathi ? "बुकिंग तारीख" : "Booking Date"}</dt><dd>{details.settlement.booking_date}</dd></div>
                <div><dt>{marathi ? "रूम" : "Room"}</dt><dd>{details.settlement.room_numbers || "—"}</dd></div>
                <div><dt>{marathi ? "चेक-इन" : "Check-in"}</dt><dd>{details.settlement.check_in_date || "—"}</dd></div>
                <div><dt>{marathi ? "चेक-आउट" : "Check-out"}</dt><dd>{details.settlement.expected_check_out_date || "—"}</dd></div>
                <div><dt>{marathi ? "मूळ रक्कम" : "Original Amount"}</dt><dd>{money(details.settlement.original_amount)}</dd></div>
                <div><dt>{marathi ? "एकूण भरले" : "Total Settled"}</dt><dd>{money(details.settlement.total_settled)}</dd></div>
                <div><dt>{marathi ? "बाकी" : "Outstanding"}</dt><dd>{money(details.settlement.outstanding_balance)}</dd></div>
                <div><dt>{marathi ? "स्थिती" : "Status"}</dt><dd>{details.settlement.status.replace("_", " ")}</dd></div>
              </dl>

              {details.settlement.status === "SETTLED" && (
                <div className="credit-memo-final-actions">
                  <button type="button" onClick={() => void saveFinalSettlement()}>{marathi ? "अंतिम सेटलमेंट PDF जतन करा" : "Save Final Settlement PDF"}</button>
                  <button type="button" onClick={printFinalSettlement}>{marathi ? "अंतिम सेटलमेंट छापा" : "Print Final Settlement"}</button>
                </div>
              )}

              {details.settlement.status !== "SETTLED" && (
                <form className="credit-memo-payment-form" onSubmit={(event) => void submitPayment(event)}>
                  <h3>{marathi ? "पेमेंट नोंदवा" : "Record Payment"}</h3>
                  <label>{marathi ? "पेमेंट तारीख" : "Payment Date"}
                    <input type="date" required max={today()} value={paymentDate} disabled={pendingLocked || submitting} onChange={(event) => setPaymentDate(event.target.value)} />
                  </label>
                  <label>{marathi ? "रक्कम" : "Payment Amount"}
                    <input type="number" min="0.01" step="0.01" max={details.settlement.outstanding_balance} required value={amount} disabled={pendingLocked || submitting} onChange={(event) => setAmount(event.target.value)} />
                  </label>
                  <label>{marathi ? "पेमेंट पद्धत" : "Payment Mode"}
                    <select value={mode} disabled={pendingLocked || submitting} onChange={(event) => setMode(event.target.value as typeof mode)}>
                      <option value="CASH">{marathi ? "रोख" : "Cash"}</option>
                      <option value="UPI">UPI</option>
                      <option value="CHEQUE">{marathi ? "धनादेश" : "Cheque"}</option>
                    </select>
                  </label>
                  {mode !== "CASH" && <label>{marathi ? "व्यवहार संदर्भ" : "Transaction Reference"}
                    <input required maxLength={200} value={reference} disabled={pendingLocked || submitting} onChange={(event) => setReference(event.target.value)} />
                  </label>}
                  <button type="submit" disabled={submitting}>{submitting ? (marathi ? "जतन होत आहे..." : "Saving...") : (marathi ? "पेमेंट जतन करा" : "Save Payment")}</button>
                </form>
              )}

              <h3>{marathi ? "पेमेंट इतिहास" : "Settlement History"}</h3>
              <div className="credit-memo-table-wrap">
                <table>
                  <thead><tr>
                    <th>{marathi ? "तारीख" : "Date"}</th>
                    <th>{marathi ? "वेळ" : "Time"}</th>
                    <th>{marathi ? "पावती" : "Receipt"}</th>
                    <th>{marathi ? "पद्धत" : "Mode"}</th>
                    <th>{marathi ? "रक्कम" : "Amount"}</th>
                    <th>{marathi ? "संदर्भ" : "Reference"}</th>
                    <th>{marathi ? "नोंदवले" : "Created By"}</th>
                  </tr></thead>
                  <tbody>
                    {details.history.map((item) => (
                      <tr key={item.id}>
                        <td>{item.payment_date}</td><td>{paymentTime(item.created_at)}</td><td>{item.receipt_number}</td><td>{item.payment_mode}</td>
                        <td>{money(item.amount)}</td><td>{item.transaction_reference || "—"}</td><td>{item.created_by}</td>
                      </tr>
                    ))}
                    {details.history.length === 0 && <tr><td colSpan={7}>{marathi ? "अद्याप पेमेंट नाही." : "No payments recorded."}</td></tr>}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}
    </main>
  );
}
