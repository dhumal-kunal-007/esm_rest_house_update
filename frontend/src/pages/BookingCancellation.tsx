import { useEffect, useMemo, useState } from "react";
import "../App.css";
import { apiFetch } from "../api";
import type { User } from "../App";

interface CancellableBooking {
  booking_id: string;
  booking_reference: string;
  booking_type: "CURRENT" | "ADVANCE";
  check_in_date: string;
  check_out_date: string;
  number_of_guests: number;
  booking_status: string;
  approval_status: string;
  service_number?: string | null;
  rank?: string | null;
  booking_person_name?: string | null;
  mobile_number?: string | null;
  booking_person_address?: string | null;
  total_amount: number;
  payment_id?: string | null;
  amount_paid: number;
  room_details?: string | null;
  refund_status?: string | null;
  refund_amount?: number | null;
  cancellation_charge?: number | null;
}

interface BookingCancellationProps {
  user: User;
  onBack: () => void;
  initialBookingId?: string;
}

const formatDate = (value: string) => {
  const date = value.slice(0, 10);
  const [year, month, day] = date.split("-");
  return year && month && day ? `${day}-${month}-${year}` : date;
};

const formatMoney = (value: number) =>
  `₹${Number.isFinite(value) ? value.toLocaleString("en-IN", { maximumFractionDigits: 2 }) : "0"}`;

const emptyBankDetails = {
  accountHolder: "",
  bankName: "",
  branch: "",
  ifsc: "",
  accountNumber: "",
};

