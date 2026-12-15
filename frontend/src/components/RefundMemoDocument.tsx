import { formatTime } from "./cancellationFormat";
import type { ReactNode } from "react";

interface RefundMemoDocumentProps {
  title: string;
  memoNumber: string | null;
  memoDate: string | null;
  generatedAt?: string | null;
  bookingPersonName: string | null;
  bookingPersonAddress?: string;
  officerName?: string;
  isMarathi?: boolean;
  children: ReactNode;
}

// Shared paper format for checkout refunds and cancelled bookings.
export default function RefundMemoDocument({
  title, memoNumber, memoDate, generatedAt, bookingPersonName, bookingPersonAddress,
  officerName, isMarathi, children,
}: RefundMemoDocumentProps) {
  const tr = (en: string, mr: string) => isMarathi ? mr : en;
  return (
    <div className="refund-memo-print-document">
      <header className="refund-memo-print-header">
        <div className="refund-memo-brand">ESM REST HOUSE, PUNE</div>
        <div className="refund-memo-print-title">{title}</div>
        <div className="refund-memo-print-number">
          {memoNumber && <>
            <span>{tr("Refund Memo No.", "रिफंड मेमो क्र.")}</span>
            <strong>{memoNumber}</strong>
          </>}
          {memoDate && <span>{tr("Date", "दिनांक")}: {memoDate}</span>}
          {generatedAt && <span>{tr("Generated at", "तयार केल्याची वेळ")}: {formatTime(generatedAt)}</span>}
        </div>
      </header>

      <section className="refund-memo-print-person">
        <div className="refund-memo-print-section-label">{tr("BOOKING PERSON", "बुकिंग व्यक्ती")}</div>
        <h2>{bookingPersonName || "-"}</h2>
        {bookingPersonAddress !== undefined && <p>{bookingPersonAddress || "-"}</p>}
      </section>

      {children}

      <footer className="refund-memo-print-signatures">
        <div><span>{tr("Booking person's signature", "बुकिंग व्यक्तीची स्वाक्षरी")}</span></div>
        <div><span>{tr("Authorized officer", "अधिकृत अधिकारी")}</span><strong>{officerName}</strong></div>
      </footer>
    </div>
  );
}
