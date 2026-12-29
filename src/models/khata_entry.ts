import mongoose, { Schema, type Document, type Model } from 'mongoose';
import PAYMENT_METHODS, { type PaymentMethod } from '../constants/payment_methods';
import tenantPlugin from './plugins/tenant_plugin';

export interface IKhataEntry {
  _id?: string;
  restaurantId?: string;
  customerId: string;
  type: 'order' | 'adjustment' | 'payment' | 'reversal' | 'opening' | 'merge' | 'return';
  amount: number;
  /** How a payment was taken; its day is when the money came in. */
  method?: PaymentMethod;
  dayKey?: string;
  orderToken?: number;
  orderId?: string;
  reversedAt?: string;
  note?: string;
  by?: { name: string };
  balanceAfter: number;
  createdAt?: string;
  updatedAt?: string;
}

const KhataEntrySchema = new Schema<IKhataEntry>(
  {
    customerId: { type: String, required: true, index: true },
    type: {
      type: String,
      enum: ['order', 'adjustment', 'payment', 'reversal', 'opening', 'merge', 'return'],
      required: true,
      index: true,
    },
    amount: { type: Number, required: true },
    method: { type: String, enum: PAYMENT_METHODS },
    dayKey: { type: String },
    orderToken: { type: Number },
    orderId: { type: String },
    reversedAt: { type: String },
    note: { type: String, trim: true },
    by: {
      name: { type: String },
    },
    balanceAfter: { type: Number, required: true },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: Record<string, unknown>) => {
        if (ret._id) ret._id = String(ret._id);
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      transform: (_doc, ret: Record<string, unknown>) => {
        if (ret._id) ret._id = String(ret._id);
        delete ret.__v;
        return ret;
      },
    },
  }
);

KhataEntrySchema.plugin(tenantPlugin);
KhataEntrySchema.index({ restaurantId: 1, customerId: 1, createdAt: -1 });
KhataEntrySchema.index({ restaurantId: 1, dayKey: 1 }, { partialFilterExpression: { dayKey: { $type: 'string' } } });

const KhataEntry: Model<IKhataEntry> =
  mongoose.models.KhataEntry || mongoose.model<IKhataEntry>('KhataEntry', KhataEntrySchema);

export default KhataEntry;
