const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  platform: process.platform,
  getRememberedCredentials: () =>
    ipcRenderer.invoke("auth:get-remembered-credentials"),
  saveRememberedCredentials: (username, password) =>
    ipcRenderer.invoke("auth:save-remembered-credentials", username, password),
  clearRememberedCredentials: () =>
    ipcRenderer.invoke("auth:clear-remembered-credentials"),
  getPdfSaveDirectories: () => ipcRenderer.invoke("pdf:get-save-directories"),
  selectPdfSaveDirectory: (category) =>
    ipcRenderer.invoke("pdf:select-save-directory", category),
  savePrintablePdf: (category, fileName) =>
    ipcRenderer.invoke("pdf:save-printable", category, fileName),
  saveReportPdf: (fileName, html) =>
    ipcRenderer.invoke("pdf:save-report-html", fileName, html),
  saveBookingDocuments: (bookingReference, documents) =>
    ipcRenderer.invoke(
      "booking-documents:save-local",
      bookingReference,
      documents
    ),
  scanBookingDocument: () =>
    ipcRenderer.invoke("booking-documents:scan"),
  saveInvoicePdf: (invoiceNumber, bookingReference, copyId) =>
    ipcRenderer.invoke("invoice:save-pdf", invoiceNumber, bookingReference, copyId),
  printSavedInvoicePdf: (filePath) =>
    ipcRenderer.invoke("invoice:print-saved-pdf", filePath),
  openSavedInvoicePdf: (filePath) =>
    ipcRenderer.invoke("invoice:open-saved-pdf", filePath),
  saveBillPdf: (billNumber, includeContent) =>
    ipcRenderer.invoke("bill:save-pdf", billNumber, includeContent),
  saveRefundMemoPdf: (memoNumber) =>
    ipcRenderer.invoke("refund-memo:save-pdf", memoNumber),
});
