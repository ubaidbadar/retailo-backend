import { z } from 'zod';
import PAYMENT_METHODS from '../constants/payment_methods';
import { qtyField, rateField } from './order';

const rupees = z.coerce.number().finite().min(0).max(1_000_000_000).transform(Math.round);

export const supplierSchema = z.object({
  name: z.string().trim().min(1, 'Enter the supplier name').max(80),
  phone: z.string().trim().max(30).default(''),
  notes: z.string().trim().max(300).default(''),
  /** What the store already owed them on the first day. */
  openingBalance: z.coerce.number().finite().default(0).transform(Math.round),
});

export const supplierUpdateSchema = z.object({
  name: z.string().trim().min(1, 'Enter the supplier name').max(80).optional(),
  phone: z.string().trim().max(30).optional(),
  notes: z.string().trim().max(300).optional(),
});

export const supplierEntrySchema = z
  .object({
    type: z.enum(['payment', 'adjustment']),
    amount: z.coerce.number({ error: 'Enter the amount' }).finite().transform(Math.round),
    method: z.enum(PAYMENT_METHODS).default('cash'),
    note: z.string().trim().max(200).optional().nullable(),
  })
  .refine((entry) => entry.amount !== 0, { error: 'Enter an amount other than 0', path: ['amount'] })
  .refine((entry) => entry.type !== 'payment' || entry.amount > 0, { error: 'A payment is more than 0', path: ['amount'] });

export const purchaseSchema = z.object({
  supplierId: z.string().min(1, 'Pick the supplier'),
  billNo: z.string().trim().max(40).default(''),
  items: z
    .array(
      z.object({
        itemId: z.string().min(1),
        sizeId: z.string().min(1),
        qty: qtyField,
        cost: rateField,
        /** A new selling price, when the cost changed it. */
        price: rateField.optional(),
      })
    )
    .min(1, 'Add at least one product')
    .max(300),
  discount: rupees.default(0),
  extra: rupees.default(0),
  paid: rupees.default(0),
  method: z.enum(PAYMENT_METHODS).default('cash'),
  note: z.string().trim().max(200).default(''),
  clientId: z.string().trim().min(8).max(64).optional(),
});

export type PurchaseCreate = z.output<typeof purchaseSchema>;
