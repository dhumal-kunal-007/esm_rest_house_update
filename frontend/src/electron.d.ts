interface Window {
  electronAPI?: {
    getRememberedCredentials: () => Promise<{
      username: string;
      password: string;
    } | null>;
    saveRememberedCredentials: (
      username: string,
      password: string
    ) => Promise<void>;
    clearRememberedCredentials: () => Promise<void>;
    getPdfSaveDirectories: () => Promise<{
      directories: Record<
        | "bills"
        | "invoices"
        | "refund-memos"
        | "reports"
        | "payment-transactions"
        | "feedback"
        | "booking-documents"
        | "booking-applications",
        string | null
      >;
    }>;
    selectPdfSaveDirectory: (
      category: "bills" | "invoices" | "refund-memos" | "reports" | "feedback" | "booking-documents" | "booking-applications"
    ) => Promise<{
      canceled: boolean;
      directory: string | null;
    }>;
    savePrintablePdf: (
      category:
        | "bills"
        | "invoices"
        | "refund-memos"
        | "reports"
        | "payment-transactions"
        | "feedback"
        | "booking-documents"
        | "booking-applications",
      fileName: string
    ) => Promise<{ filePath: string }>;
    saveReportPdf: (
      fileName: string,
      html: string
    ) => Promise<{ filePath: string }>;
    saveBookingDocuments: (
      bookingReference: string,
      documents: Array<{
        personType: "BOOKING_PERSON" | "OCCUPANT";
        personName: string;
        documentIndex: number;
        mimeType: string;
        content: Uint8Array;
      }>
    ) => Promise<{ directory: string; files: string[] }>;
    scanBookingDocument: () => Promise<{
      fileName: string;
      mimeType: "image/jpeg";
      content: Uint8Array;
    } | null>;
    saveInvoicePdf: (
      invoiceNumber: string,
      bookingReference?: string,
      copyId?: string
    ) => Promise<{ filePath: string }>;
    printSavedInvoicePdf: (filePath: string) => Promise<void>;
    openSavedInvoicePdf: (filePath: string) => Promise<void>;
    saveBillPdf: (
      billNumber: string,
      includeContent?: boolean
    ) => Promise<{ filePath: string; content?: Uint8Array }>;
    saveRefundMemoPdf: (
      memoNumber: string
    ) => Promise<{ filePath: string }>;
  };
}
