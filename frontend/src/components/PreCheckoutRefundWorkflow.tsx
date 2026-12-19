import { useEffect, useMemo, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { apiFetch } from "../api";
import { formatActualStay, formatExpectedStay } from "../stayTimes";
import BookingDocumentScan from "./BookingDocumentScan";
import RefundMemoDocument from "./RefundMemoDocument";
import "./PreCheckoutRefundWorkflow.css";

interface RefundBooking {
  booking_id: string;
  booking_reference: string;
  booking_person_name?: string | null;
  booking_person_address?: string | null;
  room_number: string;
  bed_number?: number | null;
  check_in_date: string;
  actual_check_in_at?: string | null;
  expected_check_out_date: string;
  expected_check_out_time?: string | null;
}

interface RefundPayment {
  id: string;
  amount: number | string;
  payment_status: string;
  payment_method?: string;
  transaction_number?: string | null;
}

interface MemoDetails {
  refundId: string;
  memoNumber: string;
  memoDate: string | null;
  generatedAt: string;
  bookingDate: string | null;
  originalAmount: number;
  refundAmount: number;
  deductionAmount: number;
  reason: string;
  remarks: string;
  accountHolder: string;
  bankName: string;
  branch: string;
  accountNumber: string;
  ifsc: string;
  passbookReference: string;
  processed: boolean;
}

interface Props {
  booking: RefundBooking;
  userName: string;
  onBack: () => void;
  onMemoSaved: (bookingId: string) => void;
}

const successfulPaymentStatuses = new Set(["SUCCESS", "COMPLETED", "PAID", "RECEIVED"]);
const emptyBankDetails = {
  accountHolder: "",
  bankName: "",
  branch: "",
  accountNumber: "",
  ifsc: "",
};

const formatMoney = (value: number | string | null | undefined): string =>
  `₹${Number(value ?? 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const formatDate = (value: string | null): string => {
  if (!value) return "—";
  const [year, month, day] = value.slice(0, 10).split("-");
  return `${day}-${month}-${year}`;
};

export default function PreCheckoutRefundWorkflow({
  booking,
  userName,
  onBack,
  onMemoSaved,
}: Props) {
  const [payments, setPayments] = useState<RefundPayment[]>([]);
  const [paymentId, setPaymentId] = useState("");
  const [refundAmount, setRefundAmount] = useState("");
  const [reason, setReason] = useState("");
  const [remarks, setRemarks] = useState("");
  const [bankDetails, setBankDetails] = useState(emptyBankDetails);
  const [confirmAccountNumber, setConfirmAccountNumber] = useState("");
  const [passbook, setPassbook] = useState<File | null>(null);
  const [memo, setMemo] = useState<MemoDetails | null>(null);
  const [pdfSaved, setPdfSaved] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const successfulPayments = useMemo(
    () => payments.filter((payment) => successfulPaymentStatuses.has(payment.payment_status.toUpperCase())),
    [payments],
  );
  const selectedPayment = successfulPayments.find((payment) => payment.id === paymentId) ?? successfulPayments[0];
  const originalAmount = Number(selectedPayment?.amount ?? 0);
  const refundValue = Number(refundAmount);
  const deductionAmount = originalAmount - refundValue;
  const amountValid = /^\d+(?:\.\d{1,2})?$/.test(refundAmount.trim()) &&
    Number.isFinite(refundValue) && refundValue > 0 && refundValue <= originalAmount;
  const passbookValid = Boolean(passbook && passbook.size <= 5 * 1024 * 1024 &&
    ["application/pdf", "image/jpeg", "image/png"].includes(passbook.type));
  const bankDetailsValid = Boolean(
    bankDetails.accountHolder.trim() &&
    bankDetails.bankName.trim() &&
    bankDetails.branch.trim() &&
    /^[0-9]{9,18}$/.test(bankDetails.accountNumber.trim()) &&
    bankDetails.accountNumber.trim() === confirmAccountNumber.trim() &&
    /^[A-Z]{4}0[A-Z0-9]{6}$/i.test(bankDetails.ifsc.trim()),
  );
  const canSave = amountValid && Boolean(reason.trim()) && bankDetailsValid && Boolean(passbook) &&
    passbookValid && !memo && !saving && Boolean(selectedPayment);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const [paymentResponse, refundResponse] = await Promise.all([
          apiFetch(`http://localhost:5000/api/payments/booking/${booking.booking_id}`, { signal: controller.signal }),
          apiFetch(`http://localhost:5000/api/refunds/pre-checkout/booking/${booking.booking_id}`, { signal: controller.signal }),
        ]);
        const paymentData = await paymentResponse.json();
        if (!paymentResponse.ok) throw new Error(paymentData.message || "Unable to load booking payments.");
        const availablePayments = Array.isArray(paymentData.payments) ? paymentData.payments as RefundPayment[] : [];
        setPayments(availablePayments);
        const firstSuccessful = availablePayments.find((payment) =>
          successfulPaymentStatuses.has(payment.payment_status.toUpperCase())
        );
        if (firstSuccessful) {
          setPaymentId(firstSuccessful.id);
          setRefundAmount(String(firstSuccessful.amount));
        }

        if (refundResponse.ok) {
          const refundData = await refundResponse.json();
          if (refundData.refund && refundData.refund_memo) {
            const details: MemoDetails = {
              refundId: refundData.refund.id,
              memoNumber: refundData.refund_memo.memo_number,
              memoDate: refundData.refund_memo.memo_date ?? null,
              generatedAt: refundData.refund_memo.created_at,
              bookingDate: refundData.booking?.booking_date ?? null,
              originalAmount: Number(refundData.refund.original_amount),
              refundAmount: Number(refundData.refund.refund_amount),
              deductionAmount: Number(refundData.refund.deduction_amount),
              reason: refundData.refund.refund_reason,
              remarks: refundData.refund.remarks ?? "",
              accountHolder: refundData.bank_details.accountHolder,
              bankName: refundData.bank_details.bankName,
              branch: refundData.bank_details.branch,
              accountNumber: refundData.bank_details.accountNumber,
              ifsc: refundData.bank_details.ifsc,
              passbookReference: refundData.refund.passbook_document_name,
              processed: refundData.refund.refund_status === "PROCESSED",
            };
            setMemo(details);
            onMemoSaved(booking.booking_id);
          } else if (refundResponse.status !== 404) {
            throw new Error(refundData.message || "Unable to load the saved refund memo.");
          }
        } else if (refundResponse.status !== 404) {
          const refundData = await refundResponse.json();
          throw new Error(refundData.message || "Unable to load the saved refund memo.");
        }
      } catch (loadError) {
        if (!controller.signal.aborted) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load refund details.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [booking.booking_id, onMemoSaved]);

  const createMemoPdf = async (details: MemoDetails) => {
    if (!window.electronAPI?.saveRefundMemoPdf) {
      setError("Refund memo PDF saving is available only in the ESM Rest House desktop app.");
      return;
    }
    try {
      const saved = await window.electronAPI.saveRefundMemoPdf(details.memoNumber);
      setPdfSaved(true);
      setNotice(`Refund memo PDF saved: ${saved.filePath}`);
      setError("");
    } catch (pdfError) {
      setPdfSaved(false);
      setError(pdfError instanceof Error ? pdfError.message : "Unable to save the refund memo PDF.");
    }
  };

  const saveMemo = async () => {
    if (saving || memo) return;
    if (!selectedPayment || !amountValid || !reason.trim() || !bankDetailsValid || !passbook) {
      setError("Complete the refund amount, reason, all bank details, matching account confirmation, and passbook upload.");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const formData = new FormData();
      formData.append("passbook", passbook);
      formData.append("payload", JSON.stringify({
        booking_id: booking.booking_id,
        payment_id: selectedPayment.id,
        original_amount: originalAmount,
        refund_amount: refundAmount,
        reason: reason.trim(),
        remarks: remarks.trim(),
        bank_details: {
          ...bankDetails,
          accountHolder: bankDetails.accountHolder.trim(),
          bankName: bankDetails.bankName.trim(),
          branch: bankDetails.branch.trim(),
          accountNumber: bankDetails.accountNumber.trim(),
          ifsc: bankDetails.ifsc.trim().toUpperCase(),
        },
        confirm_account_number: confirmAccountNumber.trim(),
      }));
      const response = await apiFetch("http://localhost:5000/api/refunds/pre-checkout", {
        method: "POST",
        body: formData,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Unable to save refund memo.");
      const details: MemoDetails = {
        refundId: data.refund.id,
        memoNumber: data.refund_memo.memo_number,
        memoDate: data.refund_memo.memo_date ?? null,
        generatedAt: data.refund_memo.created_at,
        bookingDate: data.booking?.booking_date ?? null,
        originalAmount: Number(data.refund.original_amount),
        refundAmount: Number(data.refund.refund_amount),
        deductionAmount: Number(data.refund.deduction_amount),
        reason: data.refund.refund_reason,
        remarks: data.refund.remarks ?? "",
        accountHolder: bankDetails.accountHolder.trim(),
        bankName: bankDetails.bankName.trim(),
        branch: bankDetails.branch.trim(),
        accountNumber: bankDetails.accountNumber.trim(),
        ifsc: bankDetails.ifsc.trim().toUpperCase(),
        passbookReference: data.passbook_attachment_reference,
        processed: false,
      };
      flushSync(() => setMemo(details));
      onMemoSaved(booking.booking_id);
      await createMemoPdf(details);
      if (!window.electronAPI?.saveRefundMemoPdf) {
        setNotice("Refund memo saved. Save or print its PDF from this screen.");
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save refund memo.");
    } finally {
      setSaving(false);
    }
  };

  const processRefund = async () => {
    if (!memo || memo.processed || saving || !pdfSaved) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(`http://localhost:5000/api/refunds/${memo.refundId}/process`, {
        method: "POST",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Unable to process refund.");
      setMemo((current) => current ? { ...current, processed: true } : current);
      setNotice("Refund processed. Check-out remains a separate dashboard action.");
    } catch (processError) {
      setError(processError instanceof Error ? processError.message : "Unable to process refund.");
    } finally {
      setSaving(false);
    }
  };

  const checkoutLabel = `${booking.room_number}${booking.bed_number == null ? "" : ` · Bed ${booking.bed_number}`}`;
  const displayMemo = memo;

  return <>
    <section className="receptionist-occupants-panel pre-checkout-refund-workspace">
      <div className="pre-checkout-refund-form-panel">
        <div className="receptionist-panel-heading">
          <h2>Pre Check-Out Refund</h2>
          <span>{checkoutLabel}</span>
        </div>
        {loading ? <p role="status">Loading payments and refund status…</p> : (
          <>
            {memo ? (
              <div className="pre-checkout-refund-saved" role="status">
                <strong>Refund memo saved</strong>
                <span>Memo {memo.memoNumber}</span>
                <span>Refund {formatMoney(memo.refundAmount)} · Deduction {formatMoney(memo.deductionAmount)}</span>
                <span>{memo.processed ? "Refund processed" : "Refund not yet processed"}</span>
                <div className="pre-checkout-refund-actions">
                  <button type="button" className="secondary-action" onClick={() => void createMemoPdf(memo)}>
                    Save Refund Memo PDF
                  </button>
                  <button type="button" className="secondary-action" onClick={() => window.print()}>
                    Print Refund Memo
                  </button>
                  {!memo.processed && (
                    <button type="button" className="primary-action" disabled={saving || !pdfSaved} onClick={() => void processRefund()}>
                      {saving ? "Processing…" : "Process / Confirm Refund"}
                    </button>
                  )}
                  <button type="button" className="secondary-action" onClick={onBack}>Return to Check-out</button>
                </div>
                {!memo.processed && <small>
                  {pdfSaved ? "Processing the refund does not check out the guest." : "Save the memo PDF before confirming the refund."}
                </small>}
              </div>
            ) : (
              <div className="pre-checkout-refund-fields">
                {successfulPayments.length === 0 ? (
                  <p role="alert">No successful payment is available for this booking.</p>
                ) : (
                  <>
                    <div className="pre-checkout-refund-amounts">
                      <label>
                        Original Payment
                        <select value={selectedPayment?.id ?? ""} onChange={(event) => {
                          setPaymentId(event.target.value);
                          const payment = successfulPayments.find((item) => item.id === event.target.value);
                          setRefundAmount(payment ? String(payment.amount) : "");
                        }}>
                          {successfulPayments.map((payment) => (
                            <option key={payment.id} value={payment.id}>
                              {formatMoney(payment.amount)} · {payment.payment_method || "Payment"} · {payment.id.slice(0, 8)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Original Payment Amount
                        <input value={formatMoney(originalAmount)} readOnly />
                      </label>
                      <label>
                        Refund Amount *
                        <input type="number" min="0.01" max={originalAmount} step="0.01" value={refundAmount}
                          onChange={(event) => setRefundAmount(event.target.value)} />
                      </label>
                      <label>
                        Deduction
                        <input value={formatMoney(Number.isFinite(deductionAmount) ? deductionAmount : 0)} readOnly />
                      </label>
                    </div>
                    <label className="pre-checkout-refund-wide">
                      Refund Reason *
                      <textarea required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
                    </label>
                    <label className="pre-checkout-refund-wide">
                      Remarks
                      <textarea maxLength={2000} value={remarks} onChange={(event) => setRemarks(event.target.value)} />
                    </label>
                    <div className="pre-checkout-refund-actions pre-checkout-refund-wide">
                      <button type="button" className="secondary-action" onClick={onBack}>Back to Check-out</button>
                      <button type="button" className="primary-action" disabled={!canSave} onClick={() => void saveMemo()}>
                        {saving ? "Saving…" : "Save Refund Memo"}
                      </button>
                    </div>
                    {!reason.trim() && <small className="pre-checkout-refund-required-hint">
                      Enter a refund reason to enable Save Refund Memo.
                    </small>}
                  </>
                )}
              </div>
            )}
            {error && <p className="pre-checkout-refund-error" role="alert">{error}</p>}
            {notice && <p className="pre-checkout-refund-notice" role="status">{notice}</p>}
          </>
        )}
      </div>

      <aside className="pre-checkout-refund-bank-panel">
        <h2>Applicant Bank Details</h2>
        {memo ? (
          <dl className="pre-checkout-refund-bank-summary">
            <div><dt>Account Holder</dt><dd>{memo.accountHolder}</dd></div>
            <div><dt>Bank</dt><dd>{memo.bankName}</dd></div>
            <div><dt>Branch</dt><dd>{memo.branch}</dd></div>
            <div><dt>Account Number</dt><dd>{memo.accountNumber}</dd></div>
            <div><dt>IFSC</dt><dd>{memo.ifsc}</dd></div>
            <div><dt>Passbook Attachment</dt><dd>{memo.passbookReference}</dd></div>
          </dl>
        ) : (
          <>
            <div className="pre-checkout-refund-bank-fields">
              <label>Account Holder Name *<input value={bankDetails.accountHolder} onChange={(event) => setBankDetails((current) => ({ ...current, accountHolder: event.target.value }))} /></label>
              <label>Bank Name *<input value={bankDetails.bankName} onChange={(event) => setBankDetails((current) => ({ ...current, bankName: event.target.value }))} /></label>
              <label>Branch Name *<input value={bankDetails.branch} onChange={(event) => setBankDetails((current) => ({ ...current, branch: event.target.value }))} /></label>
              <label>Account Number *<input inputMode="numeric" value={bankDetails.accountNumber} onChange={(event) => setBankDetails((current) => ({ ...current, accountNumber: event.target.value.replace(/\D/g, "").slice(0, 18) }))} /></label>
              <label>Confirm Account Number *<input inputMode="numeric" value={confirmAccountNumber} onChange={(event) => setConfirmAccountNumber(event.target.value.replace(/\D/g, "").slice(0, 18))} /></label>
              <label>IFSC Code *<input maxLength={11} value={bankDetails.ifsc} onChange={(event) => setBankDetails((current) => ({ ...current, ifsc: event.target.value.toUpperCase() }))} /></label>
            </div>
            <div className="pre-checkout-refund-passbook">
              <label htmlFor="pre-checkout-refund-passbook">Passbook Upload / Scan *</label>
              <div className="pre-checkout-refund-passbook-controls">
                <input id="pre-checkout-refund-passbook" type="file" accept="application/pdf,image/jpeg,image/png"
                  onChange={(event) => setPassbook(event.target.files?.[0] ?? null)} />
                <BookingDocumentScan target="passbook" inputId="pre-checkout-refund-passbook" disabled={saving} onConfirm={setPassbook} />
              </div>
              {passbook && <small>{passbook.name}</small>}
            </div>
          </>
        )}
      </aside>
    </section>

    {displayMemo && createPortal(
      <div className="refund-printable">
        <RefundMemoDocument
          title="REFUND MEMO"
          brand="SAINIK REST HOUSE"
          department="Department of Sainik Welfare"
          showLogo
          memoNumber={displayMemo.memoNumber}
          memoDate={displayMemo.memoDate}
          generatedAt={displayMemo.generatedAt}
          bookingPersonName={booking.booking_person_name ?? null}
          bookingPersonAddress={booking.booking_person_address ?? ""}
          officerName={userName}
        >
          <section className="pre-checkout-refund-memo-grid">
            <div><span>Booking Reference</span><strong>{booking.booking_reference}</strong></div>
            <div><span>Room / Bed</span><strong>{checkoutLabel}</strong></div>
            <div><span>Booking Date</span><strong>{formatDate(displayMemo.bookingDate)}</strong></div>
            <div><span>Actual Check-in</span><strong>{booking.actual_check_in_at
              ? formatActualStay(booking.actual_check_in_at)
              : formatDate(booking.check_in_date)}</strong></div>
            <div><span>Expected Check-out</span><strong>
              {formatExpectedStay(booking.expected_check_out_date, booking.expected_check_out_time)}
            </strong></div>
            <div><span>Original Payment Amount</span><strong>{formatMoney(displayMemo.originalAmount)}</strong></div>
            <div><span>Refund Amount</span><strong>{formatMoney(displayMemo.refundAmount)}</strong></div>
            <div><span>Deduction Amount</span><strong>{formatMoney(displayMemo.deductionAmount)}</strong></div>
            <div><span>Account Holder</span><strong>{displayMemo.accountHolder}</strong></div>
            <div><span>Bank Name</span><strong>{displayMemo.bankName}</strong></div>
            <div><span>Branch</span><strong>{displayMemo.branch}</strong></div>
            <div><span>Account Number</span><strong>{displayMemo.accountNumber}</strong></div>
            <div><span>IFSC Code</span><strong>{displayMemo.ifsc}</strong></div>
            <div><span>Passbook Attachment</span><strong>{displayMemo.passbookReference}</strong></div>
            <div><span>Refund Reason</span><strong>{displayMemo.reason}</strong></div>
            <div><span>Remarks</span><strong>{displayMemo.remarks || "—"}</strong></div>
            <div><span>Prepared By</span><strong>{userName}</strong></div>
            <div><span>Refund Status</span><strong>{displayMemo.processed ? "Processed" : "Memo saved — not processed"}</strong></div>
          </section>
          <p className="pre-checkout-refund-generated-footer">Computer-generated document · Generated {new Date(displayMemo.generatedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</p>
        </RefundMemoDocument>
      </div>,
      document.body
    )}
  </>;
}
