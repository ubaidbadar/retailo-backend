import mongoose, { Schema, type Model } from 'mongoose';
import tenantPlugin from './plugins/tenant_plugin';
import jsonOptions from '../utils/json_options';

export const STOCK_MOVE_TYPES = ['opening', 'sale', 'return', 'cancel', 'purchase', 'purchase_cancel', 'count'] as const;
export type StockMoveType = (typeof STOCK_MOVE_TYPES)[number];

/**
 * Every change of stock, once each and never edited. Sales keep what the goods cost at that moment here, not on the
 * bill, so a bill can be shown to anyone without showing the cost; profit is worked out from these lines.
 */
export interface IStockMove {
  _id?: string;
  restaurantId?: string;
  itemId: string;
  sizeId: string;
  name: string;
  sizeName?: string;
  type: StockMoveType;
  /** + came in, − went out. */
  qty: number;
  /** Cost of one unit in this move; 0 when it was not known. */
  cost: number;
  stockAfter: number;
  /** The bill and its line, or the purchase. */
  orderId?: string;
  line?: number;
  purchaseId?: string;
  /** What to call it: "Bill #12", "Purchase #3". */
  ref?: string;
  note?: string;
  by?: { name: string };
  dayKey: string;
  createdAt?: string;
}

const StockMoveSchema = new Schema<IStockMove>(
  {
    itemId: { type: String, required: true },
    sizeId: { type: String, required: true },
    name: { type: String, required: true },
    sizeName: { type: String },
    type: { type: String, enum: STOCK_MOVE_TYPES, required: true },
    qty: { type: Number, required: true },
    cost: { type: Number, required: true, default: 0 },
    stockAfter: { type: Number, required: true },
    orderId: { type: String },
    line: { type: Number },
    purchaseId: { type: String },
    ref: { type: String },
    note: { type: String, trim: true },
    by: { name: { type: String } },
    dayKey: { type: String, required: true },
  },
  jsonOptions
);

StockMoveSchema.plugin(tenantPlugin);
StockMoveSchema.index({ restaurantId: 1, itemId: 1, createdAt: -1 });
StockMoveSchema.index({ restaurantId: 1, dayKey: 1, type: 1 });
StockMoveSchema.index({ restaurantId: 1, orderId: 1 }, { partialFilterExpression: { orderId: { $type: 'string' } } });

const StockMove: Model<IStockMove> = mongoose.models.StockMove || mongoose.model<IStockMove>('StockMove', StockMoveSchema);

export default StockMove;
