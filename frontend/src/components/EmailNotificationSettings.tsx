import { useEffect, useRef, useState } from "react";
import { API_BASE_URL, apiFetch } from "../api";
import { useLanguage } from "../i18n/LanguageContext";
import "./EmailNotificationSettings.css";

interface Settings {
  enabled: boolean;
  sender_name: string;
  sender_email: string;
  attach_bill: boolean;
  has_password: boolean;
  connection_status: "NOT_CONFIGURED" | "VERIFIED" | "FAILED";
  verified_at: string | null;
}

interface QueueEntry {
  booking_id: string;
  booking_reference: string;
  status: "PENDING" | "SENT" | "FAILED" | "SKIPPED";
  attempts: number;
  last_error: string | null;
  delivery_uncertain?: boolean;
}

const endpoint = `${API_BASE_URL}/api/checkout-email`;
const api = new URL(endpoint, window.location.href);
const canEditAccount = api.protocol === "https:" ||
  (api.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(api.hostname));

async function request(path: string, body?: object, signal?: AbortSignal) {
  const response = await apiFetch(endpoint + path, {
    method: body ? path === "/settings" ? "PUT" : "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    redirect: "error",
    signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || "Email service unavailable.");
  return data;
}

export default function EmailNotificationSettings() {
  const { language } = useLanguage();
  const tr = (en: string, mr: string) => language === "mr" ? mr : en;
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [queue, setQueue] = useState<QueueEntry[] | null>(null);
  const [busy, setBusy] = useState("load");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [passwordEntered, setPasswordEntered] = useState(false);
  const password = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    request("/settings", undefined, signal).then(({ settings }) => {
      if (signal.aborted) return;
      setSaved(settings);
      setDraft(settings);
    }).catch(() => {
      if (!signal.aborted) setError("Unable to load email settings.");
    }).finally(() => {
      if (!signal.aborted) setBusy("");
    });
    return () => controller.abort();
  }, []);

  const accountChanged = draft?.sender_email.trim().toLowerCase() !== saved?.sender_email;
  const needsPassword = accountChanged || !saved?.has_password;
  const dirty = accountChanged || passwordEntered ||
    draft?.sender_name !== saved?.sender_name || draft?.enabled !== saved?.enabled ||
    draft?.attach_bill !== saved?.attach_bill;
  const statuses = {
    VERIFIED: tr("Verified", "पडताळणी यशस्वी"),
    NOT_CONFIGURED: tr("Not configured", "सेट केलेले नाही"),
    FAILED: tr("Failed", "अयशस्वी"),
    PENDING: tr("Pending", "प्रलंबित"),
    SENT: tr("Sent", "पाठवला"),
    SKIPPED: tr("Skipped", "वगळला"),
  };

  function clearMessages() {
    setError("");
    setMessage("");
  }

  function edit(patch: Partial<Settings>) {
    clearMessages();
    if (draft) setDraft({ ...draft, ...patch });
  }

  async function run(action: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy(action);
    clearMessages();
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error && !(err instanceof SyntaxError)
        ? err.message : tr("Email service unavailable.", "ईमेल सेवा उपलब्ध नाही."));
    } finally {
      setBusy("");
    }
  }

  async function save() {
    if (!draft) return;
    const sender_name = draft.sender_name.trim();
    const sender_email = draft.sender_email.trim().toLowerCase();
    const secret = password.current?.value.replace(/\s/g, "") ?? "";
    if (!sender_name || ((sender_email || draft.enabled || accountChanged || secret) &&
        !/^[a-z0-9.]+@gmail\.com$/.test(sender_email))) {
      throw new Error(tr("Enter the sender name and Gmail address.", "प्रेषकाचे नाव आणि Gmail पत्ता द्या."));
    }
    if ((accountChanged || (draft.enabled && needsPassword) || secret) &&
        !/^[a-zA-Z0-9]{16}$/.test(secret)) {
      throw new Error(tr("Enter the 16-character Gmail App Password.", "१६ अक्षरांचा Gmail अ‍ॅप पासवर्ड द्या."));
    }
    if ((accountChanged || secret) && !canEditAccount) {
      throw new Error(tr("Use HTTPS or localhost to change the Gmail account.", "Gmail बदलण्यासाठी HTTPS किंवा localhost वापरा."));
    }

    // The password stays in the masked input until save and is never repopulated.
    if (password.current) password.current.value = "";
    setPasswordEntered(false);
    const { settings } = await request("/settings", {
      enabled: draft.enabled, attach_bill: draft.attach_bill, sender_name, sender_email,
      ...(secret ? { app_password: secret } : {}),
    });
    setDraft(settings);
    setSaved(settings);
    setMessage(tr("Email settings saved.", "ईमेल सेटिंग्ज जतन केल्या."));
  }

  async function test() {
    try {
      await request("/test", {});
      setMessage(tr("Test email sent to the sender's inbox.", "चाचणी ईमेल प्रेषकाच्या इनबॉक्समध्ये पाठवला."));
    } finally {
      const { settings } = await request("/settings");
      setSaved(settings);
      setDraft(settings);
    }
  }

  async function refreshQueue() {
    const { emails } = await request("/queue");
    setQueue(emails);
  }

  async function retry(item: QueueEntry) {
    if (item.delivery_uncertain && !window.confirm(tr(
      "I checked Gmail Sent and this message was not sent.",
      "मी Gmail मधील Sent तपासले आहे आणि हा ईमेल पाठवला गेला नाही."
    ))) return;
    await request(`/queue/${encodeURIComponent(item.booking_id)}/retry`,
      item.delivery_uncertain ? { confirm_unsent: true } : {});
    await refreshQueue();
    setMessage(tr("Email queued for retry.", "ईमेल पुन्हा पाठवण्यासाठी रांगेत आहे."));
  }

  return (
    <section className="email-settings" aria-labelledby="email-settings-title">
      <div className="email-settings-row">
        <h3 id="email-settings-title">{tr("Email Notification Settings", "ईमेल सूचना सेटिंग्ज")}</h3>
        {saved && <button type="button" disabled={!!busy} onClick={() => {
          if (queue) { setQueue(null); clearMessages(); }
          else void run("queue", refreshQueue);
        }}>{queue ? tr("Settings", "सेटिंग्ज") : tr("Email Queue", "ईमेल रांग")}</button>}
      </div>
      {saved && draft && <>
        <p className="email-settings-status">
          {tr("Connection Status", "जोडणी स्थिती")} · <strong data-status={saved.connection_status}>
            {statuses[saved.connection_status]}
          </strong>
          {saved.sender_email && ` · ${saved.sender_email}`}
        </p>
        <fieldset disabled={!!busy} hidden={!!queue}>
          <div className="email-settings-row">
            <label><input type="checkbox" checked={draft.enabled}
              onChange={event => edit({ enabled: event.target.checked })} />
              {tr("Enable Email Automation", "स्वयंचलित ईमेल सुरू करा")}</label>
            <label><input type="checkbox" checked={draft.attach_bill}
              onChange={event => edit({ attach_bill: event.target.checked })} />
              {tr("Attach Checkout Bill PDF", "चेक-आउट बिल PDF जोडा")}</label>
          </div>
          <label className="dashboard-payment-field">
            {tr("Sender Display Name", "प्रेषकाचे नाव")}
            <input maxLength={80} value={draft.sender_name} autoComplete="off"
              onChange={event => edit({ sender_name: event.target.value })} />
          </label>
          <label className="dashboard-payment-field">
            {tr("Sender Gmail Address", "प्रेषकाचा Gmail पत्ता")}
            <input type="email" autoComplete="off" spellCheck={false} disabled={!canEditAccount}
              value={draft.sender_email} onChange={event => edit({ sender_email: event.target.value })} />
          </label>
          <label className="dashboard-payment-field">
            {tr("Gmail App Password", "Gmail अ‍ॅप पासवर्ड")}
            <input type="password" ref={password} disabled={!canEditAccount}
              autoComplete="new-password" spellCheck={false}
              placeholder={needsPassword ? tr("16 characters", "१६ अक्षरे") :
                tr("Leave blank to keep the saved password", "जुना पासवर्ड ठेवण्यासाठी रिकामे सोडा")}
              onChange={event => { clearMessages(); setPasswordEntered(!!event.target.value); }} />
          </label>
          {!canEditAccount && <small>{tr("Change credentials on localhost or over HTTPS.",
            "Gmail बदलण्यासाठी HTTPS किंवा localhost वापरा.")}</small>}
          <div className="email-settings-row">
            <button type="button" className="dashboard-payment-save" onClick={() => void run("save", save)}>
              {busy === "save" ? tr("Saving…", "जतन होत आहे…") : tr("Save Settings", "सेटिंग्ज जतन करा")}
            </button>
            <button type="button" disabled={!saved.has_password || dirty} onClick={() => void run("test", test)}>
              {busy === "test" ? tr("Sending…", "पाठवत आहे…") : tr("Send Test Email", "चाचणी ईमेल पाठवा")}
            </button>
          </div>
        </fieldset>
        {queue && <>
          <div className="email-settings-row">
            <strong>{tr("Checkout emails", "चेक-आउट ईमेल")}</strong>
            <button type="button" disabled={!!busy} onClick={() => void run("queue", refreshQueue)}>
              {tr("Refresh", "पुन्हा तपासा")}
            </button>
          </div>
          {!saved.enabled && <p>{tr("Enable automation to retry failed emails.", "पुन्हा पाठवण्यासाठी स्वयंचलित ईमेल सुरू करा.")}</p>}
          <div className="email-delivery-list">
            {!queue.length && <p>{tr("No checkout emails yet.", "अजून कोणतेही ईमेल नाहीत.")}</p>}
            {queue.map(item => <div key={item.booking_id} className="email-delivery">
              <div className="email-settings-row">
                <strong>{item.booking_reference || item.booking_id}</strong>
                <strong data-status={item.status}>{statuses[item.status]}</strong>
                {item.status === "FAILED" &&
                  <button type="button" disabled={!!busy || !saved.enabled}
                    onClick={() => void run("retry", () => retry(item))}>
                    {tr("Retry", "पुन्हा पाठवा")}
                  </button>}
              </div>
              {item.last_error && <p>{item.last_error}</p>}
            </div>)}
          </div>
        </>}
      </>}
      {busy === "load" && <p role="status">{tr("Loading…", "लोड होत आहे…")}</p>}
      {message && <p className="dashboard-payment-message success" role="status">{message}</p>}
      {error && <p className="dashboard-payment-message" role="alert">{error}</p>}
    </section>
  );
}
