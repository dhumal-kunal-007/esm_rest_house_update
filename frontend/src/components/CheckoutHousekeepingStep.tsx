import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "../api";
import { useLanguage } from "../i18n/LanguageContext";
import "./CheckoutHousekeepingStep.css";

interface HousekeepingCycle {
  id: string;
  checkout_id: string;
  state: "PENDING_ASSIGNMENT" | "CLEANING" | "COMPLETED";
  room_number: string;
  category_name?: string;
  booking_reference?: string;
}

interface CheckoutHousekeepingStepProps {
  housekeepingCycleId: string | null;
  bookingReference: string;
  roomLabel: string;
  bookingComplete: boolean;
  busy?: boolean;
  billError?: string;
  onAssignmentComplete: () => void;
}

function CheckoutHousekeepingStep({
  housekeepingCycleId,
  bookingReference,
  roomLabel,
  bookingComplete,
  busy = false,
  billError = "",
  onAssignmentComplete,
}: CheckoutHousekeepingStepProps) {
  const { language } = useLanguage();
  const isMarathi = language === "mr";
  const [cycle, setCycle] = useState<HousekeepingCycle | null>(null);
  const [loading, setLoading] = useState(true);
  const [assigning, setAssigning] = useState(false);
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);

  const loadCycle = useCallback(async (): Promise<HousekeepingCycle | null> => {
    setLoading(true);
    setError("");

    if (!housekeepingCycleId) {
      setCycle(null);
      setLoading(false);
      return null;
    }

    try {
      const response = await apiFetch(
        `http://localhost:5000/api/housekeeping/${encodeURIComponent(housekeepingCycleId)}`
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Unable to load checkout housekeeping.");
      }

      const loadedCycle = data.cycle as HousekeepingCycle;
      setCycle(loadedCycle);
      return loadedCycle;
    } catch (loadError) {
      console.error("Checkout housekeeping loading failed:", loadError);
      setCycle(null);
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Unable to load checkout housekeeping."
      );
      return null;
    } finally {
      setLoading(false);
    }
  }, [housekeepingCycleId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  useEffect(() => {
    // Load the housekeeping cycle created by this checkout.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadCycle();
  }, [loadCycle]);

  const assignCycle = async () => {
    if (!cycle || assigning) return;

    setAssigning(true);
    setError("");
    try {
      const response = await apiFetch(
        `http://localhost:5000/api/housekeeping/${encodeURIComponent(cycle.id)}/assign`,
        { method: "POST" }
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Unable to assign this checkout to housekeeping.");
      }
      setCycle({ ...cycle, state: data.cycle.state });
    } catch (assignError) {
      console.error("Checkout housekeeping assignment failed:", assignError);
      const message = assignError instanceof Error
        ? assignError.message
        : "Unable to assign this checkout to housekeeping.";
      const latestCycle = await loadCycle();
      if (latestCycle && latestCycle.state !== "PENDING_ASSIGNMENT") {
        setError("");
        return;
      }
      setError(message);
    } finally {
      setAssigning(false);
    }
  };

  const text = (english: string, marathi: string) =>
    isMarathi ? marathi : english;

  return (
    <dialog
      ref={dialogRef}
      className="checkout-followup-overlay"
      aria-labelledby="checkout-housekeeping-title"
      onCancel={(event) => event.preventDefault()}
    >
      <section
        className="checkout-followup-card"
      >
        <p className="checkout-followup-eyebrow">
          {text("CHECK-OUT COMPLETE", "चेक-आउट पूर्ण")}
        </p>
        <h1 id="checkout-housekeeping-title">
          {housekeepingCycleId ? text("Assign to Housekeeping", "हाऊसकीपिंगकडे सोपवा") : text("Check-out complete", "चेक-आउट पूर्ण")}
        </h1>
        {housekeepingCycleId ? <p className="checkout-followup-intro">
          {text(
            `Booking ${bookingReference} · ${roomLabel}. Assign the released room for cleaning before continuing.`,
            `बुकिंग ${bookingReference} · ${roomLabel}. पुढे जाण्यापूर्वी रिकामी खोली साफसफाईसाठी सोपवा.`
          )}
        </p> : <p className="checkout-followup-intro">{bookingReference} · {roomLabel}</p>}

        {error && <p className="checkout-followup-error" role="alert">{error}</p>}
        {billError && <p className="checkout-followup-error" role="alert">{billError}</p>}
        {housekeepingCycleId && (loading ? (
          <p role="status">{text("Loading housekeeping…", "हाऊसकीपिंग लोड होत आहे…")}</p>
        ) : cycle ? (
          <ul className="checkout-followup-task-list">
            <li>
              <div>
                <strong>
                  {text("Room", "खोली")} {cycle.room_number}
                </strong>
                <span>{cycle.booking_reference || bookingReference}</span>
              </div>
              <span className="checkout-followup-task-status">
                {cycle.state.replace(/_/g, " ")}
              </span>
            </li>
          </ul>
        ) : (
          <p role="status">
            {text(
              "No pending housekeeping assignment was found for this checkout.",
              "या चेक-आउटसाठी हाऊसकीपिंगचे प्रलंबित काम आढळले नाही."
            )}
          </p>
        ))}

        {!bookingComplete && (
          <p className="checkout-followup-intro">
            {text(
              "The final bill will be available after the remaining guests check out.",
              "उर्वरित पाहुण्यांचे चेक-आउट झाल्यानंतर अंतिम बिल उपलब्ध होईल."
            )}
          </p>
        )}

        <div className="checkout-followup-actions">
          {housekeepingCycleId && error && <button
            type="button"
            className="checkout-followup-secondary"
            onClick={() => void loadCycle()}
            disabled={loading || assigning || busy}
          >
            {text("Retry", "पुन्हा प्रयत्न करा")}
          </button>}
          {cycle?.state === "PENDING_ASSIGNMENT" && (
            <button
              type="button"
              className="checkout-followup-primary"
              onClick={() => void assignCycle()}
              disabled={loading || assigning || busy}
            >
              {assigning
                ? text("Assigning…", "सोपवत आहे…")
                : text("Assign to Housekeeping", "हाऊसकीपिंगकडे सोपवा")}
            </button>
          )}
          {cycle && cycle.state !== "PENDING_ASSIGNMENT" && (
            <button
              type="button"
              className="checkout-followup-primary"
              onClick={onAssignmentComplete}
              disabled={busy || assigning}
            >
              {busy
                ? text("Generating bill…", "बिल तयार होत आहे…")
                : billError
                  ? text("Retry final bill", "अंतिम बिल पुन्हा तयार करा")
                  : bookingComplete
                    ? text("Continue to Bill", "बिलाकडे पुढे जा")
                    : text("Finish Check-out", "चेक-आउट पूर्ण करा")}
            </button>
          )}
        </div>
      </section>
    </dialog>
  );
}

export default CheckoutHousekeepingStep;