function BookingCancellation({
  user,
  onBack,
  initialBookingId,
}: BookingCancellationProps) {
  const [bookings, setBookings] = useState<CancellableBooking[]>([]);
  const [selectedId, setSelectedId] = useState(initialBookingId ?? "");
  const [reason, setReason] = useState("");
  const [application, setApplication] = useState<File | null>(null);
  const [passbook, setPassbook] = useState<File | null>(null);
  const [bankDetails, setBankDetails] = useState(emptyBankDetails);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [calculationNow] = useState(() => Date.now());

  const loadBookings = async () => {
    setLoading(true);
    setError("");
    try {
      const response = await apiFetch(
        "http://localhost:5000/api/booking-cancellations/eligible",
        { cache: "no-store" }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Unable to load bookings.");
      setBookings(Array.isArray(data.bookings) ? data.bookings : []);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load bookings.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadBookings();
  }, []);

  const selectedBooking =
    bookings.find((booking) => booking.booking_id === selectedId) ?? null;
  const initialBookingUnavailable =
    Boolean(initialBookingId) &&
    selectedId === initialBookingId &&
    !loading &&
    !error &&
    !bookings.some((booking) => booking.booking_id === initialBookingId);

  const calculation = useMemo(() => {
    if (!selectedBooking) {
      return { charge: 0, refund: 0, hoursUntilCheckIn: 0 };
    }
    const checkIn = new Date(
      `${selectedBooking.check_in_date.slice(0, 10)}T13:00:00+05:30`
    );
    const hoursUntilCheckIn =
      (checkIn.getTime() - calculationNow) / 3_600_000;
    const stayDays = Math.max(
      1,
      Math.ceil(
        (new Date(`${selectedBooking.check_out_date.slice(0, 10)}T12:00:00`).getTime() -
          new Date(`${selectedBooking.check_in_date.slice(0, 10)}T12:00:00`).getTime()) /
          86_400_000
      )
    );
    const oneDayCharge = selectedBooking.total_amount / stayDays;
    const charge =
      hoursUntilCheckIn >= 24
        ? selectedBooking.amount_paid * 0.25
        : Math.min(selectedBooking.amount_paid, oneDayCharge);
    return {
      charge,
      refund: Math.max(0, selectedBooking.amount_paid - charge),
      hoursUntilCheckIn,
    };
  }, [calculationNow, selectedBooking]);

  const validBankDetails =
    bankDetails.accountHolder.trim() &&
    bankDetails.bankName.trim() &&
    bankDetails.branch.trim() &&
    /^[A-Z]{4}0[A-Z0-9]{6}$/i.test(bankDetails.ifsc.trim()) &&
    /^[0-9]{9,18}$/.test(bankDetails.accountNumber.trim());

  const cancelBooking = async () => {
    if (!selectedBooking) {
      setError("Select a booking to cancel.");
      return;
    }
    if (!reason.trim()) {
      setError("Enter the cancellation reason.");
      return;
    }
    if (!application || !passbook) {
      setError("Upload the cancellation application and passbook.");
      return;
    }
    if (!validBankDetails) {
      setError("Enter valid refund bank details and IFSC.");
      return;
    }

    setSaving(true);
    setError("");
    setMessage("");
    try {
      const formData = new FormData();
      formData.append("application", application);
      formData.append("passbook", passbook);
      formData.append(
        "payload",
        JSON.stringify({
          booking_id: selectedBooking.booking_id,
          reason: reason.trim(),
          cancelled_by: user.id,
          bank_details: {
            accountHolder: bankDetails.accountHolder.trim(),
            bankName: bankDetails.bankName.trim(),
            branch: bankDetails.branch.trim(),
            ifsc: bankDetails.ifsc.trim().toUpperCase(),
            accountNumber: bankDetails.accountNumber.trim(),
          },
        })
      );
      const response = await apiFetch(
        "http://localhost:5000/api/booking-cancellations",
        { method: "POST", body: formData }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Booking cancellation failed.");
      setMessage(
        `Booking ${data.cancellation.booking_reference} cancelled. Refund is pending.`
      );
      setSelectedId("");
      setReason("");
      setApplication(null);
      setPassbook(null);
      setBankDetails(emptyBankDetails);
      await loadBookings();
    } catch (cancelError) {
      setError(cancelError instanceof Error ? cancelError.message : "Booking cancellation failed.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="booking-cancellation-screen">
      <header className="booking-cancellation-header">
        <div>
          <span>Receptionist · Booking Cancellation</span>
          <h1>Cancel Booking & Refund</h1>
          <p>Only current/advance bookings that have not checked in can be cancelled.</p>
        </div>
        <button type="button" className="secondary-action" onClick={onBack}>Back to Dashboard</button>
      </header>

      {error && <p className="booking-cancellation-error" role="alert">{error}</p>}
      {message && <p className="booking-cancellation-success" role="status">{message}</p>}
      {initialBookingUnavailable && (
        <p className="booking-cancellation-unavailable" role="status">
          This recent booking is not eligible for cancellation. It may already
          be checked in, cancelled, or have a check-in date in the past.
        </p>
      )}

      <section className="booking-cancellation-layout">
        <div className="booking-cancellation-bookings">
          <h2>Eligible Bookings</h2>
          {loading ? (
            <p>Loading bookings...</p>
          ) : bookings.length === 0 ? (
            <p>No cancellable bookings are available.</p>
          ) : (
            <div className="booking-cancellation-list">
              {bookings.map((booking) => (
                <button
                  type="button"
                  key={booking.booking_id}
                  className={selectedId === booking.booking_id ? "selected" : ""}
                  onClick={() => {
                    setSelectedId(booking.booking_id);
                    setError("");
                    setMessage("");
                  }}
                >
                  <strong>{booking.booking_reference}</strong>
                  <span>{booking.booking_person_name || "Booking person"}</span>
                  <span>{booking.booking_type} · {formatDate(booking.check_in_date)}</span>
                  <small>{booking.room_details || "Room not assigned"}</small>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="booking-cancellation-form">
          <h2>Cancellation Details</h2>
          {!selectedBooking ? (
            <p>Select a booking from the list.</p>
          ) : (
            <>
              <div className="booking-cancellation-summary">
                <div><span>Booking</span><strong>{selectedBooking.booking_reference}</strong></div>
                <div><span>Check-in</span><strong>{formatDate(selectedBooking.check_in_date)} · 13:00</strong></div>
                <div><span>Check-out</span><strong>{formatDate(selectedBooking.check_out_date)}</strong></div>
                <div><span>Guests</span><strong>{selectedBooking.number_of_guests}</strong></div>
                <div><span>Amount Paid</span><strong>{formatMoney(selectedBooking.amount_paid)}</strong></div>
                <div><span>Cancellation Charge</span><strong>{formatMoney(calculation.charge)}</strong></div>
                <div><span>Refund Amount</span><strong>{formatMoney(calculation.refund)}</strong></div>
                <div><span>Refund Status</span><strong>Pending</strong></div>
              </div>

              <label>
                Cancellation Reason *
                <textarea
                  rows={3}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="Enter cancellation reason"
                />
              </label>

              <div className="booking-cancellation-documents">
                <label>
                  Cancellation Application *
                  <input
                    type="file"
                    accept="application/pdf,image/jpeg,image/png"
                    onChange={(event) => setApplication(event.target.files?.[0] ?? null)}
                  />
                </label>
                <label>
                  Passbook / Bank Proof *
                  <input
                    type="file"
                    accept="application/pdf,image/jpeg,image/png"
                    onChange={(event) => setPassbook(event.target.files?.[0] ?? null)}
                  />
                </label>
              </div>

              <div className="booking-cancellation-bank">
                <h3>Refund Bank Details</h3>
                <label>Account Holder<input value={bankDetails.accountHolder} onChange={(event) => setBankDetails((current) => ({ ...current, accountHolder: event.target.value }))} /></label>
                <label>Bank Name<input value={bankDetails.bankName} onChange={(event) => setBankDetails((current) => ({ ...current, bankName: event.target.value }))} /></label>
                <label>Branch<input value={bankDetails.branch} onChange={(event) => setBankDetails((current) => ({ ...current, branch: event.target.value }))} /></label>
                <label>IFSC<input maxLength={11} value={bankDetails.ifsc} onChange={(event) => setBankDetails((current) => ({ ...current, ifsc: event.target.value.toUpperCase() }))} /></label>
                <label>Account Number<input inputMode="numeric" minLength={9} maxLength={18} value={bankDetails.accountNumber} onChange={(event) => setBankDetails((current) => ({ ...current, accountNumber: event.target.value.replace(/\D/g, "") }))} /></label>
              </div>

              <p className="booking-cancellation-rule">
                {calculation.hoursUntilCheckIn >= 24
                  ? "24 hours or more before check-in: 25% cancellation charge."
                  : "Less than 24 hours before check-in: one day room/bed charge."}
              </p>

              <div className="booking-cancellation-actions">
                <button type="button" className="secondary-action" onClick={() => window.print()}>Print Details</button>
                <button type="button" className="primary-action" disabled={saving} onClick={() => void cancelBooking()}>
                  {saving ? "Cancelling..." : "Cancel Booking"}
                </button>
              </div>
            </>
          )}
        </div>
      </section>
    </main>
  );
}

export default BookingCancellation;
