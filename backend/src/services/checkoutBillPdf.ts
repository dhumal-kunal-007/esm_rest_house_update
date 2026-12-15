import { pool } from "../config/db.js";
import { isBillNumber } from "./bookingReference.js";
import {
  decryptBookingDocument,
  encryptBookingDocument,
  getDocumentEncryptionKey,
} from "./bookingDocuments.js";

// The bill number alone can be reused after a reset. Match the bill and its
// booking as well, and never overwrite the first PDF accepted for this email.
const pendingBill = `
  b.id = $1 AND b.booking_id = $2 AND b.bill_number = $3
  AND q.booking_id = b.booking_id AND q.attach_bill
  AND q.status = 'PENDING' AND q.bill_pdf_encrypted IS NULL
`;

export async function needsCheckoutBillPdf(billId: string, bookingId: string, billNumber: string) {
  const result = await pool.query(
    `SELECT 1 FROM checkout_email_queue q, bills b WHERE ${pendingBill}`,
    [billId, bookingId, billNumber]
  );
  return result.rows.length > 0;
}

export function isCheckoutBillPdf(content: unknown): content is Buffer {
  return Buffer.isBuffer(content) && content.length >= 1024 &&
    content.length <= 5 * 1024 * 1024 &&
    content.subarray(0, 5).toString("latin1") === "%PDF-" &&
    content.subarray(-64).toString("latin1").trimEnd().endsWith("%%EOF");
}

export async function storeCheckoutBillPdf(
  billId: string, bookingId: string, billNumber: string, content: Buffer
) {
  const encrypted = encryptBookingDocument(content, getDocumentEncryptionKey());
  await pool.query(
    `UPDATE checkout_email_queue q
     SET bill_id = b.id, bill_pdf_encrypted = $4, bill_pdf_iv = $5, bill_pdf_auth_tag = $6,
         next_attempt_at = now(), last_error = NULL
     FROM bills b WHERE ${pendingBill}`,
    [billId, bookingId, billNumber, encrypted.encryptedContent, encrypted.iv, encrypted.authTag]
  );
}

// Only the server-side email worker reads the stored document.
export async function getCheckoutBillPdf(
  bookingId: string
): Promise<{ filename: string; content: Buffer } | null> {
  const { rows: [bill] } = await pool.query(
    `SELECT b.bill_number, q.bill_pdf_encrypted, q.bill_pdf_iv, q.bill_pdf_auth_tag
     FROM checkout_email_queue q
     JOIN bills b ON b.id = q.bill_id AND b.booking_id = q.booking_id
     WHERE q.booking_id = $1 AND q.attach_bill AND q.status = 'PENDING'
       AND q.bill_pdf_encrypted IS NOT NULL`,
    [bookingId]
  );
  if (!bill) return null;
  const content = decryptBookingDocument(
    bill.bill_pdf_encrypted, bill.bill_pdf_iv, bill.bill_pdf_auth_tag, getDocumentEncryptionKey()
  );
  if (!isCheckoutBillPdf(content) || !isBillNumber(bill.bill_number)) {
    throw new Error("Invalid checkout bill attachment.");
  }
  return { filename: `Checkout-Bill-${bill.bill_number}.pdf`, content };
}
