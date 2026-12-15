// Draft invoice numbers become final when the accommodation is first locked.
export const invoiceGeneratedAtSql = `
  CASE WHEN bi.invoice_number NOT LIKE 'DRAFT-%' THEN
    GREATEST(bi.created_at, CASE WHEN bi.invoice_number ~ '^ESM-[0-9]{12,}$' THEN
      (SELECT MIN(a.allotted_at) FROM allotments a WHERE a.booking_id = bi.booking_id)
    END) AT TIME ZONE 'Asia/Kolkata'
  END
`;
