import mongoose, { Schema, type Model } from 'mongoose';
import tenantPlugin from './plugins/tenant_plugin';
import jsonOptions from '../utils/json_options';

export interface ISupplier {
  _id?: string;
  restaurantId?: string;
  name: string;
  phone?: string;
  notes?: string;
  /** What the store owes them; below zero they owe the store (an advance). */
  balance: number;
  createdAt?: string;
  updatedAt?: string;
}

const SupplierSchema = new Schema<ISupplier>(
  {
    name: { type: String, required: true, trim: true },
    phone: { type: String, trim: true },
    notes: { type: String, trim: true },
    balance: { type: Number, default: 0 },
  },
  jsonOptions
);

SupplierSchema.plugin(tenantPlugin);
SupplierSchema.index({ restaurantId: 1, name: 1 });

const Supplier: Model<ISupplier> = mongoose.models.Supplier || mongoose.model<ISupplier>('Supplier', SupplierSchema);

export default Supplier;
