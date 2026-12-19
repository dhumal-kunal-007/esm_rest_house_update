BEGIN;

ALTER TABLE public.refunds
    ADD COLUMN IF NOT EXISTS refund_workflow TEXT NOT NULL DEFAULT 'LEGACY',
    ADD COLUMN IF NOT EXISTS bank_details_encrypted BYTEA,
    ADD COLUMN IF NOT EXISTS bank_details_iv BYTEA,
    ADD COLUMN IF NOT EXISTS bank_details_auth_tag BYTEA,
    ADD COLUMN IF NOT EXISTS passbook_document_name TEXT,
    ADD COLUMN IF NOT EXISTS passbook_document_type TEXT,
    ADD COLUMN IF NOT EXISTS passbook_document_encrypted BYTEA,
    ADD COLUMN IF NOT EXISTS passbook_document_iv BYTEA,
    ADD COLUMN IF NOT EXISTS passbook_document_auth_tag BYTEA,
    ADD COLUMN IF NOT EXISTS processed_by UUID REFERENCES public.users(id);

ALTER TABLE public.refunds
    DROP CONSTRAINT IF EXISTS refunds_workflow_check;
ALTER TABLE public.refunds
    ADD CONSTRAINT refunds_workflow_check
    CHECK (refund_workflow IN ('LEGACY', 'CANCELLATION', 'PRE_CHECKOUT'));

UPDATE public.refunds refund
SET refund_workflow = 'CANCELLATION'
WHERE refund.refund_workflow = 'LEGACY'
  AND EXISTS (
      SELECT 1
      FROM public.booking_cancellations cancellation
      WHERE cancellation.refund_id = refund.id
  );

CREATE UNIQUE INDEX IF NOT EXISTS refunds_pre_checkout_payment_unique
    ON public.refunds(payment_id)
    WHERE refund_workflow = 'PRE_CHECKOUT'
      AND refund_status <> 'CANCELLED';

COMMIT;
