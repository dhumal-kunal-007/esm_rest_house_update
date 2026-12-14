import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./BookingDocumentScan.css";

interface ScanProps {
  target: string;
  inputId?: string;
  disabled?: boolean;
  onConfirm: (file: File) => void;
  translate?: (english: string, marathi: string) => string;
}

const englishOnly = (english: string) => english;

function ScanDialog({
  title, busy, error, preview, onCancel, onConfirm, translate,
}: {
  title: string; busy: boolean; error: string; preview: { file: File; url: string } | null;
  onCancel: () => void; onConfirm: () => void; translate: NonNullable<ScanProps["translate"]>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return createPortal(
    <dialog ref={ref} className="booking-scan-dialog" aria-label={title} onCancel={(event) => {
      event.preventDefault();
      if (!busy) onCancel();
    }}>
      <h2>{title}</h2>
      {busy && <p role="status">{translate("Choose the connected scanner and scan one page in the Windows scanner window.", "Windows scanner window मध्ये जोडलेला scanner निवडा आणि एक पान scan करा.")}</p>}
      {error && <p role="alert">{error}</p>}
      {preview && <img src={preview.url} alt={translate("Scanned document preview", "स्कॅन केलेल्या कागदपत्राचे पूर्वावलोकन")} />}
      <div className="booking-scan-actions">
        <button type="button" className="secondary-action" disabled={busy} onClick={onCancel}>{translate("Cancel", "रद्द करा")}</button>
        {preview && <button type="button" className="primary-action" onClick={onConfirm}>{translate("Confirm Scan", "स्कॅन निश्चित करा")}</button>}
      </div>
    </dialog>, document.body
  );
}

export default function BookingDocumentScan({ target, inputId, disabled, onConfirm, translate = englishOnly }: ScanProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{ file: File; url: string } | null>(null);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  const close = () => { setPreview(null); setOpen(false); };
  const scan = async () => {
    if (busy) return;
    setError("");
    setOpen(true);
    const scanner = window.electronAPI?.scanBookingDocument;
    if (!scanner) {
      setError(translate("Scanning is available in the Windows desktop app.", "स्कॅनिंग Windows desktop app मध्ये उपलब्ध आहे."));
      return;
    }

    setBusy(true);
    try {
      const result = await scanner();
      if (!active.current) return;
      if (!result) { close(); return; }
      if (result.content.byteLength === 0 || result.content.byteLength > 5 * 1024 * 1024) {
        throw new Error(translate("Scan one page of up to 5 MB.", "५ MB पर्यंतचे एक पान स्कॅन करा."));
      }
      const content = new Uint8Array(result.content);
      const file = new File([content], result.fileName, { type: result.mimeType });
      setPreview({ file, url: URL.createObjectURL(file) });
    } catch (failure) {
      if (active.current) setError(failure instanceof Error ? failure.message : translate("Unable to scan the document.", "कागदपत्र स्कॅन करता आले नाही."));
    } finally {
      if (active.current) setBusy(false);
    }
  };

  return <>
    <button type="button" className="secondary-action booking-scan-button" aria-label={translate(`Scan ${target}`, `${target} स्कॅन करा`)}
      disabled={disabled || open} onClick={() => void scan()}>{translate("Scan", "स्कॅन करा")}</button>
    {open && <ScanDialog title={translate(`Scan document · ${target}`, `कागदपत्र स्कॅन करा · ${target}`)} busy={busy} error={error} preview={preview}
      onCancel={close} onConfirm={() => {
        if (preview && !disabled) {
          const input = inputId ? document.getElementById(inputId) : null;
          if (input instanceof HTMLInputElement) {
            const selection = new DataTransfer();
            selection.items.add(preview.file);
            input.files = selection.files;
          }
          onConfirm(preview.file);
        }
        close();
      }} translate={translate} />}
  </>;
}
