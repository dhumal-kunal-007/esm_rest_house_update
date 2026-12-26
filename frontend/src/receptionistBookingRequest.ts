import type { DirectBookingDetails } from "./pages/Booking";
import { isBedwiseAccommodationCategory } from "./accommodationType";

export type BookingRequest = { key: string; bookingId?: string };
type PaymentIntent = {
  paymentMethod: DirectBookingDetails["paymentMethod"];
  transactionNumber: string;
  cashAmountReceived: number | null;
  creditAdvanceMethod?: "CASH" | "UPI" | "CHEQUE";
  creditAdvanceAmount?: number | null;
  creditAdvanceReference?: string;
  paymentDate: string;
  chequeDate: string | null;
  invoiceType: NonNullable<DirectBookingDetails["invoiceType"]>;
  invoiceDate: string;
};
type BookingIntent = PaymentIntent & {
  guestType: DirectBookingDetails["guestType"];
  category: string;
  requiresAuthorityApproval?: boolean;
  permissionTakenFrom?: string;
  selections: Array<{ roomId: string; bedId: string | null; guestType: DirectBookingDetails["guestType"] }>;
};
export type BookingProgress = {
  key: string;
  id: string;
  booking_reference: string;
  booking_status: string;
  approval_status: string;
  intent: BookingIntent;
  guest_ids: string[];
  accepted_guest_ids: string[];
  requires_authority_approval: boolean;
  total_amount: string | number | null;
  payment_id: string | null;
  payment_amount: string | number | null;
  payment_total_paid: string | number | null;
  invoice_id: string | null;
  allotted: boolean;
};

