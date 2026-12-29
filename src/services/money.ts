import type { PipelineStage } from 'mongoose';
import CashEntry from '../models/cash_entry';
import KhataEntry from '../models/khata_entry';
import Order from '../models/order';
import StockMove from '../models/stock_move';
import SupplierEntry from '../models/supplier_entry';
import PAYMENT_METHODS, { type PaymentMethod } from '../constants/payment_methods';

type ByMethod = Partial<Record<PaymentMethod | 'khata', number>>;
type Days = { $gte?: string; $lte: string };

const byMethod = (rows: { _id: string | null; amount: number }[]): ByMethod => Object.fromEntries(rows.map((row) => [row._id ?? 'cash', row.amount]));
const sum = (parts: ByMethod) => PAYMENT_METHODS.reduce((total, method) => total + (parts[method] ?? 0), 0);

/** A bill's payments as rows; a bill paid one way has none saved, only its method. */
const billParts: PipelineStage[] = [
  {
    $project: {
      parts: {
        $ifNull: ['$payments', [{ method: { $cond: [{ $eq: ['$paymentStatus', 'khata'] }, 'khata', '$paymentMethod'] }, amount: '$total' }]],
      },
    },
  },
  { $unwind: '$parts' },
  { $group: { _id: '$parts.method', amount: { $sum: '$parts.amount' } } },
];

/**
 * All money that moved on these days, by how it moved: bills, khata payments, returns, suppliers and cash entries. Each
 * part counts on its own day: a return on the day the goods came back, not the day of the bill.
 */
export async function moneyMoved(days: Days) {
  const [bills, khata, returns, suppliers, entries] = await Promise.all([
    Order.aggregate([{ $match: { dayKey: days, status: 'completed' } }, ...billParts]),
    // A payment is saved as minus; its reversal, with the same method, as plus.
    KhataEntry.aggregate([{ $match: { dayKey: days, method: { $exists: true } } }, { $group: { _id: '$method', amount: { $sum: { $multiply: ['$amount', -1] } } } }]),
    Order.aggregate([{ $match: { 'returns.dayKey': days } }, { $unwind: '$returns' }, { $match: { 'returns.dayKey': days } }, { $group: { _id: '$returns.method', amount: { $sum: '$returns.amount' } } }]),
    SupplierEntry.aggregate([{ $match: { dayKey: days, type: 'payment' } }, { $group: { _id: '$method', amount: { $sum: { $multiply: ['$amount', -1] } } } }]),
    CashEntry.aggregate<{ _id: { type: 'expense' | 'in' | 'out'; method: PaymentMethod }; amount: number }>([
      { $match: { dayKey: days, removedAt: { $exists: false } } },
      { $group: { _id: { type: '$type', method: '$method' }, amount: { $sum: '$amount' } } },
    ]),
  ]);
  const entriesOf = (type: string) => byMethod(entries.filter((row) => row._id.type === type).map((row) => ({ _id: row._id.method, amount: row.amount })));
  const parts = {
    bills: byMethod(bills), khata: byMethod(khata), putIn: entriesOf('in'),
    returns: byMethod(returns), suppliers: byMethod(suppliers), expenses: entriesOf('expense'), takenOut: entriesOf('out'),
  };
  const net = Object.fromEntries(
    PAYMENT_METHODS.map((method) => [
      method,
      (parts.bills[method] ?? 0) + (parts.khata[method] ?? 0) + (parts.putIn[method] ?? 0)
        - (parts.returns[method] ?? 0) - (parts.suppliers[method] ?? 0) - (parts.expenses[method] ?? 0) - (parts.takenOut[method] ?? 0),
    ])
  ) as Record<PaymentMethod, number>;
  return { ...parts, net };
}

/**
 * What was earned on these days: sales without tax, less what came back, less what those goods had cost. `uncosted` is
 * how much was sold of goods whose cost nobody has entered: their profit is not in doubt, it is unknown.
 */
export async function profitOf(days: Days) {
  const [sales, returned, costs, expenses, uncosted] = await Promise.all([
    Order.aggregate([{ $match: { dayKey: days, status: 'completed' } }, { $group: { _id: null, net: { $sum: { $subtract: ['$total', '$tax'] } } } }]),
    Order.aggregate([{ $match: { 'returns.dayKey': days } }, { $unwind: '$returns' }, { $match: { 'returns.dayKey': days } }, { $group: { _id: null, net: { $sum: { $subtract: ['$returns.amount', '$returns.tax'] } } } }]),
    // Sales are minus quantities, returns and cancelled bills plus.
    StockMove.aggregate([{ $match: { dayKey: days, type: { $in: ['sale', 'return', 'cancel'] } } }, { $group: { _id: null, cost: { $sum: { $multiply: ['$qty', '$cost', -1] } } } }]),
    CashEntry.aggregate([{ $match: { dayKey: days, type: 'expense', removedAt: { $exists: false } } }, { $group: { _id: null, amount: { $sum: '$amount' } } }]),
    StockMove.aggregate([{ $match: { dayKey: days, type: 'sale', cost: 0 } }, { $group: { _id: { item: '$itemId', size: '$sizeId' } } }, { $count: 'n' }]),
  ]);
  const goodsCost = Math.round(costs[0]?.cost ?? 0);
  const gross = (sales[0]?.net ?? 0) - (returned[0]?.net ?? 0) - goodsCost;
  const spent = expenses[0]?.amount ?? 0;
  return { goodsCost, gross, expenses: spent, net: gross - spent, uncosted: uncosted[0]?.n ?? 0 };
}

export { sum as sumMethods };
