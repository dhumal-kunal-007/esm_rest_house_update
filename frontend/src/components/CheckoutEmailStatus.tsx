import { useEffect, useState } from "react";
import { apiFetch } from "../api";

const labels = { PENDING: "Pending", SENT: "Sent", FAILED: "Failed", SKIPPED: "Skipped" };
export type EmailStatus = keyof typeof labels;

export default function CheckoutEmailStatus({ bookingId, initialStatus }: {
  bookingId: string;
  initialStatus?: EmailStatus | null;
}) {
  const [status, setStatus] = useState(initialStatus);

  useEffect(() => {
    if (status !== "PENDING") return;
    const controller = new AbortController();
    let attempts = 0;
    // Only refresh while the confirmation is visible. The server owns all delivery retries.
    const refresh = async () => {
      try {
        const response = await apiFetch(
          `http://localhost:5000/api/checkout-email/status/${encodeURIComponent(bookingId)}`,
          { cache: "no-store", signal: controller.signal }
        );
        if (!response.ok) return;
        const { status: next } = await response.json();
        if (controller.signal.aborted) return;
        if (next === "SENT" || next === "FAILED" || next === "SKIPPED") {
          setStatus(next);
          return;
        }
      } catch {
        // An offline status lookup cannot change the successful checkout.
      }
      if (!controller.signal.aborted && ++attempts < 5) timer = window.setTimeout(refresh, 3000);
    };
    let timer = window.setTimeout(refresh, 1500);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [bookingId, status]);

  return status && labels[status] ? (
    <span style={{ marginLeft: 8, whiteSpace: "nowrap", color: status === "FAILED" ? "#973d38" : "#355d3b" }}>
      Email · {labels[status]}
    </span>
  ) : null;
}
