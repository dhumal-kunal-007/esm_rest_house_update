// Standalone, fake-data-only dashboard smoke test served by Vite; never bundled.
import React from "react";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import ReceptionistDashboard from "../src/pages/ReceptionistDashboard";
import type { User } from "../src/App";

const rooms = [{ id: "room-1", room_number: "AC 1", category_name: "AC", room_status: "AVAILABLE", total_beds: 2, available_beds: 2 }];
window.fetch = async (input) => {
  const url = String(input);
  let body: unknown = {};
  if (url.includes("/rooms/capacities")) body = { capacities: [{ room_id: "room-1", room_capacity: 2, esm_room_rate: 100 }] };
  else if (url.includes("/api/rooms?")) body = { rooms };
  else if (url.includes("/address/pincode/411001")) {
    await new Promise((resolve) => setTimeout(resolve, 450));
    body = { records: [{ id: "1", post_office_name: "Pune H.O", taluka: "Pune", district: "Pune", state: "MAHARASHTRA" }] };
  } else if (url.includes("/address/pincode/110001")) {
    await new Promise((resolve) => setTimeout(resolve, 30));
    body = { records: [{ id: "2", post_office_name: "New Delhi H.O", taluka: null, district: "New Delhi", state: "DELHI" }] };
  } else if (url.includes("/address/pincode/")) body = { records: [] };
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
};
createRoot(document.getElementById("root")!).render(<ReceptionistDashboard user={{ id: "test", name: "Test", role: "RECEPTIONIST" } as User} onLogout={() => {}} onDirectContinue={() => true} />);

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const input = (name: string) => document.querySelector<HTMLInputElement>(`[aria-label="${name}"]`)!;
const change = (element: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
};

async function run() {
  const checks: Record<string, boolean> = {};
  await pause(250);
  const pin = input("Applicant PIN Code"), locality = input("Applicant locality or post office");
  checks.initiallyLocked = pin.disabled && locality.disabled;
  document.querySelector<HTMLButtonElement>(".receptionist-room-picker button")!.click();
  await pause(50);
  document.querySelector<HTMLButtonElement>(".receptionist-room-options [role=option]")!.click();
  await pause(60);
  checks.roomUnlocksPin = !pin.disabled && locality.disabled;
  change(pin, "411001");
  await pause(80);
  change(pin, "110001");
  await pause(700);
  checks.raceAndDropdown = !locality.disabled && Boolean(document.querySelector('option[value*="New Delhi H.O"]')) && !document.querySelector('option[value*="Pune H.O"]');
  const option = document.querySelector<HTMLOptionElement>('option[value*="New Delhi H.O"]')!;
  change(locality, option.value);
  await pause(40);
  checks.autofill = input("Applicant district").value === "New Delhi" && input("Applicant state or union territory").value === "DELHI" && input("Applicant taluka or sub-district").value === "";
  change(pin, "999999");
  await pause(80);
  checks.resetAndManual = !locality.disabled && locality.value === "" && input("Applicant district").value === "";
  change(locality, "Manual locality");
  change(input("Applicant district"), "Manual district");
  change(input("Applicant state or union territory"), "Manual state");
  await pause(50);
  checks.manualEntry = locality.value === "Manual locality" && input("Applicant district").value === "Manual district";
  change(pin, "012345");
  await pause(40);
  checks.invalidLocked = locality.disabled;
  const panel = document.querySelector<HTMLElement>(".receptionist-applicant-panel")!;
  const bounds = panel.getBoundingClientRect();
  checks.applicantVisible = Array.from(panel.querySelectorAll("input,select,button")).every((item) => { const r = item.getBoundingClientRect(); return r.bottom <= bounds.bottom + 1 && r.right <= bounds.right + 1; });
  checks.noDashboardOverflow = document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight;
  const clipped = Array.from(panel.querySelectorAll("input,select,button")).map((item) => ({ name: item.getAttribute("aria-label") || item.closest("label")?.textContent?.trim().slice(0, 30), bottom: Math.round(item.getBoundingClientRect().bottom), right: Math.round(item.getBoundingClientRect().right) })).filter((item) => item.bottom > bounds.bottom + 1 || item.right > bounds.right + 1);
  const payment = document.querySelector<HTMLElement>(".receptionist-payment-panel")!.getBoundingClientRect();
  document.title = `DASHBOARD_TEST:${JSON.stringify({ checks, panel: [Math.round(bounds.top), Math.round(bounds.bottom)], payment: [Math.round(payment.top), Math.round(payment.bottom)], panelRight: Math.round(bounds.right), viewport: [innerWidth, innerHeight], clipped })}`;
}
run().catch((error) => { document.title = `DASHBOARD_ERROR:${error}`; });