// Store only identifiers on the workstation. The server stores the intended
// selections and payment settings once the booking and its documents commit.
const storageKey = (scope: string) => `esm-receptionist-booking-request:${scope}`;
export function readBookingRequest(scope: string): BookingRequest | null {
  const value = localStorage.getItem(storageKey(scope));
  return value ? JSON.parse(value) as BookingRequest : null;
}
export function saveBookingRequest(scope: string, request: BookingRequest) {
  localStorage.setItem(storageKey(scope), JSON.stringify(request));
}
export function clearBookingRequest(scope: string, key: string) {
  if (readBookingRequest(scope)?.key === key) localStorage.removeItem(storageKey(scope));
}
export function beginBookingRequest(scope: string): BookingRequest {
  const pending = readBookingRequest(scope);
  if (pending) return pending;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const request = { key: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` };
  saveBookingRequest(scope, request);
  return request;
}

export function bookingIntent(details: DirectBookingDetails, guestCount: number): BookingIntent {
  const normalized = details.roomCategory.trim().toUpperCase().replace(/[\s-]+/g, "_");
  const category = isBedwiseAccommodationCategory(normalized)
    ? normalized === "HALL" ? "HALL" : "DORMITORY"
    : ["VIP", "AC"].includes(normalized) ? normalized : "NON_AC";
  const paymentDate = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Kolkata" });
  return {
    guestType: details.guestType, category, permissionTakenFrom: details.permissionTakenFrom,
    paymentMethod: details.paymentMethod, transactionNumber: details.transactionNumber,
    cashAmountReceived: details.cashAmountReceived ?? null, paymentDate, chequeDate: details.chequeDate || null,
    creditAdvanceMethod: details.creditAdvanceMethod,
    creditAdvanceAmount: details.creditAdvanceAmount ?? null,
    creditAdvanceReference: details.creditAdvanceReference || "",
    invoiceType: details.invoiceType ?? "CASH_MEMO", invoiceDate: details.invoiceDate || paymentDate,
    selections: Array.from({ length: guestCount }, (_, index) => ({
      roomId: details.roomIdsByIndex?.[index] ?? details.roomId,
      bedId: isBedwiseAccommodationCategory(details.roomCategory)
        ? details.bedIds[String(index)] ?? null
        : null,
      guestType: details.guestTypesByIndex?.[index] ?? details.guestType,
    })),
  };
}

export async function continueBookingRequest(
  initial: BookingProgress,
  userId: string,
  read: (key: string) => Promise<BookingProgress | null>,
  post: (path: string, key: string, body: Record<string, unknown>) => Promise<unknown>,
) {
  const { key, id, intent, guest_ids: guests } = initial;
  let state = initial;
  const refresh = async () => {
    const current = await read(key);
    if (!current || current.id !== id) throw new Error("Unable to confirm the saved booking.");
    if (["CANCELLED", "REJECTED"].includes(current.booking_status) || current.approval_status === "REJECTED") {
      throw new Error("This booking is closed and cannot be continued.");
    }
    return current;
  };
  const send = (path: string, body: Record<string, unknown>) => post(path, key, body);

  if (["CANCELLED", "REJECTED"].includes(state.booking_status) || state.approval_status === "REJECTED") {
    throw new Error("This booking is closed and cannot be continued.");
  }
  if (state.allotted || ["ALLOTTED", "CHECKED_IN", "CHECKED_OUT"].includes(state.booking_status)) {
    return { state, next: "COMPLETE" as const };
  }
  const legacyAuthorityApproval = Boolean(intent.requiresAuthorityApproval || state.requires_authority_approval);
  if (legacyAuthorityApproval && state.approval_status !== "APPROVED") {
    throw new Error("This historical authority request uses the retired approval workflow.");
  }
  let savedAcceptance = false;
  for (const [index, guestId] of guests.entries()) {
    if (state.accepted_guest_ids.includes(guestId)) continue;
    const selection = intent.selections[index];
    await send("/acceptances", {
      booking_id: id, guest_id: guestId, room_id: selection.roomId, bed_id: selection.bedId,
      guest_type: selection.guestType, remarks: "Receptionist direct booking accommodation.",
    });
    savedAcceptance = true;
  }
  if (savedAcceptance) state = await refresh();
  if (state.total_amount === null) {
    await send(`/bookings/${id}/pricing`, {
      guest_type: intent.guestType, accommodation_category: intent.category,
      guest_types_by_guest: Object.fromEntries(guests.flatMap((guestId, index) => {
        const selection = intent.selections[index];
        return selection.bedId ? [[guestId, selection.guestType]] : [];
      })),
    });
    state = await refresh();
  }
  if (!legacyAuthorityApproval && state.approval_status !== "APPROVED") {
    await send(`/approvals/${id}/approve`, { approver_id: userId, remarks: "Approved by Receptionist direct booking." });
    state = await refresh();
  }
  if (legacyAuthorityApproval) return { state, next: "RESUME" as const };
  if (intent.paymentMethod === "CREDIT_MEMO") {
    const created = await send(`/credit-memo-settlements/bookings/${id}`, {}) as { settlementId?: string };
    if (intent.creditAdvanceAmount && intent.creditAdvanceAmount > 0) {
      if (!created.settlementId || !intent.creditAdvanceMethod) throw new Error("Unable to prepare the Credit Memo advance payment.");
      await send(`/credit-memo-settlements/${created.settlementId}/payments`, {
        payment_date: intent.paymentDate,
        payment_mode: intent.creditAdvanceMethod,
        amount: intent.creditAdvanceAmount,
        transaction_reference: intent.creditAdvanceReference || "",
      });
    }
    await send("/allotments/lock", {
      booking_id: id,
      allotted_by: userId,
      remarks: "Room locked for a Credit Memo booking.",
    });
    state = await refresh();
  }
  if (!state.payment_id) {
    const amount = Number(state.total_amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error("The server did not return a valid booking amount.");
    await send("/payments", {
      booking_id: id, guest_id: guests[0],
      amount: intent.paymentMethod === "CREDIT_MEMO" ? 0 : intent.paymentMethod === "CASH" ? intent.cashAmountReceived ?? amount : amount,
      payment_method: intent.paymentMethod, transaction_number: intent.transactionNumber || null,
      cheque_date: intent.chequeDate, payment_date: intent.paymentDate,
      remarks: "Receptionist direct booking payment.", received_by: userId,
    });
    state = await refresh();
  }
  if (!state.invoice_id) {
    if (!state.payment_id) throw new Error("Unable to confirm the saved payment.");
    await send("/invoices", {
      booking_id: id, payment_id: state.payment_id, invoice_type: intent.invoiceType,
      invoice_date: intent.invoiceDate,
      amount: intent.paymentMethod === "CREDIT_MEMO" ? Number(state.total_amount) : Number(state.payment_amount),
      generated_by: userId,
    });
    state = await refresh();
  }
  if (intent.paymentMethod !== "CREDIT_MEMO" &&
      Number(state.payment_total_paid) >= Number(state.total_amount) &&
      state.invoice_id && !state.allotted) {
    await send("/allotments/lock", {
      booking_id: id,
      allotted_by: userId,
      remarks: `Locked after invoice ${state.invoice_id}.`,
    });
    state = await refresh();
  }
  if (state.allotted) return { state, next: "COMPLETE" as const };
  return { state, next: "RESUME" as const };
}
