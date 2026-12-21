import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../api";

export interface CheckoutSettlementRequest {
  booking_id: string;
  room_id?: string;
  allotment_id?: string;
  checkout_type: string;
  additional_person_count: number;
  other_relation_count: number;
}

export interface CheckoutSettlementQuote {
  original_amount: number;
  original_paid: number;
  is_credit_memo: boolean;
  delayed_checkout_charges: number;
  total_additional_charges: number;
  total_payable: number;
  settlement_paid: number;
  amount_due: number;
}

export default function CheckoutSettlementStep({
  request,
  receivedBy,
  onReadinessChange,
}: {
  request: CheckoutSettlementRequest;
  receivedBy: string;
  onReadinessChange: (ready: boolean) => void;
}) {
  const [quote, setQuote] = useState<CheckoutSettlementQuote | null>(null);
  const [method, setMethod] = useState("CASH");
  const [reference, setReference] = useState("");
  const [chequeDate, setChequeDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const key = useRef("");
  useEffect(() => {
    key.current = "";
    setQuote(null);
    setError("");
    onReadinessChange(false);
  }, [request.booking_id, request.room_id, request.allotment_id, request.checkout_type,
      request.additional_person_count, request.other_relation_count, onReadinessChange]);

  const calculate = async () => {
    setBusy(true);
    setError("");
    try {
      const response = await apiFetch("http://localhost:5000/api/check-outs/settlement/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      const data = await response.json();
      if (!response.ok || !data.quote) throw new Error(data.message || "Unable to calculate checkout charges.");
      key.current = "";
      setQuote(data.quote);
      onReadinessChange(data.quote.amount_due <= 0);
    } catch (caught) {
      onReadinessChange(false);
      setError(caught instanceof Error ? caught.message : "Unable to calculate checkout charges.");
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void calculate();
    // The request values are the only inputs for this quote.
    // eslint-disable-next-next-line react-hooks/exhaustive-deps
  }, [
    request.booking_id,
    request.room_id,
    request.allotment_id,
    request.checkout_type,
  ]);

  const confirm = async () => {
    if (!quote || quote.amount_due <= 0 || busy) return;
    if (method !== "CASH" && !reference.trim()) {
      setError(method === "CHEQUE" ? "Cheque number is required." : "Transaction/reference number is required.");
      return;
    }
    if (method === "CHEQUE" && !chequeDate) {
      setError("Cheque date is required.");
      return;
    }
    key.current ||= crypto.randomUUID();
    setBusy(true);
    setError("");
    try {
      const response = await apiFetch("http://localhost:5000/api/check-outs/settlement/payment", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key.current },
        body: JSON.stringify({
          ...request,
          amount: quote.amount_due,
          payment_method: method,
          transaction_number: method === "CASH" ? undefined : reference.trim(),
          cheque_date: method === "CHEQUE" ? chequeDate : undefined,
          received_by: receivedBy,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.message || "Payment collection failed.");
      setQuote({ ...quote, settlement_paid: quote.settlement_paid + quote.amount_due, amount_due: 0 });
      onReadinessChange(true);
    } catch (caught) {
      onReadinessChange(false);
      setError(caught instanceof Error ? caught.message : "Payment collection failed.");
    } finally {
      setBusy(false);
    }
  };

  const money = (value: number) => `₹${Number(value).toFixed(2)}`;

  if (!quote && !error) return null;
  if (quote && quote.delayed_checkout_charges <= 0 &&
      (quote.is_credit_memo || quote.amount_due <= 0)) return null;

  return (
    <section className="checkout-settlement-step" aria-label="Checkout payment">
      <h3>Calculate and collect checkout balance</h3>
      <button type="button" className="primary-action" onClick={() => void calculate()} disabled={busy}>
        {quote ? "Recalculate Charges" : "Calculate Charges"}
      </button>
      {quote && (
        <>
          <div className="checkout-settlement-summary">
            {quote.is_credit_memo ? (
              <span>Credit Memo booking (not due at checkout) <strong>{money(quote.original_amount)}</strong></span>
            ) : (
              <>
                <span>Original charges <strong>{money(quote.original_amount)}</strong></span>
                <span>Original payments <strong>{money(quote.original_paid)}</strong></span>
              </>
            )}
            {quote.delayed_checkout_charges > 0 && <span>Delayed checkout <strong>{money(quote.delayed_checkout_charges)}</strong></span>}
            <span>Total payable <strong>{money(quote.total_payable)}</strong></span>
            <span>Outstanding <strong>{money(quote.amount_due)}</strong></span>
          </div>
          {quote.amount_due <= 0 ? (
            <p role="status">No outstanding balance. Continue to checkout.</p>
          ) : (
            <div className="checkout-settlement-fields">
              <label>Payment method
                <select value={method} disabled={busy} onChange={event => setMethod(event.target.value)}>
                  <option value="CASH">Cash</option>
                  <option value="ONLINE">Online</option>
                  <option value="UPI">UPI</option>
                  <option value="CHEQUE">Cheque</option>
                </select>
              </label>
              {method !== "CASH" && (
                <label>{method === "CHEQUE" ? "Cheque number" : "Transaction/reference number"}
                  <input value={reference} disabled={busy} onChange={event => setReference(event.target.value)} />
                </label>
              )}
              {method === "CHEQUE" && (
                <label>Cheque date
                  <input type="date" value={chequeDate} disabled={busy} onChange={event => setChequeDate(event.target.value)} />
                </label>
              )}
              <button type="button" className="primary-action" disabled={busy} onClick={() => void confirm()}>
                {busy ? "Processing…" : `Confirm Payment · ${money(quote.amount_due)}`}
              </button>
            </div>
          )}
        </>
      )}
      {error && <p className="checkout-followup-error" role="alert">{error}</p>}
    </section>
  );
}
