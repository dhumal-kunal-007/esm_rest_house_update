export type CheckoutType = "SCHEDULED" | "PRE_CHECKOUT" | "DELAYED_CHECKOUT";

interface CheckoutFlags {
  is_early_checkout?: boolean;
  is_late_checkout?: boolean;
  is_final_checkout_group?: boolean;
  has_prior_early_checkout?: boolean;
}

export function checkoutTypeFor(guest: CheckoutFlags): CheckoutType {
  if (guest.is_early_checkout) return "PRE_CHECKOUT";
  return guest.is_late_checkout ? "DELAYED_CHECKOUT" : "SCHEDULED";
}

export function needsCheckoutRefundDecision(guest: CheckoutFlags): boolean {
  return guest.is_final_checkout_group !== false &&
    Boolean(guest.is_early_checkout || guest.has_prior_early_checkout);
}

export const checkoutTypeLabels: Record<CheckoutType, string> = {
  SCHEDULED: "Scheduled Check-out",
  PRE_CHECKOUT: "Pre Check-out",
  DELAYED_CHECKOUT: "Delayed Check-out",
};
