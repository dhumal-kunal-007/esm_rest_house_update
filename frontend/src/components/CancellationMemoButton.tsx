import { createPortal } from "react-dom";
import RefundMemoDocument from "./RefundMemoDocument";
import { formatMoney, formatTime } from "./cancellationFormat";
import "./CancellationMemoButton.css";

export interface CancellationRecord {
  id: string;
  booking_id: string;
  booking_reference: string;
  booking_person_name: string | null;
  room_details: string | null;
  scheduled_check_in_at: string | null;
  cancelled_at: string;
  memo_generated_at?: string | null;
  cancellation_reason: string;
  cancellation_rule: string | null;
  rule_code: "PERCENT_25" | "ONE_DAY" | null;
  one_day_charge: number | string | null;
  total_amount: number | string | null;
  amount_paid: number | string;
  cancellation_charge: number | string;
  refund_amount: number | string;
  refund_status: string;
  refund_id: string | null;
  memo_number: string | null;
}

export interface CancellationBankDetails {
  accountHolder: string;
  bankName: string;
  branch: string;
  ifsc: string;
  accountNumber: string;
}

interface CancellationMemoButtonProps {
  cancellation: CancellationRecord;
  bankDetails?: CancellationBankDetails | null;
  bankProofName?: string | null;
}

export default function CancellationMemoButton({ cancellation, bankDetails, bankProofName }: CancellationMemoButtonProps) {
  const record = cancellation;
  const hasMemo = Boolean(record.memo_number);
  const cancelledAt = formatTime(record.cancelled_at);

  // Print the selected, persisted record. Reprints never create or approve a refund.
  return (
    <>
      <button type="button" className="secondary-action" onClick={() => window.print()}>
        {hasMemo ? "Print Refund Memo" : "Print Cancellation Statement"}
      </button>
      {createPortal(
        <section className="refund-printable cancellation-refund-printable">
          <RefundMemoDocument
            title={hasMemo ? "Cancellation Refund Memo" : "Cancellation Statement"}
            memoNumber={record.memo_number}
            memoDate={hasMemo ? null : cancelledAt}
            generatedAt={hasMemo ? record.memo_generated_at ?? record.cancelled_at : null}
            bookingPersonName={record.booking_person_name}
          >
            <section className="refund-memo-print-details">
              <div><span>Booking reference</span><strong>{record.booking_reference}</strong></div>
              <div><span>Room / bed</span><strong>{record.room_details || "Not recorded"}</strong></div>
              <div><span>Refund status</span><strong>{record.refund_status.replaceAll("_", " ")}</strong></div>
              <div><span>Scheduled check-in</span><strong>{formatTime(record.scheduled_check_in_at)}</strong></div>
              <div><span>Cancelled at</span><strong>{cancelledAt}</strong></div>
            </section>
            <section className="refund-memo-print-remarks">
              <strong>Cancellation rule</strong> · {record.cancellation_rule || "Not recorded"}
            </section>
            <table className="refund-memo-print-amounts">
              <tbody>
                <tr><th>Total booking amount</th><td>{formatMoney(record.total_amount)}</td></tr>
                <tr><th>Amount paid</th><td>{formatMoney(record.amount_paid)}</td></tr>
                <tr><th>Cancellation deduction</th><td>{formatMoney(record.cancellation_charge)}</td></tr>
                <tr className="refund-memo-print-total"><th>Final refund amount</th><td>{formatMoney(record.refund_amount)}</td></tr>
              </tbody>
            </table>
            <section className="refund-memo-print-remarks">
              <strong>Cancellation reason</strong> · {record.cancellation_reason}
            </section>
            {bankDetails && <section className="refund-memo-print-remarks">
              <strong>Refund bank details</strong>
              <div>Account holder · {bankDetails.accountHolder}</div>
              <div>Bank · {bankDetails.bankName}</div>
              <div>Branch · {bankDetails.branch}</div>
              <div>IFSC · {bankDetails.ifsc}</div>
              <div>Account number · {bankDetails.accountNumber}</div>
              {bankProofName && <div>Bank proof · {bankProofName}</div>}
            </section>}
          </RefundMemoDocument>
        </section>,
        document.body
      )}
    </>
  );
}
