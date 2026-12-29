import mongoose, { Schema, type Model } from 'mongoose';
import PAYMENT_METHODS, { type PaymentMethod } from '../constants/payment_methods';
import tenantPlugin from './plugins/tenant_plugin';
import jsonOptions from '../utils/json_options';

/** One line of a supplier's khata: + adds to what the store owes, − is a payment or a reversal. */
export interface ISupplierEntry {
  _id?: string;
  restaurantId?: string;
  supplierId: string;
  type: 'opening' | 'purchase' | 'payment' | 'adjustment' | 'reversal';
  amount: number;
  /** How it was paid; only on payments (and their reversals). */
  method?: PaymentMethod;
  purchaseId?: string;
  purchaseNumber?: number;
  note?: string;
  by?: { name: string };
  balanceAfter: number;
  dayKey: string;
  createdAt?: string;
}

const SupplierEntrySchema = new Schema<ISupplierEntry>(
  {
    supplierId: { type: String, required: true },
    type: { type: String, enum: ['opening', 'purchase', 'payment', 'adjustment', 'reversal'], required: true },
    amount: { type: Number, required: true },
    method: { type: String, enum: PAYMENT_METHODS },
    purchaseId: { type: String },
    purchaseNumber: { type: Number },
    note: { type: String, trim: true },
    by: { name: { type: String } },
    balanceAfter: { type: Number, required: true },
    dayKey: { type: String, required: true },
  },
  jsonOptions
);

SupplierEntrySchema.plugin(tenantPlugin);
SupplierEntrySchema.index({ restaurantId: 1, supplierId: 1, createdAt: -1 });
SupplierEntrySchema.index({ restaurantId: 1, dayKey: 1 });

const SupplierEntry: Model<ISupplierEntry> = mongoose.models.SupplierEntry || mongoose.model<ISupplierEntry>('SupplierEntry', SupplierEntrySchema);

export default SupplierEntry;
