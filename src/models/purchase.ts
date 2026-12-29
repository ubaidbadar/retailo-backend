import mongoose, { Schema, type Model } from 'mongoose';
import PAYMENT_METHODS, { type PaymentMethod } from '../constants/payment_methods';
import tenantPlugin from './plugins/tenant_plugin';
import jsonOptions from '../utils/json_options';

export interface IPurchaseItem {
  itemId: string;
  sizeId: string;
  name: string;
  sizeName?: string;
  unit?: string;
  qty: number;
  /** What one unit cost on this bill. */
  cost: number;
}

/** Goods bought from a supplier: they go on the shelf at once, and what is not paid is owed. */
export interface IPurchase {
  _id?: string;
  restaurantId?: string;
  number: number;
  supplierId: string;
  supplierName: string;
  /** The number on the supplier's own bill. */
  billNo?: string;
  items: IPurchaseItem[];
  subtotal: number;
  discount: number;
  /** Carriage, loading: adds to the total, not to the cost of each product. */
  extra: number;
  total: number;
  paid: number;
  method?: PaymentMethod;
  note?: string;
  byName?: string;
  dayKey: string;
  /** Made on the device; sending it again answers with the same purchase. */
  clientId?: string;
  cancelledAt?: string;
  cancelledBy?: string;
  createdAt?: string;
}

const PurchaseSchema = new Schema<IPurchase>(
  {
    number: { type: Number, required: true },
    supplierId: { type: String, required: true },
    supplierName: { type: String, required: true },
    billNo: { type: String, trim: true },
    items: {
      type: [
        {
          _id: false,
          itemId: { type: String, required: true },
          sizeId: { type: String, required: true },
          name: { type: String, required: true },
          sizeName: { type: String },
          unit: { type: String },
          qty: { type: Number, required: true },
          cost: { type: Number, required: true, min: 0 },
        },
      ],
      default: [],
    },
    subtotal: { type: Number, required: true },
    discount: { type: Number, default: 0 },
    extra: { type: Number, default: 0 },
    total: { type: Number, required: true },
    paid: { type: Number, default: 0 },
    method: { type: String, enum: PAYMENT_METHODS },
    note: { type: String, trim: true },
    byName: { type: String },
    dayKey: { type: String, required: true },
    clientId: { type: String },
    cancelledAt: { type: String },
    cancelledBy: { type: String },
  },
  jsonOptions
);

PurchaseSchema.plugin(tenantPlugin);
PurchaseSchema.index({ restaurantId: 1, number: -1 }, { unique: true });
PurchaseSchema.index({ restaurantId: 1, supplierId: 1, number: -1 });
PurchaseSchema.index({ restaurantId: 1, clientId: 1 }, { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } });

const Purchase: Model<IPurchase> = mongoose.models.Purchase || mongoose.model<IPurchase>('Purchase', PurchaseSchema);

export default Purchase;
