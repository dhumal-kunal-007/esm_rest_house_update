import { useRef, useState } from "react";
import { formatTime } from "./cancellationFormat";
import BrandLogo from "./BrandLogo";
import "./CheckoutHousekeepingStep.css";

export interface CheckoutBillPreviewData {
  id: string;
  booking_id: string;
  bill_number: string;
  bill_date?: string;
  generated_at?: string | null;
  accommodation_rate_details?: Array<{
    room_number: string;
    bed_number: number | null;
    guest_name?: string;
    check_in_at?: string | null;
    check_out_at?: string | null;
  }>;
  booking_reference?: string;
  booking_person_name?: string;
  booking_guest_names?: string;
  guest_name?: string;
  mobile_number?: string;
  room_number?: string;
  bed_number?: number | null;
  category_name?: string;
  stay_days?: number;
  room_charges: number | string;
  food_charges: number | string;
  other_charges: number | string;
  discount_amount: number | string;
  total_amount: number | string;
  payment_status?: string;
  payment_method?: string | null;
  original_amount_paid?: number | string;
  additional_amount_paid?: number | string;
  delayed_checkout_charges?: number | string;
  amount_paid?: number | string;
  credit_memo_settlement_details?: Array<{
    payment_date: string;
    payment_mode: string;
    amount: number | string;
    transaction_reference?: string | null;
    receipt_number?: string | null;
  }>;
}

interface CheckoutBillPreviewProps {
  bill: CheckoutBillPreviewData;
  userRole: string;
  onClose: () => void;
}

function money(value: number | string) {
  return Number(value || 0).toFixed(2);
}

