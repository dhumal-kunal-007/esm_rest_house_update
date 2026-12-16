import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../api";

type Assignment = { roomId?: string; bedId?: string };
type Result = { key: string; error?: string };

function newHoldId() {
  // crypto.randomUUID is unavailable on HTTP LAN clients.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (byte, i) =>
    ([4, 6, 8, 10].includes(i) ? "-" : "") + byte.toString(16).padStart(2, "0")).join("");
}

export function useDormitoryHolds(
  active: boolean, arrival: string, departure: string, guests: Assignment[],
  onConflict: (ids: string[], message: string) => void,
) {
  const [holdId] = useState(newHoldId);
  const [result, setResult] = useState<Result>();
  const queue = useRef(Promise.resolve());
  const previous = useRef("");
  const selections = active ? guests.flatMap(({roomId, bedId}) =>
    roomId && bedId ? [{roomId, bedId}] : []) : [];
  const key = selections.length ? JSON.stringify({
    holdId, selections, check_in_date: arrival, expected_check_out_date: departure,
  }) : "";

  useEffect(() => {
    if (!key && !previous.current) return;
    previous.current = key;
    let stopped = false;
    let interacted = false;
    let expiresAt = 0;
    const sync = () => {
      interacted = false;
      // Never let a delayed release overwrite a newer selection on this computer.
      queue.current = queue.current.then(async () => {
        if (stopped) return;
        const started = Date.now();
        try {
          const response = await apiFetch("http://localhost:5000/api/rooms/dormitory/bed-holds", {
            method: "PUT", headers: { "Content-Type": "application/json" },
            body: key || JSON.stringify({holdId, selections: []}), signal: AbortSignal.timeout(10000),
          });
          const data = await response.json();
          if (stopped) return;
          if (!response.ok || data.held !== selections.length) {
            const error = data.message || "Bed hold not confirmed. Retrying…";
            if (response.status === 409 && data.unavailable?.length) onConflict(data.unavailable, error);
            setResult({key, error});
          } else {
            expiresAt = started + 120000;
            setResult({key});
          }
        } catch {
          if (!stopped) setResult({key, error: "Cannot confirm bed hold. Check the LAN connection. Retrying…"});
        }
      });
    };
    sync();
    // Inactive forms stop renewing. Reacquire the beds when the receptionist returns.
    const activity = () => {
      if (expiresAt && Date.now() >= expiresAt) {
        expiresAt = 0;
        sync();
      } else interacted = true;
    };
    const timer = key ? window.setInterval(() => {
      if (interacted || !expiresAt) sync();
      else if (Date.now() >= expiresAt) setResult({key, error: "Bed hold expired. Interact with the form to recheck."});
    }, 30000) : undefined;
    if (key) {
      window.addEventListener("pointerdown", activity);
      window.addEventListener("keydown", activity);
    }
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", activity);
      window.removeEventListener("keydown", activity);
    };
  }, [key, holdId, selections.length, onConflict]);

  useEffect(() => () => {
    if (!previous.current) return;
    void queue.current.then(() => apiFetch("http://localhost:5000/api/rooms/dormitory/bed-holds", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({holdId, selections: []}), keepalive: true,
    })).catch(() => { /* the server expires disconnected sessions */ });
  }, [holdId]);

  return {
    holdId, count: selections.length,
    ready: Boolean(key && result?.key === key && !result.error),
    message: key && result?.key !== key ? "Confirming bed availability…" : result?.key === key ? result.error : undefined,
  };
}
