import { useEffect, useState } from "react";
import "../App.css";
import { apiFetch } from "../api";
import { readBookingRequest } from "../receptionistBookingRequest";
import { formatActualStay, formatExpectedStay } from "../stayTimes";
import type { User } from "../App";

interface RecentBooking {
  id: string;
  booking_reference: string;
  booking_status: string;
  approval_status: string;
  booking_type: string;
  check_in_date: string;
  expected_check_out_date: string;
  expected_check_in_time?: string;
  expected_check_out_time?: string;
  actual_check_in_at?: string | null;
  created_at: string;
  guest_name: string;
  room_number: string;
  resume_step?: string | null;
  can_delete?: boolean;
  requires_authority_approval?: boolean;
}

interface RecentBookingsProps {
  user: User;
  onBack: () => void;
  onContinue: (bookingId?: string) => void;
  pendingRequestScope?: string;
  onCancel: (bookingId: string) => void;
}

const formatDateTime = (value: string) =>
  value
    ? new Date(value).toLocaleString("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "-";

function RecentBookings({
  user,
  onBack,
  onContinue,
  onCancel,
  pendingRequestScope,
}: RecentBookingsProps) {
  const [bookings, setBookings] = useState<RecentBooking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError("");
      try {
        const response = await apiFetch(
          "http://localhost:5000/api/dashboard/summary",
          { cache: "no-store" }
        );
        const data = await response.json();
        if (!response.ok || !data.success) {
          throw new Error(data.message || "Unable to load recent bookings.");
        }
        if (!cancelled) {
          setBookings(
            Array.isArray(data.recentBookings) ? data.recentBookings : []
          );
        }
      } catch (loadError) {
        if (!cancelled) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Unable to load recent bookings."
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  return (
    <main className="recent-bookings-screen">
      <header className="recent-bookings-header">
        <div>
          <span>Receptionist</span>
          <h1>Recent Bookings</h1>
          <p>Review bookings from the last 24 hours and authority requests awaiting approval or completion.</p>
        </div>
        <div>
          <strong>{user.name}</strong>
          {pendingRequestScope && readBookingRequest(pendingRequestScope) && (
            <button type="button" className="primary-action" onClick={() => onContinue()}>
              Resume Pending Submission
            </button>
          )}
          <button type="button" className="secondary-action" disabled={loading} onClick={() => setRefresh((current) => current + 1)}>
            Refresh
          </button>
          <button type="button" className="secondary-action" onClick={onBack}>
            Back to Dashboard
          </button>
        </div>
      </header>

      {error && (
        <p className="recent-bookings-error" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <p className="recent-bookings-message">Loading recent bookings...</p>
      ) : bookings.length === 0 ? (
        <p className="recent-bookings-message">
          No bookings were created in the last 24 hours.
        </p>
      ) : (
        <section className="recent-bookings-grid">
          {bookings.map((booking) => (
            <article className={`recent-booking-card${booking.booking_status === "CANCELLED" ? " cancelled" : ""}`} key={booking.id}>
              <div className="recent-booking-heading">
                <div>
                  <span>{booking.booking_type} Booking</span>
                  <h2>{booking.booking_reference.startsWith("DRAFT-") ? "Pending confirmation" : booking.booking_reference}</h2>
                </div>
                <strong>
                  {booking.booking_status.replaceAll("_", " ")}
                </strong>
              </div>
              <dl>
                <div>
                  <dt>Guest</dt>
                  <dd>{booking.guest_name || "-"}</dd>
                </div>
                <div>
                  <dt>Room</dt>
                  <dd>{booking.room_number || "-"}</dd>
                </div>
                <div>
                  <dt>{booking.actual_check_in_at ? "Actual Check-in" : "Expected Check-in"}</dt>
                  <dd>{booking.actual_check_in_at ? formatActualStay(booking.actual_check_in_at) : formatExpectedStay(booking.check_in_date, booking.expected_check_in_time)}</dd>
                </div>
                <div>
                  <dt>Expected Check-out</dt>
                  <dd>{formatExpectedStay(booking.expected_check_out_date, booking.expected_check_out_time)}</dd>
                </div>
                <div>
                  <dt>Created</dt>
                  <dd>{formatDateTime(booking.created_at)}</dd>
                </div>
                <div>
                  <dt>Approval</dt>
                  <dd>{booking.approval_status}</dd>
                </div>
              </dl>
              <div className="recent-booking-actions">
                <button
                  type="button"
                  className="primary-action"
                  disabled={booking.booking_status === "CANCELLED" || !booking.resume_step}
                  title={
                    booking.resume_step
                      ? undefined
                      : "No saved workflow step is available to continue."
                  }
                  onClick={() => onContinue(booking.id)}
                >
                  {booking.resume_step === "PAYMENT" ? "Continue to Payment"
                    : booking.resume_step === "INVOICE" ? "Continue to Invoice"
                    : booking.resume_step === "ROOM_LOCKED" ? "Continue to Room Lock"
                    : booking.resume_step === "CONFIRMED" ? "View Invoice"
                    : "Continue"}
                </button>
                <button
                  type="button"
                  className="secondary-action"
                  disabled={["CANCELLED", "CHECKED_IN", "CHECKED_OUT", "REJECTED"].includes(booking.booking_status)}
                  onClick={() => onCancel(booking.id)}
                >
                  Cancel
                </button>
              </div>
              {booking.booking_status === "CANCELLED" && (
                <p className="recent-booking-note">Booking Cancelled.</p>
              )}
              {booking.booking_status !== "CANCELLED" && !booking.resume_step && (
                <p className="recent-booking-note">
                  {booking.requires_authority_approval && booking.approval_status === "PENDING"
                    ? "Waiting for authority approval. Refresh this list after approval."
                    : "This booking has no saved workflow step to continue."}
                </p>
              )}
            </article>
          ))}
        </section>
      )}
    </main>
  );
}

export default RecentBookings;
