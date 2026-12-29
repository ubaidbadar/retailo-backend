/** `takeaway`: sold over the counter. `delivery`: sent to the customer. */
const ORDER_TYPES = ['takeaway', 'delivery'] as const;

export type OrderType = (typeof ORDER_TYPES)[number];

export default ORDER_TYPES;
