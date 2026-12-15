// Whole-room bookings can include children sharing an existing bed. Callers join guests as g.
export const childSharingRoom = `COALESCE(
    g.guest_category = 'CHILD' AND g.relationship = 'CHILD' AND g.age BETWEEN 0 AND 11,
    FALSE
)`;