function CheckoutBillPreview({
  bill,
  userRole,
  onClose,
}: CheckoutBillPreviewProps) {
  const [saving, setSaving] = useState(false);
  const [savedPath, setSavedPath] = useState("");
  const [error, setError] = useState("");
  const savedDialog = useRef<HTMLDialogElement>(null);

  const savePdf = async () => {
    setSaving(true);
    setError("");
    try {
      if (!window.electronAPI?.saveBillPdf) {
        throw new Error("Final bill PDF saving requires the desktop app.");
      }

      const saved = await window.electronAPI.saveBillPdf(
        bill.bill_number,
        userRole === "ADMIN"
      );
      setSavedPath(saved.filePath);
      savedDialog.current?.showModal();
    } catch (saveError) {
      console.error("Checkout bill PDF save failed:", saveError);
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Unable to save the bill PDF."
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="checkout-followup-overlay checkout-followup-bill-overlay">
      <section
        className="checkout-followup-card checkout-followup-bill-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="checkout-bill-title"
      >
        <div className="checkout-followup-bill-toolbar">
          <div>
            <p className="checkout-followup-eyebrow">CHECK-OUT COMPLETE</p>
            <h1 id="checkout-bill-title">Final Bill Preview</h1>
          </div>
          <div className="checkout-followup-actions">
            <button type="button" className="checkout-followup-secondary" onClick={() => window.print()}>
              Print
            </button>
            <button
              type="button"
              className="checkout-followup-primary"
              onClick={() => void savePdf()}
              disabled={saving}
            >
              {saving ? "Saving…" : "Save PDF"}
            </button>
          </div>
        </div>

        {error && <p className="checkout-followup-error" role="alert">{error}</p>}

        <article className="checkout-followup-bill-printable">
          <header className="checkout-followup-bill-header">
            <div className="checkout-followup-bill-brand">
              <BrandLogo />
              <div>
              <strong>ESM REST HOUSE</strong>
              <span>Government Rest House</span>
              </div>
            </div>
            <div>
              <h2>FINAL BILL</h2>
              <span>Bill No: {bill.bill_number}</span>
              <span>Bill Date: {bill.bill_date?.slice(0, 10) || "—"}</span>
              {bill.generated_at && <span>Generated at: {formatTime(bill.generated_at)}</span>}
            </div>
          </header>

          <section className="checkout-followup-bill-details">
            <div>
              <h3>GUEST DETAILS</h3>
              <strong>{bill.booking_person_name || bill.guest_name || "—"}</strong>
              {bill.booking_guest_names && <span>Guests: {bill.booking_guest_names}</span>}
              <span>Mobile: {bill.mobile_number || "—"}</span>
              <span>Booking Ref: {bill.booking_reference || "—"}</span>
            </div>
            <div>
              <h3>STAY DETAILS</h3>
              <span>Room: {bill.room_number || "—"}{bill.bed_number == null ? "" : ` · Bed ${bill.bed_number}`}</span>
              <span>Category: {bill.category_name || "—"}</span>
              <span>Billable days: {bill.stay_days ?? "—"}</span>
            </div>
          </section>

          {Boolean(bill.accommodation_rate_details?.length) && (
            <table className="checkout-followup-bill-table">
              <thead><tr><th>Accommodation / Guest</th><th>Actual Check-in</th><th>Actual Check-out</th></tr></thead>
              <tbody>
                {bill.accommodation_rate_details?.map((stay, index) => (
                  <tr key={`${stay.room_number}-${stay.bed_number ?? "room"}-${index}`}>
                    <td>{stay.room_number}{stay.bed_number != null && ` · Bed ${stay.bed_number}`}{stay.guest_name && ` · ${stay.guest_name}`}</td>
                    <td>{stay.check_in_at || "—"}</td>
                    <td>{stay.check_out_at || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <table className="checkout-followup-bill-table">
            <thead>
              <tr><th>Description</th><th>Amount (₹)</th></tr>
            </thead>
            <tbody>
              <tr><td>Accommodation charges</td><td>{money(bill.room_charges)}</td></tr>
              <tr><td>Food charges</td><td>{money(bill.food_charges)}</td></tr>
              {Number(bill.delayed_checkout_charges ?? 0) > 0 && (
                <tr><td>Late checkout charges</td><td>{money(bill.delayed_checkout_charges ?? 0)}</td></tr>
              )}
              <tr><td>Other charges</td><td>{money(bill.other_charges)}</td></tr>
              <tr><td>Discount</td><td>−{money(bill.discount_amount)}</td></tr>
            </tbody>
            <tfoot>
              <tr><th>Gross charges</th><th>₹{money(bill.total_amount)}</th></tr>
              <tr><th>Payments received</th><th>−₹{money(bill.amount_paid ?? 0)}</th></tr>
              <tr><th>Balance payable</th><th>₹{money(Math.max(0, Number(bill.total_amount) - Number(bill.amount_paid ?? 0)))}</th></tr>
            </tfoot>
          </table>

          <p className="checkout-followup-bill-payment">
            Original booking payment: <strong>{money(bill.original_amount_paid ?? 0)}</strong>
            <br />
            Additional checkout payment: <strong>{money(bill.additional_amount_paid ?? 0)}</strong>
            <br />
            Total paid: <strong>{money(bill.amount_paid ?? 0)}</strong>
            <br />
            Outstanding balance: <strong>{money(Math.max(0, Number(bill.total_amount) - Number(bill.amount_paid ?? 0)))}</strong>
            <br />
            Payment status: <strong>{bill.payment_status || "PENDING"}</strong>
            {bill.payment_method ? ` · Method: ${bill.payment_method}` : ""}
            {bill.credit_memo_settlement_details?.map((entry, index) => (
              <span key={`${entry.receipt_number ?? entry.payment_date}-${index}`}><br />
                Credit Memo settlement: <strong>{entry.payment_date} · {entry.payment_mode} · ₹{money(entry.amount)}</strong>
                {entry.receipt_number ? ` · Receipt ${entry.receipt_number}` : ""}
                {entry.transaction_reference ? ` · Ref ${entry.transaction_reference}` : ""}
              </span>
            ))}
          </p>
        </article>
      </section>
      <dialog ref={savedDialog} className="checkout-bill-saved-dialog" aria-labelledby="checkout-bill-saved-title">
        <h2 id="checkout-bill-saved-title">Final bill PDF saved</h2>
        <p>{savedPath}</p>
        <button type="button" className="checkout-followup-primary" onClick={() => {
          savedDialog.current?.close();
          onClose();
        }}>OK</button>
      </dialog>
    </div>
  );
}

export default CheckoutBillPreview;
