import mongoose, { Schema, type Document, type Model } from 'mongoose';
import PAYMENT_METHODS, { type PaymentMethod } from '../constants/payment_methods';
import PAYMENT_STATUSES, { type PaymentStatus } from '../constants/payment_statuses';
import ORDER_TYPES, { type OrderType } from '../constants/order_types';
import tenantPlugin from './plugins/tenant_plugin';
import randomToken from '../utils/random_token';
import ORDER_STATUSES, { type OrderStatus } from '../constants/order_status';
import CANCEL_REASONS, { type CancelReason } from '../constants/cancel_reasons';
import type { IAuditEntry } from './audit_entry';

export interface IOrderItem {
  itemId: string;
  name: string;
  sizeId?: string;
  sizeName?: string;
  /** How it is sold: pc, ft, kg… */
  unit?: string;
  note?: string;
  /** The product's price when the bill was made. */
  menuPrice?: number;
  /** Whether staff set another price for this bill. */
  priceOverridden?: boolean;
  /** Price charged for one unit. */
  price: number;
  /** Up to three decimals for measured units (2.5 ft). */
  qty: number;
  /** How many of them came back later. */
  returnedQty?: number;
}

/** Goods brought back on a bill. The bill itself stays as it was; its returns are counted on the day they happen. */
export interface IOrderReturn {
  _id?: string;
  at: Date;
  dayKey: string;
  items: { line: number; name: string; sizeName?: string; qty: number; amount: number }[];
  /** What went back to the customer, in cash or off their khata, tax included. */
  amount: number;
  tax: number;
  method: PaymentMethod | 'khata';
  /** Whether the goods went back on the shelf. */
  restocked: boolean;
  note?: string;
  byName?: string;
  /** Made on the device: the same return sent twice is saved once. */
  clientId?: string;
}

export interface IOrderCustomer {
  _id?: string;
  name: string;
  phone?: string;
}

/** Who cancelled the order, when and why. Older cancellations have no reason. */
export interface IOrderCancellation {
  reason?: CancelReason;
  note?: string;
  byName?: string;
  at: Date;
}

export interface IOrder {
  _id?: string;
  restaurantId?: string;
  /** The bill number: one running count, never started again. */
  dailyToken: number;
  /** Public, unguessable reference for the customer invoice (not an authentication credential). */
  verificationCode?: string;
  branchId: string;
  customerId?: string;
  customer?: IOrderCustomer;
  type: OrderType;
  status: OrderStatus;
  items: IOrderItem[];
  subtotal: number;
  discount: number;
  taxRate: number;
  tax: number;
  deliveryFee: number;
  total: number;
  payments?: { method: PaymentMethod | 'khata'; amount: number }[];
  paymentMethod?: 'cash' | 'card' | 'jazzcash' | 'easypaisa' | 'bank';
  paymentStatus: PaymentStatus;
  /** Money given with this bill beyond its total: taken off the customer's khata as a payment of its own. */
  khataPaid?: number;
  area?: string;
  address?: string;
  rider?: string;
  /** Name of the person who placed the order, printed on the receipt. */
  takenBy?: string;
  dayKey: string; // YYYY-MM-DD in PKT for querying/indexing
  /** Made on the device that took the order; sending it again (offline sync, a retry) returns the same order. */
  clientId?: string;
  /** When the order was taken, if that was before it reached the server (taken offline). */
  placedAt?: string;
  /** Set when the order is cancelled. */
  cancellation?: IOrderCancellation;
  returns?: IOrderReturn[];
  /** All its returns together. */
  returnedTotal?: number;
  createdAt?: string;
  updatedAt?: string;
  /** Activity / audit timeline entries for the order (populated on listOrders). */
  entries?: IAuditEntry[];
}

const OrderItemSchema = new Schema(
  {
    itemId: { type: String, required: true },
    name: { type: String, required: true },
    sizeId: { type: String },
    sizeName: { type: String },
    unit: { type: String },
    note: { type: String },
    menuPrice: { type: Number, min: 0 },
    priceOverridden: { type: Boolean, default: false },
    price: { type: Number, required: true, min: 0 },
    qty: { type: Number, required: true, min: 0.001 },
    returnedQty: { type: Number },
  },
  { _id: false }
);

