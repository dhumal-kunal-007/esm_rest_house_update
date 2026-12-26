import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { apiFetch } from "../api";
import { printInvoiceDocument, withInvoicePrintScope } from "../invoicePrint";
import { formatExpectedStay } from "../stayTimes";
import Invoice, { type InvoiceData, type InvoiceType } from "./Invoice";
import { isBedRoom } from "./receptionistGuests";
import "./ReceptionistBookingResume.css";

type GuestType = InvoiceData["guestType"];
type Step = "AVAILABILITY" | "RESELECT_BED" | "GUEST_TYPE" | "RATE" | "BOOKING_CONFIRMATION" |
  "AWAITING_APPROVAL" | "PAYMENT" | "INVOICE" | "ROOM_LOCKED" | "CONFIRMED";
type Guest = {
  id: string; guest_name: string; gender: string; relationship: string; age?: number;
  mobile_number?: string; aadhaar_last4?: string; has_document: boolean;
};
type Accommodation = {
  guest_id: string; guest_name: string; room_id: string; room_number: string;
  category_name: string; bed_id?: string; bed_number?: number; guest_type?: GuestType;
};
type SavedInvoice = { invoice_number: string; invoice_type: InvoiceType; invoice_date: string; generated_at?: string | null; amount: string | number };
type InvoiceCopy = SavedInvoice & {
  id: string; payment_id: string; payment_method: InvoiceData["paymentMethod"]; payment_date: string;
  transaction_number?: string; remarks?: string;
};
type ResumeData = {
  current_step: Step;
  booking: {
    booking_reference: string; booking_type: "CURRENT" | "ADVANCE";
    approval_status: string; check_in_date: string; check_out_date: string;
    guests: Guest[];
    service_member: {
      full_name?: string; applicant_type?: string; service_number?: string; rank?: string;
      mobile?: string; email?: string; address?: string; aadhaar_last4?: string; has_document: boolean;
    };
  };
  accepted_accommodation: Accommodation[];
  pricing: { guestType: GuestType; totalAmount: string | number; accommodationDays: string | number } | null;
  progress_data?: {
    guest_type?: GuestType; dm_bed_rate_details?: InvoiceData["bedRateDetails"];
    check_in_time?: string; expected_check_out_time?: string;
    vip_permission?: { authority_role: string };
  };
  payment: {
    id: string; amount: string | number; total_paid?: string | number;
    payment_method: InvoiceData["paymentMethod"]; payment_date: string;
    cheque_date?: string;
    transaction_number?: string; remarks?: string;
  } | null;
  invoice: SavedInvoice | null;
  invoice_copies?: InvoiceCopy[];
};
type Room = {
  id: string; room_number: string; category_name: string; room_status: string;
  available_beds: number; gender_restriction?: string | null; allowed_gender?: string | null;
};
type Bed = { id: string; bed_number: number; bed_status: string };
type Selection = { roomId: string; bedId: string };

const guestTypes: Record<GuestType, string> = {
  ESM: "Ex-Serviceman", SERVING: "Serving", CIVILIAN: "Civilian",
};
const stepLabels: Record<Step, string> = {
  AVAILABILITY: "Select Room / Bed", RESELECT_BED: "Choose Another Bed", GUEST_TYPE: "Booking Rate", RATE: "Booking Rate",
  BOOKING_CONFIRMATION: "Confirm Booking Details", AWAITING_APPROVAL: "Awaiting Authority Approval",
  PAYMENT: "Payment", INVOICE: "Invoice", ROOM_LOCKED: "Booking Confirmation",
  CONFIRMED: "Booking Confirmed",
};
const money = (amount: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(amount);
const businessDate = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", dateStyle: "short" }).format(new Date());
const maskAadhaar = (last4?: string) => last4 ? `XXXX XXXX ${last4}` : undefined;
const roomMatchesGuest = (room: Room, guest: Guest) =>
  [room.gender_restriction, room.allowed_gender].every((restriction) =>
    !restriction || restriction === "ANY" || restriction === guest.gender) &&
  (room.category_name.trim().toUpperCase() !== "HALL" || guest.gender === "MALE");

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await apiFetch(`http://localhost:5000/api${path}`, { cache: "no-store", ...options });
  const data = await response.json();
  if (!response.ok || data.success === false) throw new Error(data.message || "Unable to continue the booking.");
  return data as T;
}

