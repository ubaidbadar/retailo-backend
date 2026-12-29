import { z } from 'zod';
import { UNIT_VALUES } from '@shared/units';
import ORDER_TYPES from '../constants/order_types';
import PAYMENT_METHODS from '../constants/payment_methods';
import PAYMENT_STATUSES from '../constants/payment_statuses';

const clientId = z.string().trim().min(8).max(64);
const threeDecimals = (qty: number) => Math.abs(qty * 1000 - Math.round(qty * 1000)) < 1e-6;
export const qtyField = z.coerce.number().finite().positive('Quantity must be more than 0').max(1_000_000).refine(threeDecimals, 'Use at most 3 decimals');
const twoDecimals = (rate: number) => Math.abs(rate * 100 - Math.round(rate * 100)) < 1e-6;
export const rateField = z.coerce.number().finite().min(0).max(100_000_000).refine(twoDecimals, 'Use at most 2 decimals');
const rupees = z.coerce.number().finite().min(0).max(1_000_000_000).transform(Math.round);

/** A product nobody had entered yet, typed in while billing. It is saved with the bill, in one go. */
export const newItemSchema = z.object({
  name: z.string().trim().min(1, 'Enter the product name').max(80),
  sizeName: z.string().trim().max(40).default(''),
  unit: z.enum(UNIT_VALUES).default('pc'),
  barcode: z.string().trim().max(60).optional(),
});

const line = z
  .object({
    itemId: z.string().optional(),
    sizeId: z.string().optional().nullable(),
    newItem: newItemSchema.optional(),
    note: z.string().trim().max(120).optional().nullable(),
    qty: qtyField,
    /** The price the person saw. The server checks it against the product's price at that moment. */
    price: rateField.optional(),
  })
  .refine((item) => Boolean(item.itemId) !== Boolean(item.newItem), 'Pick a product')
  .refine((item) => !item.newItem || (item.price ?? 0) > 0, 'Enter the price of the new product');

export const orderCreateSchema = z
  .object({
    branchId: z.string().optional(),
    customerId: z.string().optional().nullable(),
    newName: z.string().trim().max(80).optional().nullable(),
    newPhone: z.string().optional().nullable(),
    items: z.array(line).min(1, 'Add at least one product').max(300),
    type: z.enum(ORDER_TYPES).default('takeaway'),
    area: z.string().optional().nullable(),
    address: z.string().optional().nullable(),
    rider: z.string().optional().nullable(),
    deliveryFee: rupees.default(0),
    discount: rupees.default(0),
    paymentMethod: z.enum(PAYMENT_METHODS).default('cash'),
    paymentStatus: z.enum(PAYMENT_STATUSES).default('paid'),
    /** On khata: what was paid now, by `paymentMethod`. The rest is owed. */
    paidNow: rupees.default(0),
    clientId: clientId.optional(),
    placedAt: z.iso.datetime().optional(),
  })
  .superRefine((order, ctx) => {
    if (order.type === 'delivery' && !order.address) ctx.addIssue({ code: 'custom', path: ['address'], message: 'Enter the delivery address' });
    if (order.paymentStatus === 'khata' && !order.customerId && !(order.newName && order.newPhone)) {
      ctx.addIssue({ code: 'custom', path: ['paymentStatus'], message: 'Khata needs a customer with a mobile number' });
    }
  });

export const orderReturnSchema = z.object({
  items: z.array(z.object({ line: z.number().int().min(0), qty: qtyField })).min(1, 'Pick what came back').max(300),
  method: z.enum([...PAYMENT_METHODS, 'khata']),
  /** Off for goods too damaged to sell again. */
  restock: z.boolean().default(true),
  note: z.string().trim().max(200).optional().nullable(),
  clientId: clientId.optional(),
});

export type OrderCreate = z.output<typeof orderCreateSchema>;
export type OrderReturn = z.output<typeof orderReturnSchema>;

export default orderCreateSchema;