const OrderReturnSchema = new Schema({
  at: { type: Date, required: true },
  dayKey: { type: String, required: true },
  items: [{ _id: false, line: { type: Number }, name: { type: String }, sizeName: { type: String }, qty: { type: Number }, amount: { type: Number } }],
  amount: { type: Number, required: true },
  tax: { type: Number, default: 0 },
  method: { type: String, enum: [...PAYMENT_METHODS, 'khata'], required: true },
  restocked: { type: Boolean, default: true },
  note: { type: String },
  byName: { type: String },
  clientId: { type: String },
});

const OrderCustomerSchema = new Schema(
  {
    _id: { type: String },
    name: { type: String, required: true },
    phone: { type: String },
  },
  { _id: false }
);

const OrderCancellationSchema = new Schema(
  {
    reason: { type: String, enum: CANCEL_REASONS },
    note: { type: String },
    byName: { type: String },
    at: { type: Date, required: true },
  },
  { _id: false }
);

const OrderSchema = new Schema<IOrder>(
  {
    dailyToken: { type: Number, required: true },
    verificationCode: { type: String, immutable: true },
    branchId: { type: String, required: true, index: true },
    customerId: { type: String, index: true },
    customer: { type: OrderCustomerSchema },
    type: { type: String, enum: ORDER_TYPES, required: true },
    status: {
      type: String,
      enum: ORDER_STATUSES,
      default: 'completed',
      index: true,
    },
    items: { type: [OrderItemSchema], default: [] },
    subtotal: { type: Number, required: true, default: 0 },
    discount: { type: Number, required: true, default: 0 },
    taxRate: { type: Number, required: true, default: 0 },
    tax: { type: Number, required: true, default: 0 },
    deliveryFee: { type: Number, required: true, default: 0 },
    total: { type: Number, required: true, default: 0 },
    payments: { type: [new Schema({ method: { type: String, required: true }, amount: { type: Number, required: true, min: 1 } }, { _id: false })], default: undefined },
    paymentMethod: { type: String, enum: ['cash', 'card', 'jazzcash', 'easypaisa', 'bank'] },
    paymentStatus: { type: String, enum: PAYMENT_STATUSES, required: true, index: true },
    khataPaid: { type: Number },
    area: { type: String },
    address: { type: String },
    rider: { type: String },
    takenBy: { type: String },
    dayKey: { type: String, required: true, index: true },
    clientId: { type: String },
    placedAt: { type: String },
    cancellation: { type: OrderCancellationSchema },
    returns: { type: [OrderReturnSchema], default: undefined },
    returnedTotal: { type: Number },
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

OrderSchema.plugin(tenantPlugin);
OrderSchema.pre('validate', function () {
  if (this.isNew && !this.verificationCode) this.verificationCode = randomToken(16);
});
OrderSchema.index({ verificationCode: 1 }, { unique: true, partialFilterExpression: { verificationCode: { $type: 'string' } } });
// Live updates on a standalone MongoDB read what changed lately (services/order_events).
OrderSchema.index({ updatedAt: 1 });
OrderSchema.index({ restaurantId: 1, branchId: 1, dayKey: 1, dailyToken: 1 });
OrderSchema.index({ customerId: 1, restaurantId: 1, createdAt: -1 });
OrderSchema.index({ restaurantId: 1, createdAt: -1 });
// The day's returns, for the cash book and the day's numbers.
OrderSchema.index({ restaurantId: 1, 'returns.dayKey': 1 }, { partialFilterExpression: { 'returns.dayKey': { $type: 'string' } } });
// One order per device-made id: an order synced twice is saved once.
OrderSchema.index({ restaurantId: 1, clientId: 1 }, { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } });

const Order: Model<IOrder> = mongoose.models.Order || mongoose.model<IOrder>('Order', OrderSchema);

export default Order;