const post = <T = unknown,>(path: string, body: Record<string, unknown>, key?: string) => request<T>(path, {
  method: "POST", headers: { "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
  body: JSON.stringify(body),
});

function SavedField({ label, value }: { label: string; value?: string | null }) {
  return <div><dt>{label}</dt><dd>{value || "—"}</dd></div>;
}

export default function ReceptionistBookingResume({
  bookingId, requestKey, userId, userName, onBack, onLoaded, onConfirmed, actionsOnly = false,
}: {
  bookingId: string; requestKey?: string; userId: string; userName: string; onBack: () => void;
  actionsOnly?: boolean;
  onLoaded: (operation: "CURRENT" | "ADVANCE") => void;
  onConfirmed: (bookingReference: string, invoicePath?: string) => void;
}) {
  const [data, setData] = useState<ResumeData | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [bedsByRoom, setBedsByRoom] = useState<Record<string, Bed[]>>({});
  const [selections, setSelections] = useState<Record<string, Selection>>({});
  const [guestType, setGuestType] = useState<GuestType>("ESM");
  const [guestTypesById, setGuestTypesById] = useState<Record<string, GuestType>>({});
  const [method, setMethod] = useState<InvoiceData["paymentMethod"]>("CASH");
  const [transaction, setTransaction] = useState("");
  const [chequeDate, setChequeDate] = useState("");
  const [date, setDate] = useState(businessDate);
  const [amount, setAmount] = useState<string | null>(null);
  const [remarks, setRemarks] = useState("");
  const [invoiceType, setInvoiceType] = useState<InvoiceType>("CASH_MEMO");
  const [invoiceDate, setInvoiceDate] = useState(businessDate);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reloadRequired, setReloadRequired] = useState(false);
  const [selectedCopyId, setSelectedCopyId] = useState("");
  const [invoicePdf, setInvoicePdf] = useState<{ number: string; copyId?: string; path?: string; error?: string }>();
  const invoiceSavedDialog = useRef<HTMLDialogElement>(null);
  const previewDialog = useRef<HTMLDialogElement>(null);
  const confirmedHere = useRef(false);
  const selectedCopy = data?.invoice_copies?.find((invoice) => invoice.id === selectedCopyId);
  const alternateCopy = selectedCopy && selectedCopy.payment_id !== data?.payment?.id ? selectedCopy : undefined;
  const copyId = alternateCopy?.id;
  const invoiceNumber = (alternateCopy ?? data?.invoice)?.invoice_number;
  const bookingReference = data?.booking.booking_reference;
  const confirmed = data?.current_step === "CONFIRMED";
  const pdf = invoicePdf?.number === invoiceNumber && invoicePdf?.copyId === copyId ? invoicePdf : undefined;
  const savingConfirmedPdf = confirmed && !pdf?.path && !pdf?.error;
  const saveInvoicePdf = useCallback(async () => {
    if (!confirmed || !invoiceNumber || !bookingReference) return;
    setInvoicePdf({ number: invoiceNumber, copyId });
    try {
      const electronApi = window.electronAPI;
      if (!electronApi?.saveInvoicePdf) throw new Error("Open this booking in the ESM Rest House desktop app to save the PDF.");
      const saved = await withInvoicePrintScope(() =>
        electronApi.saveInvoicePdf(invoiceNumber, bookingReference, copyId)
      );
      setInvoicePdf({ number: invoiceNumber, copyId, path: saved.filePath });
    } catch (failure) {
      setInvoicePdf({ number: invoiceNumber, copyId, error: errorMessage(failure) });
    }
  }, [confirmed, invoiceNumber, bookingReference, copyId]);
  useEffect(() => {
    const task = window.setTimeout(() => void saveInvoicePdf(), 0);
    return () => window.clearTimeout(task);
  }, [saveInvoicePdf]);
  useEffect(() => {
    if (!actionsOnly && !confirmedHere.current && pdf?.path) {
      invoiceSavedDialog.current?.showModal();
      if (window.electronAPI?.openSavedInvoicePdf) {
        void window.electronAPI.openSavedInvoicePdf(pdf.path).catch((failure: unknown) => {
          setError(errorMessage(failure));
        });
      }
    }
  }, [actionsOnly, pdf?.path]);
  useEffect(() => {
    if ((actionsOnly || confirmedHere.current) && confirmed && !busy && bookingReference && pdf?.path) {
      onConfirmed(bookingReference, pdf.path);
    }
  }, [actionsOnly, confirmed, busy, bookingReference, pdf?.path, onConfirmed]);
  const submitting = useRef(false);
  const bookingPath = `/bookings/${bookingId}`;
  const totalPaid = Number(data?.payment?.total_paid ?? data?.payment?.amount ?? 0);
  const remaining = data?.pricing ? Math.max(0, Math.round((Number(data.pricing.totalAmount) - totalPaid) * 100) / 100) : 0;

  const load = async (signal?: AbortSignal) => {
    const saved = await request<ResumeData>(`${bookingPath}/resume?receptionist_dashboard=1`, { signal });
    if (saved.current_step === "AVAILABILITY" || saved.current_step === "RESELECT_BED") {
      const dates = stayQuery(saved);
      const inventory = await request<{ rooms: Room[] }>(`/rooms?${dates}`, { signal });
      if (signal?.aborted) return;
      setRooms(inventory.rooms);
      setSelections(Object.fromEntries(saved.accepted_accommodation.map((item) => [
        item.guest_id, { roomId: item.room_id, bedId: item.bed_id ?? "" },
      ])));
      if (saved.current_step === "RESELECT_BED") {
        const roomIds = [...new Set(saved.accepted_accommodation.filter((item) => item.bed_id).map((item) => item.room_id))];
        const bedEntries = await Promise.all(roomIds.map(async (roomId) => {
          const result = await request<{ beds: Bed[] }>(`/rooms/${roomId}/beds?${dates}`, { signal });
          return [roomId, result.beds] as const;
        }));
        if (signal?.aborted) return;
        setBedsByRoom((current) => ({ ...current, ...Object.fromEntries(bedEntries) }));
      }
    }
    if (signal?.aborted) return;
    const defaultType = saved.pricing?.guestType ?? saved.progress_data?.guest_type ?? "ESM";
    setGuestType(defaultType);
    setGuestTypesById(Object.fromEntries(saved.accepted_accommodation.flatMap((item) =>
      item.guest_type ? [[item.guest_id, item.guest_type]] : [])));
    setData(saved);
    setReloadRequired(false);
    onLoaded(saved.booking.booking_type);
    return saved;
  };

  useEffect(() => {
    const controller = new AbortController();
    const task = window.setTimeout(() => {
      void load(controller.signal).catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(failure));
      }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 0);
    return () => { window.clearTimeout(task); controller.abort(); };
  // The parent keys this workspace by booking ID.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingId]);

  const run = async (action: () => Promise<void>) => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try { await action(); }
    catch (failure) { setError(errorMessage(failure)); }
    finally { submitting.current = false; setBusy(false); }
  };

  const continueAfter = async (message: string) => {
    setNotice(message);
    await load();
  };

  const generateInvoice = async (payment: NonNullable<ResumeData["payment"]>, invoiceDate: string) => {
    await post("/invoices", {
      booking_id: bookingId, payment_id: payment.id, invoice_type: invoiceType,
      invoice_date: invoiceDate,
      amount: payment.payment_method === "CREDIT_MEMO"
        ? Number(data?.pricing?.totalAmount ?? 0)
        : Number(payment.amount),
      generated_by: userId,
    }, requestKey);
    await load();
  };

  const selectRoom = async (guestId: string, roomId: string) => {
    setSelections((current) => ({ ...current, [guestId]: { roomId, bedId: "" } }));
    const room = rooms.find((room) => room.id === roomId);
    if (data && room && isBedRoom(room) && !bedsByRoom[roomId]) {
      await run(async () => {
        const result = await request<{ beds: Bed[] }>(`/rooms/${roomId}/beds?${stayQuery(data)}`);
        setBedsByRoom((current) => ({ ...current, [roomId]: result.beds }));
      });
    }
  };

  const saveStep = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!data || reloadRequired) return;
    void run(async () => {
      const { booking, accepted_accommodation: accepted, payment, invoice } = data;
      switch (data.current_step) {
        case "AVAILABILITY":
        case "RESELECT_BED":
          for (const guest of booking.guests) {
            const selection = selections[guest.id];
            const existing = accepted.find((item) => item.guest_id === guest.id);
            if (existing && selection.roomId === existing.room_id && selection.bedId === (existing.bed_id ?? "")) continue;
            await post("/acceptances", {
              booking_id: bookingId, guest_id: guest.id, room_id: selection.roomId,
              bed_id: selection.bedId || null, guest_type: existing?.guest_type ?? guestType,
              ...(data.current_step === "RESELECT_BED" ? { paid_bed_reassignment: true } : {}),
            });
          }
          await continueAfter("Accommodation saved.");
          break;
        case "GUEST_TYPE":
        case "RATE":
          await post(`${bookingPath}/pricing`, {
            guest_type: guestType,
            accommodation_category: pricingCategory(accepted[0]?.category_name),
            guest_types_by_guest: Object.fromEntries(accepted.filter((item) => item.bed_id).map((item) => [item.guest_id, guestTypesById[item.guest_id] ?? guestType])),
          });
          await continueAfter("Booking rate saved.");
          break;
        case "BOOKING_CONFIRMATION":
          await post(`/approvals/${bookingId}/approve`, { approver_id: userId, remarks: "Approved by receptionist." });
          await continueAfter("Booking approved for payment.");
          break;
        case "AWAITING_APPROVAL":
          await load();
          break;
        case "PAYMENT": {
          if (!paymentReady) return;
          try {
            const saved = await post<{ payment?: NonNullable<ResumeData["payment"]> }>("/payments", {
              booking_id: bookingId, guest_id: booking.guests[0].id, amount: Number(amount ?? remaining),
              payment_method: method, transaction_number: transaction.trim() || null,
              cheque_date: method === "CHEQUE" ? chequeDate : null,
              payment_date: date, remarks: remarks.trim() || null, received_by: userId,
              previous_payment_id: requestKey ? payment?.id ?? null : undefined,
            }, requestKey);
            const latest = saved.payment ? undefined : await load();
            const savedPayment = saved.payment ?? latest?.payment;
            if (!savedPayment) throw new Error("Unable to confirm the saved payment.");
            if (!latest?.invoice) await generateInvoice(savedPayment, invoiceDate);
            setAmount(null);
            setTransaction("");
            setRemarks("");
            setChequeDate("");
            setDate(businessDate());
          } catch (failure) {
            // Reload the persisted step so a retry continues with any payment already recorded.
            const latest = await load().catch(() => undefined);
            if (!latest) setReloadRequired(true);
            else if (latest.payment?.id !== payment?.id) setAmount(null);
            throw failure;
          }
          break;
        }
        case "INVOICE":
          if (!payment) throw new Error("The saved payment could not be found.");
          try {
            await generateInvoice(payment, invoiceDate);
          } catch (failure) {
            await load().catch(() => setReloadRequired(true));
            throw failure;
          }
          break;
        case "ROOM_LOCKED": {
          if (!invoice) return;
          const saved = await post<{
            booking: { booking_reference: string };
            invoice: { invoice_number: string; generated_at?: string | null };
          }>(
            "/allotments/lock",
            {
              booking_id: bookingId,
              allotted_by: userId,
              remarks: `Locked after invoice ${invoice.invoice_number}.`,
            },
            requestKey
          );
          confirmedHere.current = true;
          setData({ ...data, current_step: "CONFIRMED", booking: { ...booking, booking_reference: saved.booking.booking_reference },
            invoice: { ...invoice, invoice_number: saved.invoice.invoice_number, generated_at: saved.invoice.generated_at } });
          await load().catch((failure: unknown) => {
            setNotice(`Booking confirmed, but saved details could not be refreshed: ${errorMessage(failure)}`);
          });
          break;
        }
      }
    });
  };

  const backButton = <button type="button" className="secondary-action" disabled={busy || savingConfirmedPdf} onClick={onBack}>Back to Recent Bookings</button>;
  const reload = () => void run(async () => { await load(); });
  if (!data) return actionsOnly
    ? <footer className="receptionist-static-actions receptionist-resume-actions-only" aria-live="polite">
        <span>{loading || busy ? "Loading booking actions…" : error}</span>
        {!loading && !busy && <button type="button" className="secondary-action" onClick={reload}>Retry</button>}
      </footer>
    : <section className="receptionist-static-status receptionist-resume-empty" aria-live="polite">
        <p>{loading || busy ? "Loading saved booking…" : error}</p>
        <div>{backButton} {!loading && !busy && <button type="button" className="primary-action" onClick={reload}>Retry</button>}</div>
      </section>;

  const { booking, pricing, payment, invoice, current_step: step } = data;
  const printedInvoice = alternateCopy ?? invoice;
  const printedPayment = alternateCopy ?? payment;
  const checkInTime = data.progress_data?.check_in_time || "13:00";
  const checkOutTime = data.progress_data?.expected_check_out_time || "13:00";
  const paymentAmount = Number(amount ?? remaining);
  const paymentReady = Number.isFinite(paymentAmount) && paymentAmount > 0 && paymentAmount <= remaining &&
    Math.round(paymentAmount * 100) / 100 === paymentAmount && Boolean(date && date <= businessDate() && invoiceDate) &&
    (method === "CASH" || Boolean(transaction.trim())) && (method !== "CHEQUE" || Boolean(chequeDate));
  const applicant = booking.service_member;
  const accepted = new Map(data.accepted_accommodation.map((item) => [item.guest_id, item]));
  const selecting = step === "AVAILABILITY" || step === "RESELECT_BED";
  const pricingStep = step === "RATE" || step === "GUEST_TYPE";
  const allAssigned = booking.guests.every((guest) => {
    const selection = selections[guest.id];
    const existing = accepted.get(guest.id);
    const room = rooms.find((item) => item.id === selection?.roomId);
    return selection?.roomId && (room ? !isBedRoom(room) || selection.bedId : existing?.room_id === selection.roomId);
  });
  const receipt = printedInvoice && printedPayment && pricing ? {
    bookingId, bookingReference: booking.booking_reference.startsWith("DRAFT-") ? "Pending confirmation" : booking.booking_reference,
    generatedAt: printedInvoice.generated_at,
    invoiceType: printedInvoice.invoice_type, invoiceDate: printedInvoice.invoice_date, invoiceNumber: confirmed ? printedInvoice.invoice_number : "Pending confirmation",
    guestName: applicant.full_name || booking.guests[0]?.guest_name || "",
    guestType: pricing.guestType, totalAmount: Number(pricing.totalAmount),
    paidAmount: printedPayment.payment_method === "CREDIT_MEMO" ? 0 : Number(printedInvoice.amount),
    balanceAmount: printedPayment.payment_method === "CREDIT_MEMO"
      ? Number(pricing.totalAmount)
      : remaining,
    paymentMethod: printedPayment.payment_method, transactionNumber: printedPayment.transaction_number || "", remarks: printedPayment.remarks || "",
  } satisfies InvoiceData : null;
  const invoiceView = receipt && printedPayment && pricing && <Invoice printOnly officerName={userName} {...receipt}
    checkIn={`${booking.check_in_date.slice(0, 10)}T${checkInTime}`} checkOut={`${booking.check_out_date.slice(0, 10)}T${checkOutTime}`} paymentDate={printedPayment.payment_date}
    bedRateDetails={data.progress_data?.dm_bed_rate_details} accommodationDays={Number(pricing.accommodationDays)}
    generatedInvoice={receipt} accommodations={data.accepted_accommodation.map((item) => ({ roomName: item.room_number, bedNumber: item.bed_number, guestName: item.guest_name }))}
    onBack={onBack} onContinue={() => {}} onContinueToRoomLock={() => {}} />;
  const actionLabel = selecting ? "Save Room / Bed" : pricingStep ? "Calculate Rent" : step === "BOOKING_CONFIRMATION" ? "Confirm and Approve" :
    step === "AWAITING_APPROVAL" ? "Refresh Approval" : step === "ROOM_LOCKED" ? "Book" : "Generate Invoice";
  const printInvoice = () => {
    if (pdf?.path && window.electronAPI?.printSavedInvoicePdf) {
      void window.electronAPI.printSavedInvoicePdf(pdf.path).catch((failure: unknown) => {
        setError(errorMessage(failure));
      });
      return;
    }
    printInvoiceDocument();
  };
  const invoiceFields = <>
    <label>Invoice Type<select value={invoiceType} disabled={busy} onChange={(event) => setInvoiceType(event.target.value as InvoiceType)}>
      <option value="CASH_MEMO">Cash Memo</option><option value="CREDIT_MEMO">Credit Memo</option>
    </select></label>
    <label>Invoice Date<input type="date" value={invoiceDate} required onChange={(event) => setInvoiceDate(event.target.value)} disabled={busy} /></label>
  </>;

  if (actionsOnly) return <form className="receptionist-static-actions receptionist-resume-actions-only" onSubmit={saveStep}>
    <span role={error ? "alert" : "status"}>
      {error || notice || (confirmed && pdf?.error ? `Invoice PDF could not be saved. ${pdf.error}` : confirmed && !pdf?.path ? "Saving invoice PDF…" : "")}
    </span>
    {receipt && !confirmed && <button type="button" className="secondary-action" disabled={busy} onClick={() => previewDialog.current?.showModal()}>Preview Invoice</button>}
    {receipt && !confirmed && <button type="submit" className="primary-action" disabled={busy || reloadRequired}>Book</button>}
    {confirmed && <button type="button" className="secondary-action" disabled={busy || !pdf?.path} onClick={printInvoice}>Print Invoice</button>}
    {confirmed && pdf?.error && <button type="button" className="secondary-action" disabled={busy} onClick={() => void saveInvoicePdf()}>Retry PDF Save</button>}
    {reloadRequired && <button type="button" className="secondary-action" disabled={busy} onClick={reload}>Refresh Booking</button>}
    {!confirmed && step !== "AWAITING_APPROVAL" &&
      !receipt &&
      <button type="submit" className="primary-action"
        disabled={busy || reloadRequired || (step === "ROOM_LOCKED" && !receipt)}
        title={busy ? "Saving…" : reloadRequired ? "Refresh booking before continuing." : step === "ROOM_LOCKED" && !receipt ? "Waiting for the invoice." : undefined}>
        {busy ? "Saving…" : actionLabel}
      </button>}
    {invoiceView && (confirmed ? createPortal(invoiceView, document.body) : <dialog ref={previewDialog} className="receptionist-invoice-preview" aria-label="Invoice preview">
      <header><h2>Invoice preview</h2><button type="button" className="secondary-action" onClick={() => previewDialog.current?.close()}>Close</button></header>
      {invoiceView}
    </dialog>)}
  </form>;

  return <form className="receptionist-resume" onSubmit={saveStep}>
    <section className="receptionist-static-controls receptionist-resume-summary" aria-label="Saved booking">
      <dl><SavedField label="Booking Reference" value={booking.booking_reference.startsWith("DRAFT-") ? "Pending confirmation" : booking.booking_reference} />
        <SavedField label="Expected Check-in" value={formatExpectedStay(booking.check_in_date, checkInTime)} />
        <SavedField label="Expected Check-out" value={formatExpectedStay(booking.check_out_date, checkOutTime)} />
        <SavedField label="Room / Bed" value={[...new Set(data.accepted_accommodation.map(accommodationLabel))].join(", ")} />
        <SavedField label="Approval" value={booking.approval_status} />
      </dl>
    </section>
    {(error || notice) && <p className="receptionist-static-status" role={error ? "alert" : "status"}>{error || notice}</p>}
    {receipt && confirmed && <p className="receptionist-static-status" role={pdf?.error ? "alert" : "status"}>
      {pdf?.error ? `Invoice PDF could not be saved. ${pdf.error}` : pdf?.path ? `Invoice PDF saved to ${pdf.path}` : "Saving invoice PDF…"}
    </p>}
    <section className="receptionist-static-workspace receptionist-resume-details">
      <section className="receptionist-applicant-panel">
        <h2>Applicant Details</h2>
        <dl className="receptionist-resume-applicant">
          <SavedField label="Applicant Type" value={applicant.applicant_type?.replaceAll("_", " ")} />
          <SavedField label="Service / Registration No." value={applicant.service_number} />
          <SavedField label="Rank" value={applicant.rank} />
          <SavedField label="Full Name" value={applicant.full_name} />
          <SavedField label="Mobile" value={applicant.mobile} />
          <SavedField label="Aadhaar" value={maskAadhaar(applicant.aadhaar_last4)} />
          <SavedField label="Address" value={applicant.address} />
          <SavedField label="Email" value={applicant.email} />
          <SavedField label="Applicant ID Document" value={applicant.has_document ? "Saved" : undefined} />
          {data.progress_data?.vip_permission && (
            <SavedField label="Permission Taken From" value={data.progress_data.vip_permission.authority_role.replaceAll("_", " ")} />
          )}
        </dl>
      </section>
      <section className="receptionist-occupants-panel">
        <h2>Guest / Occupant Details</h2>
        <div className="receptionist-resume-table">
          <table>
            <thead><tr><th>Relationship</th><th>Name</th><th>Age</th><th>Gender</th><th>Aadhaar</th><th>Mobile</th><th>Document</th><th>Room / Bed</th><th>Occupancy Category</th></tr></thead>
            <tbody>{booking.guests.map((guest) => {
              const saved = accepted.get(guest.id);
              const selection = selections[guest.id];
              const room = rooms.find((item) => item.id === selection?.roomId);
              const category = guestTypesById[guest.id] ?? guestType;
              return <tr key={guest.id}>
                <td>{guest.relationship || "—"}</td><td>{guest.guest_name}</td><td>{guest.age ?? "—"}</td><td>{guest.gender || "—"}</td>
                <td>{maskAadhaar(guest.aadhaar_last4) ?? "—"}</td><td>{guest.mobile_number || "—"}</td><td>{guest.has_document ? "Saved" : "—"}</td>
                <td>{selecting ? <>
                  <select aria-label={`Room for ${guest.guest_name}`} required disabled={busy || step === "RESELECT_BED"} value={selection?.roomId ?? ""} onChange={(event) => void selectRoom(guest.id, event.target.value)}>
                    <option value="">Select room</option>
                    {saved && <option value={saved.room_id}>{saved.room_number} (saved)</option>}
                    {rooms.filter((item) => item.id !== saved?.room_id && roomMatchesGuest(item, guest) &&
                      (isBedRoom(item) ? item.available_beds > 0 : item.room_status === "AVAILABLE")).map((item) => <option key={item.id} value={item.id}>{item.room_number}</option>)}
                  </select>
                  {((room && isBedRoom(room)) || (selection?.roomId === saved?.room_id && saved?.bed_id)) && <select aria-label={`Bed for ${guest.guest_name}`} required disabled={busy} value={selection?.bedId ?? ""}
                    onChange={(event) => setSelections({ ...selections, [guest.id]: { roomId: selection.roomId, bedId: event.target.value } })}>
                    <option value="">Select bed</option>
                    {selection?.roomId === saved?.room_id && saved?.bed_id && <option value={saved.bed_id}>Bed {saved.bed_number} (saved)</option>}
                    {(bedsByRoom[selection?.roomId] ?? []).filter((bed) => bed.bed_status === "AVAILABLE" && bed.id !== saved?.bed_id).map((bed) =>
                      <option key={bed.id} value={bed.id} disabled={Object.entries(selections).some(([id, selected]) => id !== guest.id && selected.bedId === bed.id)}>Bed {bed.bed_number}</option>)}
                  </select>}
                </> : saved ? accommodationLabel(saved) : "—"}</td>
                <td>{pricingStep && saved?.bed_id ? <select aria-label={`Occupancy category for ${guest.guest_name}`} value={category} disabled={busy}
                  onChange={(event) => setGuestTypesById({ ...guestTypesById, [guest.id]: event.target.value as GuestType })}>
                  {Object.entries(guestTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select> : (saved?.guest_type || pricing) ? guestTypes[category] : "—"}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      </section>
    </section>
    <section className="receptionist-payment-panel receptionist-resume-payment" aria-label={stepLabels[step]}>
      <h2>{stepLabels[step]}</h2>
      {step === "RESELECT_BED" && <p>The selected bed is still occupied by a checked-in guest. Choose another available bed in this room; the saved payment will be retained.</p>}
      {pricing && <dl className="receptionist-resume-totals">
        <SavedField label={booking.approval_status === "APPROVED" ? "Approved Amount" : "Total Rent"} value={money(Number(pricing.totalAmount))} />
        <SavedField label="Amount Paid" value={money(totalPaid)} />
        <SavedField label="Balance" value={money(remaining)} />
        {receipt && <SavedField label="Invoice Number" value={receipt.invoiceNumber} />}
      </dl>}
      {pricingStep && <label>Booking Occupancy Category<select value={guestType} disabled={busy} onChange={(event) => setGuestType(event.target.value as GuestType)}>
        {Object.entries(guestTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>}
      {step === "AWAITING_APPROVAL" && <p>This historical authority request uses the retired approval workflow.</p>}
      {confirmed && (data.invoice_copies?.length ?? 0) > 1 && <label>Invoice payment
        <select value={selectedCopyId} disabled={busy || savingConfirmedPdf} onChange={(event) => setSelectedCopyId(event.target.value)}>
          <option value="">Latest payment · {money(Number(payment?.amount ?? 0))}</option>
          {data.invoice_copies?.filter((copy) => copy.payment_id !== payment?.id).map((copy, index) =>
            <option key={copy.id} value={copy.id}>Earlier payment {index + 1} · {money(Number(copy.amount))} · {copy.payment_date}</option>)}
        </select>
      </label>}
      {step === "PAYMENT" && <div className="receptionist-resume-fields">
        <label>Payment Method<select value={method} disabled={busy} onChange={(event) => {
          setMethod(event.target.value as InvoiceData["paymentMethod"]);
          setTransaction("");
          setChequeDate("");
        }}>
          <option value="CASH">Cash</option><option value="UPI">UPI</option><option value="ONLINE">Online</option><option value="CHEQUE">Cheque</option>
        </select></label>
        {method !== "CASH" && <label>{method === "CHEQUE" ? "Cheque No. *" : "Transaction / Reference No. *"}<input value={transaction} onChange={(event) => setTransaction(event.target.value)} required disabled={busy} /></label>}
        {method === "CHEQUE" && <label>Cheque Date *<input type="date" value={chequeDate} required onChange={(event) => setChequeDate(event.target.value)} disabled={busy} /></label>}
        <label>Payment Date<input type="date" required value={date} max={businessDate()} onChange={(event) => setDate(event.target.value)} disabled={busy} /></label>
        <label>Amount Received<input type="number" step="0.01" min="0.01" max={remaining} required value={amount ?? remaining} onChange={(event) => setAmount(event.target.value)} disabled={busy} /></label>
        <label>Payment Remarks<input value={remarks} onChange={(event) => setRemarks(event.target.value)} disabled={busy} /></label>
        {invoiceFields}
      </div>}
      {step === "INVOICE" && <div className="receptionist-resume-fields">
        {invoiceFields}
        <p>Receipt Amount <strong>{money(Number(payment?.amount ?? 0))}</strong></p>
      </div>}
    </section>
    <footer className="receptionist-static-actions">
      {backButton}
      {reloadRequired && <button type="button" className="secondary-action" disabled={busy} onClick={reload}>Refresh Booking</button>}
      {receipt && !confirmed && <button type="button" className="secondary-action" disabled={busy} onClick={() => previewDialog.current?.showModal()}>Preview Invoice</button>}
      {receipt && pdf?.path && <button type="button" className="secondary-action" disabled={busy} onClick={printInvoice}>Print Invoice</button>}
      {receipt && pdf?.error && <button type="button" className="secondary-action" disabled={busy} onClick={() => void saveInvoicePdf()}>Retry PDF Save</button>}
      {confirmed ? <button type="button" className="primary-action" disabled={busy || savingConfirmedPdf} onClick={() => onConfirmed(booking.booking_reference)}>New Booking</button>
        : step !== "AWAITING_APPROVAL" && <button type="submit" className="primary-action" disabled={busy || reloadRequired || (selecting && !allAssigned) ||
          (step === "PAYMENT" && !paymentReady) || (step === "ROOM_LOCKED" && !receipt)}>{busy ? "Saving…" : actionLabel}</button>}
    </footer>
    <dialog ref={invoiceSavedDialog} className="receptionist-booking-validation receptionist-invoice-saved" aria-labelledby="invoice-saved-title">
      <h2 id="invoice-saved-title">Invoice saved</h2>
      <p>{pdf?.path}</p>
      <button type="button" className="secondary-action" onClick={() => {
        invoiceSavedDialog.current?.close();
        onBack();
      }}>Recent Bookings</button>
      <button type="button" className="secondary-action" onClick={printInvoice}>Print Invoice</button>
      <button type="button" className="primary-action" onClick={() => invoiceSavedDialog.current?.close()}>OK</button>
    </dialog>
    {confirmed ? invoiceView && createPortal(invoiceView, document.body) : invoiceView &&
      <dialog ref={previewDialog} className="receptionist-invoice-preview" aria-label="Invoice preview">
        <header><h2>Invoice preview</h2><button type="button" className="secondary-action" onClick={() => previewDialog.current?.close()}>Close</button></header>
        {invoiceView}
      </dialog>}
  </form>;
}

const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Unable to continue the booking.";
const stayQuery = ({ booking }: ResumeData) => new URLSearchParams({
  check_in_date: booking.check_in_date, expected_check_out_date: booking.check_out_date,
});
const accommodationLabel = (item: Accommodation) => item.bed_number == null ? item.room_number : `${item.room_number} · Bed ${item.bed_number}`;
const pricingCategory = (category?: string) => {
  const value = category?.trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (value === "DM") return "DORMITORY";
  return value && ["DORMITORY", "HALL", "VIP", "AC"].includes(value) ? value : "NON_AC";
};
