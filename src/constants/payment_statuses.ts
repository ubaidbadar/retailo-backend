/** Paid in full, or some of it (or all) on the customer's khata. A store has no unpaid bills. */
const PAYMENT_STATUSES = ['paid', 'khata'] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export default PAYMENT_STATUSES;
