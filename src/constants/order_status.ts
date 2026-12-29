/** A bill is finished the moment it is made; it can only be cancelled after that (or have goods returned on it). */
const ORDER_STATUSES = ['completed', 'cancelled'] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export default ORDER_STATUSES;
