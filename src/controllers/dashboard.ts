import type { Context } from 'hono';
import Customer from '../models/customer';
import MenuItem from '../models/menu_item';
import Order from '../models/order';
import Supplier from '../models/supplier';
import { moneyMoved, profitOf, sumMethods } from '../services/money';
import dayRange from '../utils/day_range';
import { hasPermission } from '../middlewares/permission_guard';

/** The home page's numbers for a span of days: sales and how they were paid, stock, khata and, for people who may see costs, profit. */
export async function getDashboard(c: Context) {
  const range = dayRange(c);
  if (!range) return c.json({ message: 'Use dates like 2026-01-31, with from on or before to' }, 400);
  const days = { $gte: range.from, $lte: range.to };
  const [seesCost, seesSuppliers] = await Promise.all([hasPermission(c, 'menu:cost'), hasPermission(c, 'purchases:view')]);
  // Midnight in Pakistan time (UTC+5, no daylight saving), from the first day to the end of the last.
  const rangeStart = new Date(`${range.from}T00:00:00.000+05:00`);
  const rangeEnd = new Date(new Date(`${range.to}T00:00:00.000+05:00`).getTime() + 86_400_000);
  const thirtyDaysAgo = new Date(Date.now() - 30 * 86_400_000).toISOString();

  const [[bills], moved, [customers], [stock], top, suppliers, profit] = await Promise.all([
    Order.aggregate([
      { $match: { dayKey: days } },
      { $group: {
        _id: null,
        billed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, '$total', 0] } },
        orderCount: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
        cancelledCount: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } },
      } },
    ]),
    moneyMoved(days),
    Customer.aggregate([
      { $facet: {
        khata: [{ $match: { khataBalance: { $gt: 0 } } }, { $group: { _id: null, total: { $sum: '$khataBalance' }, count: { $sum: 1 } } }],
        newInRange: [{ $match: { createdAt: { $gte: rangeStart, $lt: rangeEnd } } }, { $count: 'n' }],
        slippingTotal: [{ $match: { lastOrderAt: { $lte: thirtyDaysAgo } } }, { $count: 'n' }],
        slipping: [{ $match: { lastOrderAt: { $lte: thirtyDaysAgo } } }, { $sort: { totalSpent: -1, orderCount: -1 } }, { $limit: 10 }, { $project: { addresses: 0, notes: 0 } }],
      } },
    ]),
    MenuItem.aggregate([
      { $match: { hidden: false } },
      { $project: {
        value: { $sum: { $map: { input: '$sizes', in: { $multiply: [{ $max: ['$$this.stock', 0] }, '$$this.cost'] } } } },
        // The same as the Products page: every size ran out, or one that is watched is at or under its mark.
        low: { $or: [
          { $allElementsTrue: [{ $map: { input: '$sizes', in: { $lte: ['$$this.stock', 0] } } }] },
          { $anyElementTrue: [{ $map: { input: '$sizes', in: { $and: [{ $gt: ['$$this.minStock', 0] }, { $lte: ['$$this.stock', '$$this.minStock'] }] } } }] },
        ] },
        uncosted: { $anyElementTrue: [{ $map: { input: '$sizes', in: { $lte: ['$$this.cost', 0] } } }] },
      } },
      { $group: { _id: null, value: { $sum: '$value' }, low: { $sum: { $cond: ['$low', 1, 0] } }, uncosted: { $sum: { $cond: ['$uncosted', 1, 0] } } } },
    ]),
    Order.aggregate([
      { $match: { dayKey: days, status: 'completed' } },
      { $unwind: '$items' },
      { $set: { kept: { $subtract: ['$items.qty', { $ifNull: ['$items.returnedQty', 0] }] } } },
      { $match: { kept: { $gt: 0 } } },
      { $group: { _id: { item: '$items.itemId', size: '$items.sizeId' }, name: { $last: '$items.name' }, sizeName: { $last: '$items.sizeName' }, unit: { $last: '$items.unit' }, qty: { $sum: '$kept' }, sales: { $sum: { $multiply: ['$kept', '$items.price'] } } } },
      { $sort: { sales: -1 } },
      { $limit: 5 },
      { $project: { _id: 0, itemId: '$_id.item', name: 1, sizeName: 1, unit: 1, qty: { $round: ['$qty', 3] }, sales: { $round: ['$sales', 0] } } },
    ]),
    seesSuppliers ? Supplier.aggregate([{ $match: { balance: { $gt: 0 } } }, { $group: { _id: null, total: { $sum: '$balance' }, count: { $sum: 1 } } }]) : [],
    seesCost ? profitOf(days) : undefined,
  ]);

  const returned = sumMethods(moved.returns) + (moved.returns.khata ?? 0);
  return c.json({
    stats: {
      sales: (bills?.billed ?? 0) - returned,
      returned,
      orderCount: bills?.orderCount ?? 0,
      cancelledCount: bills?.cancelledCount ?? 0,
      cash: moved.bills.cash ?? 0,
      digital: sumMethods(moved.bills) - (moved.bills.cash ?? 0),
      onKhata: moved.bills.khata ?? 0,
      khataReceived: sumMethods(moved.khata),
      newCustomers: customers?.newInRange[0]?.n ?? 0,
      khataTotal: customers?.khata[0]?.total ?? 0,
      khataCustomers: customers?.khata[0]?.count ?? 0,
      lowStock: stock?.low ?? 0,
      ...(seesSuppliers && { supplierTotal: suppliers[0]?.total ?? 0, supplierCount: suppliers[0]?.count ?? 0 }),
      ...(seesCost && { stockValue: Math.round(stock?.value ?? 0), uncosted: stock?.uncosted ?? 0, profit }),
    },
    top,
    slipping: customers?.slipping ?? [],
    slippingTotal: customers?.slippingTotal[0]?.n ?? 0,
  });
}

export default { get: getDashboard };
