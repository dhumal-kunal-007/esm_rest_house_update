export const withInvoicePrintScope = async <T,>(
  save: () => Promise<T>,
): Promise<T> => {
  document.documentElement.classList.add("invoice-document-printing");
  document.body.classList.add("invoice-document-printing");
  try {
    return await save();
  } finally {
    document.documentElement.classList.remove("invoice-document-printing");
    document.body.classList.remove("invoice-document-printing");
  }
};

export const printInvoiceDocument = () => {
  const clearScope = () => {
    document.documentElement.classList.remove("invoice-document-printing");
    document.body.classList.remove("invoice-document-printing");
  };
  document.documentElement.classList.add("invoice-document-printing");
  document.body.classList.add("invoice-document-printing");
  window.addEventListener("afterprint", clearScope, { once: true });
  window.print();
};
