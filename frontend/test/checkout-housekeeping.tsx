import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import CheckoutHousekeepingStep from "../src/components/CheckoutHousekeepingStep";
import { LanguageProvider } from "../src/i18n/LanguageContext";

const root = createRoot(document.getElementById("root")!);
let requests = 0;
let continued = 0;
window.fetch = async (input, options) => {
  requests += 1;
  const assigned = options?.method === "POST" && String(input).endsWith("/cycle/assign");
  return Response.json({ cycle: {
    id: "cycle", room_number: "AC 22", state: assigned ? "CLEANING" : "PENDING_ASSIGNMENT",
  } });
};

const render = (cycleId: string | null) => flushSync(() => root.render(
  <LanguageProvider>
    <CheckoutHousekeepingStep
      key={cycleId ?? "bed"}
      housekeepingCycleId={cycleId}
      bookingReference="ESM-TEST"
      roomLabel={cycleId ? "Room AC 22" : "DM 1, Bed 2"}
      bookingComplete
      onContinue={() => { continued += 1; }}
    />
  </LanguageProvider>
));

async function findButton(label: string, enabled = false): Promise<HTMLButtonElement> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const button = [...document.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === label && (!enabled || !candidate.disabled)
    );
    if (button) return button;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Missing button: ${label}`);
}

async function run() {
  render("cycle");
  const assign = await findButton("Assign to Housekeeping", true);
  const blocked = await findButton("Continue to Bill");
  if (!blocked.disabled) throw new Error("Pending housekeeping allowed billing");
  assign.click();
  (await findButton("Continue to Bill", true)).click();
  if (continued !== 1 || requests !== 2) throw new Error("Room checkout did not continue after assignment");

  render(null);
  const bill = await findButton("Continue to Bill", true);
  if (document.querySelector("h1")?.textContent !== "Check-out complete") {
    throw new Error("Dormitory checkout exposed housekeeping");
  }
  bill.click();
  if (Number(continued) !== 2 || requests !== 2) throw new Error("Dormitory checkout requested housekeeping");
}

void run().then(
  () => { document.getElementById("result")!.textContent = "PASS"; },
  (error: unknown) => { document.getElementById("result")!.textContent = `FAIL: ${String(error)}`; }
);
