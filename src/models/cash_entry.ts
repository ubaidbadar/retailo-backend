import mongoose, { Schema, type Model } from 'mongoose';
import PAYMENT_METHODS, { type PaymentMethod } from '../constants/payment_methods';
import tenantPlugin from './plugins/tenant_plugin';
import jsonOptions from '../utils/json_options';

/** Money that moved without a bill: a shop expense, cash put into the drawer, or cash the owner took out. */
export interface ICashEntry {
  _id?: string;
  restaurantId?: string;
  type: 'expense' | 'in' | 'out';
  amount: number;
  method: PaymentMethod;
  note: string;
  by?: { name: string };
  dayKey: string;
  /** Made on the device; sending it again saves it once. */
  clientId?: string;
  removedAt?: string;
  createdAt?: string;
}

const CashEntrySchema = new Schema<ICashEntry>(
  {
    type: { type: String, enum: ['expense', 'in', 'out'], required: true },
    amount: { type: Number, required: true, min: 1 },
    method: { type: String, enum: PAYMENT_METHODS, default: 'cash' },
    note: { type: String, required: true, trim: true },
    by: { name: { type: String } },
    dayKey: { type: String, required: true },
    clientId: { type: String },
    removedAt: { type: String },
  },
  jsonOptions
);

CashEntrySchema.plugin(tenantPlugin);
CashEntrySchema.index({ restaurantId: 1, dayKey: 1 });
CashEntrySchema.index({ restaurantId: 1, clientId: 1 }, { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } });

const CashEntry: Model<ICashEntry> = mongoose.models.CashEntry || mongoose.model<ICashEntry>('CashEntry', CashEntrySchema);

export default CashEntry;
