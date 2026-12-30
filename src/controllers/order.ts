import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { ClientSession, PipelineStage } from 'mongoose';
import { allowsDecimals } from '@shared/units';
import productTitle from '@shared/product_title';
import lineTotal, { roundQty } from '@shared/quantity';
import Order, { type IOrder, type IOrderItem, type IOrderCustomer, type IOrderReturn } from '../models/order';
import MenuItem, { type IMenuItem, type IMenuSize } from '../models/menu_item';
import MenuCategory from '../models/menu_category';
import StockMove from '../models/stock_move';
import AuditEntry from '../models/audit_entry';
import Customer from '../models/customer';
import KhataEntry from '../models/khata_entry';
import type { PaymentMethod } from '../constants/payment_methods';
import moveStock, { averageCost } from '../services/stock';
import nextNumber from '../services/counter';
import onOrderEvent from '../services/order_events';
import { hasPermission } from '../middlewares/permission_guard';
import { toObjectId } from '../utils/auth_users';
import type { Workplace } from '../utils/workplace';
import logAudit, { auditActor, withPerson } from '../utils/audit';
import dayKey from '../utils/day_key';
import dayRange from '../utils/day_range';
import calcTotals from '../utils/calc_totals';
import runInTransaction from '../utils/transaction';
import normalizePhone from '../utils/normalize_phone';
import escapeRegex from '../utils/escape_regex';
import applyKhata from '../utils/khata';
import httpError from '../utils/http_error';
import resolveBranchId from '../utils/resolve_branch';
import orderCancelSchema from '../validations/order_cancel';
import type { OrderCreate, OrderReturn } from '../validations/order';

/** The current branch must constrain direct order lookups and writes, not only the list endpoint. */
function scopedOrderId<T extends string | import('mongoose').Types.ObjectId>(c: Context, id: T): { _id: T; branchId?: string } {
  const branchId = c.get('branchId') as string | undefined;
  return { _id: id, ...(branchId ? { branchId } : {}) };
}

const taxRateFor = (c: Context, method: PaymentMethod) => (c.get('workplace') as Workplace | undefined)?.settings?.taxByPaymentMethod?.[method] ?? 0;

/** What a bill put on the customer's khata. */
const khataPart = (order: Pick<IOrder, 'paymentStatus' | 'payments' | 'total'>) =>
  order.paymentStatus !== 'khata' ? 0 : (order.payments?.find((part) => part.method === 'khata')?.amount ?? order.total);

/** The customer's counters once a bill is made: one more bill, what they spent and what they had; and what they now owe. */
async function recordCustomerOrder(order: IOrder, byName: string | undefined, session: ClientSession) {
  if (!order.customerId) return;
  const lastOrder = { items: order.items, type: order.type, paymentMethod: order.paymentMethod, total: order.total, area: order.area, address: order.address };
  const owed = khataPart(order);
  if (owed) await applyKhata({ customerId: order.customerId, delta: owed, type: 'order', orderToken: order.dailyToken, orderId: String(order._id), byName, session });
  await Customer.updateOne(
    { _id: order.customerId },
    { $inc: { orderCount: 1, totalSpent: order.total }, $set: { lastOrderAt: new Date().toISOString(), lastOrder } },
    { session }
  );
}

export async function listOrders(c: Context) {
  const branchId = c.get('branchId') as string | undefined;
  const range = dayRange(c);
  const status = c.req.query('status');
  const customerId = c.req.query('customerId');

  if (!range) return c.json({ message: 'Use dates like 2026-01-31, with from on or before to' }, 400);

  const filter: Record<string, unknown> = {};
  if (branchId) filter.branchId = branchId;
  if (status) filter.status = String(status);

  if (customerId) {
    filter.customerId = String(customerId);
  } else if (c.req.query('allDates') !== 'true') {
    filter.dayKey = { $gte: range.from, $lte: range.to };
  }

  const since = c.req.query('since');
  if (since) {
    const at = new Date(since);
    if (Number.isNaN(at.getTime())) return c.json({ message: 'Use a time like 2026-01-31T09:30:00.000Z for since' }, 400);
    filter.updatedAt = { $gte: at };
  }
  const orders = await Order.aggregate([
    { $match: filter },
    {
      $lookup: {
        from: 'auditentries',
        as: 'entries',
        let: { orderId: { $toString: '$_id' } },
        pipeline: [
          { $match: { $expr: { $eq: ['$target.id', '$$orderId'] } } },
          { $sort: { at: 1 } },
          { $limit: 200 },
          { $project: { action: 1, actor: 1, changes: 1, at: 1 } },
          ...withPerson,
        ]
      }
    }
  ]);
  return c.json(orders);
}

const HISTORY_PAGE = 50;
const HISTORY_MAX_DAYS = 366;
const DAY_MS = 86_400_000;
type HistoryRow = Pick<IOrder, '_id' | 'dailyToken' | 'dayKey' | 'createdAt' | 'type' | 'status' | 'paymentStatus' | 'total' | 'returnedTotal'> & {
  customer?: { name: string };
  itemCount: number;
};

/**
 * What `?q=` finds: a bill number, the start of a customer's name, part of their phone, or a product on the bill.
 * A phone typed the local way (0300…) is matched as saved (+92300…).
 */
function historySearch(q: string): Record<string, unknown> {
  const text = q.trim();
  const or: Record<string, unknown>[] = [
    { 'customer.name': new RegExp(`^${escapeRegex(text)}`, 'i') },
    { 'items.name': new RegExp(escapeRegex(text), 'i') },
  ];
  if (/^\d{1,9}$/.test(text)) or.push({ dailyToken: Number(text) });
  const digits = text.replace(/\D/g, '').replace(/^0/, '');
  if (digits.length >= 4) or.push({ 'customer.phone': new RegExp(escapeRegex(digits)) });
  return { $or: or };
}

/**
 * Bills of a span of days as a list, a page at a time: slim rows, the latest first. `?from=&to=` (at most a year), `?q=`,
 * `?status=`, `?type=`, `?payment=`, `?returned=1`, `?cursor=` (the last answer's `next`). The first page also has
 * `summary`: the counts and sales of the same days and search, whichever tab is picked.
 */
export async function orderHistory(c: Context) {
  const branchId = c.get('branchId') as string | undefined;
  const range = dayRange(c);
  if (!range) return c.json({ message: 'Use dates like 2026-01-31, with from on or before to' }, 400);
  if (Date.parse(range.to) - Date.parse(range.from) >= HISTORY_MAX_DAYS * DAY_MS) {
    return c.json({ message: `Pick at most ${HISTORY_MAX_DAYS} days` }, 400);
  }
  const { q, status, type, payment, returned, cursor } = c.req.query();

  const base: Record<string, unknown> = { dayKey: { $gte: range.from, $lte: range.to } };
  if (branchId) base.branchId = branchId;
  if (q?.trim()) Object.assign(base, historySearch(q));

  const rowsMatch: Record<string, unknown> = {};
  if (status) rowsMatch.status = status;
  if (type) rowsMatch.type = type;
  if (payment) {
    rowsMatch.paymentStatus = payment;
    if (!status) rowsMatch.status = 'completed';
  }
  if (returned) rowsMatch.returnedTotal = { $gt: 0 };
  if (cursor) {
    // `day_token_id` of the last row sent: the rows after it in the list's order.
    const [day, token, id] = cursor.split('_');
    const _id = id ? toObjectId(id) : null;
    if (!day || !Number.isInteger(Number(token)) || !_id) return c.json({ message: 'That page link is not valid' }, 400);
    rowsMatch.$or = [
      { dayKey: { $lt: day } },
      { dayKey: day, dailyToken: { $lt: Number(token) } },
      { dayKey: day, dailyToken: Number(token), _id: { $lt: _id } },
    ];
  }

  const rows: PipelineStage.FacetPipelineStage[] = [
    { $match: rowsMatch },
    { $sort: { dayKey: -1, dailyToken: -1, _id: -1 } },
    { $limit: HISTORY_PAGE + 1 },
    {
      $project: {
        dailyToken: 1, dayKey: 1, createdAt: 1, type: 1, status: 1, paymentStatus: 1, total: 1, returnedTotal: 1,
        'customer.name': 1,
        itemCount: { $size: '$items' },
      },
    },
  ];
  // Sales leave out cancelled bills; goods returned on these bills are taken off.
  const summary: PipelineStage.FacetPipelineStage[] = [
    {
      $group: {
        _id: { status: '$status', type: '$type', payment: '$paymentStatus' },
        count: { $sum: 1 },
        returned: { $sum: { $cond: [{ $gt: ['$returnedTotal', 0] }, 1, 0] } },
        sales: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 0, { $subtract: ['$total', { $ifNull: ['$returnedTotal', 0] }] }] } },
      },
    },
  ];

  const [result] = await Order.aggregate<{ rows: HistoryRow[]; summary?: { _id: { status: string; type: string; payment: string }; count: number; returned: number; sales: number }[] }>([
    { $match: base },
    { $facet: cursor ? { rows } : { rows, summary } },
  ]);
  const found = result?.rows ?? [];
  const orders = found.slice(0, HISTORY_PAGE).map((row) => ({ ...row, _id: String(row._id) }));
  const last = orders.at(-1);
  const next = found.length > HISTORY_PAGE && last ? `${last.dayKey}_${last.dailyToken}_${last._id}` : null;
  if (!result?.summary) return c.json({ orders, next });

  const byStatus: Record<string, number> = {};
  const byType: Record<string, number> = {};
  // Cancelled bills are only under `cancelled`; paid and khata count the bills that stand.
  const byPayment: Record<string, number> = {};
  let count = 0;
  let sales = 0;
  let returnedCount = 0;
  for (const group of result.summary) {
    byStatus[group._id.status] = (byStatus[group._id.status] ?? 0) + group.count;
    byType[group._id.type] = (byType[group._id.type] ?? 0) + group.count;
    if (group._id.status !== 'cancelled') byPayment[group._id.payment] = (byPayment[group._id.payment] ?? 0) + group.count;
    count += group.count;
    sales += group.sales;
    returnedCount += group.returned;
  }
  return c.json({ summary: { count, sales, returned: returnedCount, byStatus, byType, byPayment }, orders, next });
}

/** How long one stream stays open. The app reconnects, so sign-outs and locked terminals are checked again. */
const STREAM_MS = 5 * 60_000;

/**
 * Bills made or changed from now on, as Server-Sent Events: `order.created` and `order.updated`, each with the bill as
 * GET /orders answers it. After a reconnect the app loads /orders again for what it missed.
 */
export async function streamOrders(c: Context) {
  const restaurantId = c.get('restaurantId') as string;
  const branchId = c.get('branchId') as string | undefined;
  // Bun closes a connection that is quiet for 10 seconds; this one is meant to wait. The pings find dead connections.
  (c.env as { timeout?: (req: Request, seconds: number) => void } | undefined)?.timeout?.(c.req.raw, 0);
  c.header('X-Accel-Buffering', 'no');

  const res = streamSSE(c, async (stream) => {
    const off = onOrderEvent({
      restaurantId,
      branchId,
      send: ({ type, data }) => void stream.writeSSE({ event: type, data: JSON.stringify(data) }),
    });
    void stream.write(': connected\n\n');
    const ping = setInterval(() => void stream.write(': ping\n\n'), 5_000);
    // Open until the app goes away or the time is up.
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, STREAM_MS);
      stream.onAbort(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    clearInterval(ping);
    off();
  });
  // A proxy in front (Caddy's encode, nginx's gzip) must pass each event on as it comes, not hold it to compress.
  res.headers.set('Cache-Control', 'no-cache, no-transform');
  return res;
}

export async function getOrder(c: Context) {
  const id = c.req.param('id') ?? '';
  const objId = toObjectId(id);
  if (!objId) return c.json({ message: 'Bill not found' }, 404);
  const [order] = await Order.aggregate([
    { $match: scopedOrderId(c, objId) },
    {
      $lookup: {
        from: 'auditentries',
        as: 'entries',
        let: { orderId: id },
        pipeline: [
          { $match: { $expr: { $eq: ['$target.id', '$$orderId'] } } },
          { $sort: { at: 1 } },
          { $limit: 200 },
          { $project: { action: 1, actor: 1, changes: 1, at: 1 } },
          ...withPerson,
        ]
      }
    }
  ]);
  if (!order) {
    return c.json({ message: 'Bill not found' }, 404);
  }
  return c.json(order);
}

/**
 * Everything that happened to a bill, oldest first: making it, returns and cancelling, each with who and when.
 */
export async function orderTimeline(c: Context) {
  const order = await Order.findOne(scopedOrderId(c, c.req.param('id') ?? '')).select({ _id: 1 }).catch(() => null);
  if (!order) return c.json({ message: 'Bill not found' }, 404);
  const entries = await AuditEntry.aggregate([
    { $match: { 'target.type': 'order', 'target.id': c.req.param('id') } },
    { $sort: { at: 1 } },
    { $limit: 200 },
    { $project: { action: 1, actor: 1, changes: 1, at: 1 } },
    ...withPerson,
  ]);
  return c.json(entries.map((entry) => ({ ...entry, _id: String(entry._id) })));
}


/**
 * The order's customer: an existing one by id, or a new record when a name and a real mobile number were given (a name
 * alone is a walk-in, with no record).
 */
async function resolveCustomer(body: OrderCreate, session: ClientSession) {
  if (body.customerId) {
    const cust = await (toObjectId(body.customerId) ? Customer.findById(body.customerId).session(session) : null);
    if (!cust) throw httpError(400, 'That customer was not found');
    const customerId = String(cust._id);
    return { customerId, customerSnapshot: { _id: customerId, name: body.newName?.trim() || cust.name, phone: cust.phone } as IOrderCustomer };
  }
  const phone = body.newName ? normalizePhone(body.newPhone || '') : null;
  // A name without a number is a named walk-in: keep its name on this order without creating a fake customer.
  if (!phone) {
    const name = body.newName?.trim();
    return { customerId: undefined, customerSnapshot: name ? { name } as IOrderCustomer : undefined };
  }
  const cust =
    (await Customer.findOne({ phone }).session(session)) ??
    (await Customer.create([{ name: body.newName ?? '', phone, area: body.area || undefined, addresses: body.address ? [body.address] : [], source: 'staff' }], { session }))[0]!;
  const customerId = String(cust._id);
  return { customerId, customerSnapshot: { _id: customerId, name: cust.name, phone: cust.phone } as IOrderCustomer };
}


/** A bill made offline is believed to be up to this old; anything else is dated when it arrives. */
const OFFLINE_DAYS = 7;
/** A bill sent this long after it was made was waiting for the internet: its goods have already left the shop. */
const OFFLINE_AFTER_MS = 60_000;

/** When a bill was really made: its own time if believable, else now. */
function placedTime(placedAt?: string): number {
  const at = placedAt ? Date.parse(placedAt) : NaN;
  const now = Date.now();
  return at > now - OFFLINE_DAYS * DAY_MS && at < now + 5 * 60_000 ? Math.min(at, now) : now;
}

/** The product's price at a moment: the oldest saved price that was still in use then, or today's. */
function priceAt(size: IMenuSize, at: number): number {
  const old = (size.oldPrices ?? []).filter((entry) => Date.parse(entry.until) > at).sort((a, b) => a.until.localeCompare(b.until))[0];
  return old?.price ?? size.price;
}

const NEW_ITEMS_CATEGORY = 'New items';

/** The one product of this name that has this size, or none when several companies' could be meant. */
async function namedProduct(name: string, size: string, session: ClientSession) {
  const typed = name.trim().toLowerCase();
  const same = new RegExp(`^${escapeRegex(size.trim())}$`, 'i');
  const products = await MenuItem.find({ hidden: false, sizes: { $elemMatch: { name: same } }, $expr: { $gte: [{ $indexOfCP: [{ $literal: typed }, { $toLower: '$name' }] }, 0] } }).session(session);
  const full = products.filter((item) => item.brand && productTitle(item).toLowerCase() === typed);
  if (full.length) return full.length === 1 ? full[0]! : null;
  const plain = products.filter((item) => item.name.toLowerCase() === typed);
  return plain.length === 1 ? plain[0]! : (plain.find((item) => !item.brand) ?? null);
}

/**
 * A product typed in while billing: the same name and size (or barcode) as one already saved is that product, so two
 * offline counters adding "Flexible Pipe 24 inch" make one. When several companies make it, the one typed with its
 * company's name is meant; a name alone is never taken off some company's shelf by guess. Otherwise it is saved now, with no cost and no stock; the
 * owner finishes it later.
 */
async function quickAdd(newItem: NonNullable<OrderCreate['items'][number]['newItem']>, price: number, session: ClientSession) {
  const same = (text: string) => new RegExp(`^${escapeRegex(text.trim())}$`, 'i');
  const known =
    (newItem.barcode && (await MenuItem.findOne({ 'sizes.barcode': newItem.barcode }).session(session))) ||
    (await namedProduct(newItem.name, newItem.sizeName, session));
  if (known) {
    const size = known.sizes.find((entry) => newItem.barcode && entry.barcode === newItem.barcode) ?? known.sizes.find((entry) => same(newItem.sizeName).test(entry.name))!;
    return { item: known, size, created: false };
  }
  let category = await MenuCategory.findOne({ name: same(NEW_ITEMS_CATEGORY) }).session(session);
  if (!category) {
    const last = await MenuCategory.findOne({}).sort({ sortOrder: -1 }).session(session);
    [category] = (await MenuCategory.create([{ name: NEW_ITEMS_CATEGORY, sortOrder: (last?.sortOrder ?? -1) + 1 }], { session })) as [NonNullable<typeof category>];
  }
  const [item] = await MenuItem.create(
    [{ categoryId: String(category!._id), name: newItem.name.trim(), unit: newItem.unit, sizes: [{ name: newItem.sizeName, price, barcode: newItem.barcode || undefined } as IMenuSize] }],
    { session }
  );
  return { item: item!, size: item!.sizes[0]!, created: true };
}

interface PriceLines {
  items: OrderCreate['items'];
  /** When the bill was made, and whether it waited for the internet since. */
  at: number;
  offline: boolean;
  /** May this person sell at another price? */
  mayChangePrice: boolean;
  mayQuickAdd: boolean;
  session: ClientSession;
}

/**
 * The bill's lines with names, units and prices from the products. The app sends the price the person saw: it is fine when
 * it is the product's price now, or was its price when a bill was made offline; any other price needs the permission to
 * change prices.
 */
async function priceLines({ items, at, offline, mayChangePrice, mayQuickAdd, session }: PriceLines) {
  const lines: IOrderItem[] = [];
  const added: { id: string; label: string }[] = [];
  const ids = [...new Set(items.map((item) => item.itemId))].filter((id): id is string => Boolean(id && toObjectId(id)));
  const found = ids.length ? await MenuItem.find({ _id: { $in: ids } }).session(session) : [];
  const byId = new Map(found.map((item) => [String(item._id), item]));

  for (const raw of items) {
    let item: IMenuItem & { _id?: unknown };
    let size: IMenuSize | undefined;
    let priceKnown = true;
    if (raw.newItem) {
      if (!mayQuickAdd) throw httpError(403, 'You cannot add products. Ask the owner or a manager.');
      const quick = await quickAdd(raw.newItem, raw.price!, session);
      ({ item, size } = quick);
      if (quick.created) added.push({ id: String(item._id), label: [item.name, size.name].filter(Boolean).join(' · ') });
      // Offline it may turn out to be a known product at another price: the goods were sold at the price typed.
      priceKnown = !quick.created && !offline;
    } else {
      const product = byId.get(raw.itemId!);
      if (!product || (product.hidden && !offline)) throw httpError(400, product ? `"${product.name}" is not sold any more` : 'One of the products no longer exists');
      item = product;
      size = raw.sizeId ? product.sizes.find((entry) => String(entry._id) === raw.sizeId) : product.sizes[0];
      if (!size) throw httpError(400, `Pick a size of "${product.name}"`);
    }
    if (!allowsDecimals(item.unit) && !Number.isInteger(raw.qty)) throw httpError(400, `"${item.name}" is sold in whole numbers`);

    const listed = raw.price !== undefined && raw.price === priceAt(size, at) ? raw.price : size.price;
    const price = raw.price ?? listed;
    // An emptied price box must never give goods away; something free is a discount.
    if (price <= 0) throw httpError(400, `Enter the price of "${item.name}"`);
    if (price !== listed && priceKnown && !mayChangePrice) throw httpError(409, `The price of "${item.name}" is now Rs ${size.price}. Take it off the bill and add it again.`);
    lines.push({
      itemId: String(item._id),
      name: productTitle(item),
      sizeId: String(size._id),
      sizeName: size.name || undefined,
      unit: item.unit,
      note: raw.note || undefined,
      menuPrice: listed,
      priceOverridden: price !== listed,
      price,
      qty: roundQty(raw.qty),
    });
  }
  return { lines, added };
}

/**
 * Makes a bill. In one transaction: products typed in while billing, the bill number, the bill, the stock going out (with
 * what it cost, for profit) and the customer's khata. Selling more than the count says is allowed, because the goods are
 * in the customer's hands; the stock then shows below zero until it is counted.
 */
export async function createOrder(c: Context) {
  const body = c.get('validatedJson') as OrderCreate;

  // Sent before (an offline bill syncing again, or a retry after a dropped answer): the same bill, not a second one.
  if (body.clientId) {
    const existing = await Order.findOne({ clientId: body.clientId });
    if (existing) return c.json(existing, 200);
  }
  const user = c.get('user');
  const branchId = await resolveBranchId(c, body.branchId);
  const mayDiscount = await hasPermission(c, 'orders:discount');
  if (body.discount > 0 && !mayDiscount) return c.json({ message: 'You cannot give discounts' }, 403);
  const mayChangePrice = mayDiscount && (c.get('workplace') as Workplace | undefined)?.settings?.orderActions?.customPrices !== false;
  const mayTakeKhata = await hasPermission(c, 'customers:khata');
  const mayQuickAdd = (await hasPermission(c, 'menu:quick_add')) || (await hasPermission(c, 'menu:update'));

  const placed = placedTime(body.placedAt);
  const offline = Date.now() - placed > OFFLINE_AFTER_MS;
  const day = dayKey(placed);
  const taxRate = taxRateFor(c, body.paymentMethod);
  const deliveryFee = body.type === 'delivery' ? body.deliveryFee : 0;

  const create = () =>
    runInTransaction(async (session) => {
      const { customerId, customerSnapshot } = await resolveCustomer(body, session);
      if (body.paymentStatus === 'khata' && !customerId) throw httpError(400, 'Khata needs a customer with a mobile number');
      const { lines, added } = await priceLines({ items: body.items, at: placed, offline, mayChangePrice, mayQuickAdd, session });
      const totals = calcTotals(lines, body.discount, taxRate, deliveryFee);

      const paidNow = body.paymentStatus === 'khata' ? Math.min(body.paidNow, totals.total) : totals.total;
      const owed = totals.total - paidNow;
      // More than the bill was handed over: the rest is a payment on what the customer already owed (or their advance).
      const khataPaid = body.paymentStatus === 'khata' ? body.paidNow - paidNow : 0;
      if (khataPaid && !mayTakeKhata) throw httpError(403, `You cannot take khata payments. Enter at most Rs ${totals.total} as paid now.`);
      const paymentStatus = owed > 0 ? 'khata' : 'paid';
      const payments = owed > 0 && paidNow > 0 ? [{ method: body.paymentMethod, amount: paidNow }, { method: 'khata' as const, amount: owed }] : undefined;

      const dailyToken = await nextNumber('bills', session);
      const [saved] = await Order.create(
        [
          {
            dailyToken,
            branchId,
            customerId,
            customer: customerSnapshot,
            type: body.type,
            status: 'completed',
            items: lines,
            subtotal: totals.subtotal,
            discount: totals.discount,
            taxRate,
            tax: totals.tax,
            deliveryFee,
            total: totals.total,
            payments,
            paymentMethod: body.paymentMethod,
            paymentStatus,
            khataPaid: khataPaid || undefined,
            area: body.area || undefined,
            address: body.address || undefined,
            rider: body.rider || undefined,
            takenBy: user?.name,
            dayKey: day,
            clientId: body.clientId,
            placedAt: body.placedAt ? new Date(placed).toISOString() : undefined,
          },
        ],
        { session }
      );
      const orderId = String(saved!._id);
      for (const [line, item] of lines.entries()) {
        await moveStock({ itemId: item.itemId, sizeId: item.sizeId!, qty: -item.qty, type: 'sale', orderId, line, ref: `Bill #${dailyToken}`, dayKey: day, byName: user?.name, session });
      }
      await recordCustomerOrder(saved!, user?.name, session);
      if (khataPaid) {
        await applyKhata({ customerId: customerId!, delta: -khataPaid, type: 'payment', method: body.paymentMethod, dayKey: day, orderToken: dailyToken, orderId, note: `Given with bill #${dailyToken}`, byName: user?.name, session });
      }
      return { order: saved!, added };
    });

  let made: Awaited<ReturnType<typeof create>>;
  try {
    made = await create();
  } catch (err) {
    // The same bill arrived twice at once (two syncs racing): the first one saved it.
    const existing = body.clientId && (err as { code?: number }).code === 11000 ? await Order.findOne({ clientId: body.clientId }) : null;
    if (existing) return c.json(existing, 200);
    throw err;
  }
  const { order, added } = made;

  for (const item of added) {
    await logAudit({ action: 'menu_item.quick_added', actor: auditActor(c), target: { type: 'menu_item', id: item.id, label: item.label } });
  }
  const priceOverrides = order.items
    .filter((item) => item.priceOverridden)
    .map((item) => ({ name: item.name, detail: item.sizeName, was: item.qty, now: item.qty, wasPrice: item.menuPrice ?? item.price, nowPrice: item.price }));
  const entry = {
    action: 'order.created',
    actor: auditActor(c),
    target: { type: 'order', id: String(order._id), label: `#${order.dailyToken}` },
    changes: { after: { total: order.total, dailyToken: order.dailyToken, ...(order.discount && { discount: order.discount }), ...(order.khataPaid && { khataPaid: order.khataPaid }), ...(priceOverrides.length && { lines: priceOverrides }) } },
  };
  await logAudit(entry);
  return c.json({ ...order.toObject(), entries: [{ _id: `${order._id}-created`, ...entry, at: order.createdAt || new Date().toISOString() }] }, 201);
}

/**
 * What a return gives back: the lines' share of what was really charged, so a discount is given back only in part. The
 * last goods to come back take whatever is left, so roundings never leave a rupee behind. Delivery is not given back.
 */
function returnAmounts(order: IOrder, picked: { line: number; qty: number }[]) {
  const goodsTotal = order.total - order.deliveryFee;
  const values = picked.map(({ line, qty }) => lineTotal({ price: order.items[line]!.price, qty }));
  const value = values.reduce((sum, part) => sum + part, 0);
  const everything = order.items.every((item, line) => {
    const now = picked.find((entry) => entry.line === line)?.qty ?? 0;
    return roundQty((item.returnedQty ?? 0) + now) >= item.qty;
  });
  const left = goodsTotal - (order.returnedTotal ?? 0);
  const amount = everything ? left : Math.min(left, order.subtotal ? Math.round((goodsTotal * value) / order.subtotal) : 0);
  const items = picked.map(({ line, qty }, index) => ({
    line, name: order.items[line]!.name, sizeName: order.items[line]!.sizeName, qty,
    amount: value ? Math.round((amount * values[index]!) / value) : 0,
  }));
  return { amount, tax: goodsTotal ? Math.round((order.tax * amount) / goodsTotal) : 0, items };
}

/** Takes goods back on a bill: the stock, the customer's money or khata, and the day's numbers, in one transaction. */
export async function returnOrder(c: Context) {
  const id = c.req.param('id') ?? '';
  const body = c.get('validatedJson') as OrderReturn;
  const user = c.get('user');
  const day = dayKey();
  // The same line picked twice is one return of both.
  const picked = [...body.items.reduce((map, { line, qty }) => map.set(line, roundQty((map.get(line) ?? 0) + qty)), new Map<number, number>())].map(([line, qty]) => ({ line, qty }));

  const { order, saved } = await runInTransaction(async (session) => {
    const order = toObjectId(id) ? await Order.findOne(scopedOrderId(c, id)).session(session) : null;
    if (!order) throw httpError(404, 'Bill not found');
    const sent = body.clientId ? order.returns?.find((entry) => entry.clientId === body.clientId) : undefined;
    if (sent) return { order, saved: null };
    if (order.status === 'cancelled') throw httpError(400, 'This bill was cancelled');
    if (body.method === 'khata' && !order.customerId) throw httpError(400, 'This bill has no customer with a khata');

    for (const { line, qty } of picked) {
      const item = order.items[line];
      if (!item) throw httpError(400, 'That line is not on the bill');
      if (!allowsDecimals(item.unit) && !Number.isInteger(qty)) throw httpError(400, `"${item.name}" is counted in whole numbers`);
      const left = roundQty(item.qty - (item.returnedQty ?? 0));
      if (qty > left) throw httpError(400, left ? `Only ${left} of "${item.name}" can still come back` : `All of "${item.name}" has already come back`);
    }

    const { amount, tax, items } = returnAmounts(order, picked);
    const entry: IOrderReturn = {
      at: new Date(), dayKey: day, items, amount, tax, method: body.method, restocked: body.restock,
      note: body.note || undefined, byName: user?.name, clientId: body.clientId,
    };
    for (const { line, qty } of picked) order.items[line]!.returnedQty = roundQty((order.items[line]!.returnedQty ?? 0) + qty);
    order.markModified('items');
    order.returns = [...(order.returns ?? []), entry];
    order.returnedTotal = (order.returnedTotal ?? 0) + amount;
    await order.save({ session });

    if (body.restock) {
      const sold = await StockMove.find({ orderId: String(order._id), type: 'sale' }).session(session);
      for (const { line, qty } of picked) {
        const item = order.items[line]!;
        // Back at what it cost when it was sold, so the profit of that sale is undone exactly.
        const cost = sold.find((move) => move.line === line)?.cost ?? 0;
        await moveStock({
          itemId: item.itemId, sizeId: item.sizeId!, qty, cost, nextCost: (size) => averageCost(size.stock, size.cost, qty, cost),
          type: 'return', orderId: String(order._id), line, ref: `Bill #${order.dailyToken}`, dayKey: day, byName: user?.name, session,
        });
      }
    }
    if (order.customerId && amount) {
      if (body.method === 'khata') {
        await applyKhata({ customerId: order.customerId, delta: -amount, type: 'return', orderToken: order.dailyToken, orderId: String(order._id), byName: user?.name, session, alsoInc: { totalSpent: -amount } });
      } else {
        await Customer.updateOne({ _id: order.customerId }, { $inc: { totalSpent: -amount } }, { session });
      }
    }
    return { order, saved: entry };
  });

  if (saved) {
    await logAudit({
      action: 'order.returned',
      actor: auditActor(c),
      target: { type: 'order', id, label: `#${order.dailyToken}` },
      changes: { after: { amount: saved.amount, method: saved.method, restocked: saved.restocked, note: saved.note, lines: saved.items.map((item) => ({ name: item.name, detail: item.sizeName, was: item.qty, now: 0 })) } },
    });
  }
  return c.json(order);
}

/**
 * Cancels a bill made by mistake: goods back on the shelf, khata undone. Only on the day it was made, so a closed day's
 * numbers never change afterwards; goods coming back later are a return.
 */
export async function cancelOrder(c: Context) {
  const id = c.req.param('id') ?? '';
  const user = c.get('user');
  const parsed = orderCancelSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ message: parsed.error.issues[0]?.message ?? 'Invalid input', issues: parsed.error.issues }, 400);
  const { reason, note } = parsed.data;

  const cancelled = await runInTransaction(async (session) => {
    const order = toObjectId(id) ? await Order.findOne(scopedOrderId(c, id)).session(session) : null;
    if (!order) throw httpError(404, 'Bill not found');
    if (order.status === 'cancelled') throw httpError(409, 'This bill is already cancelled');
    if (order.dayKey !== dayKey()) throw httpError(400, 'Only a bill made today can be cancelled. Use Return for goods that came back.');
    if (order.returns?.length) throw httpError(400, 'Some goods on this bill already came back. Return the rest instead.');

    order.status = 'cancelled';
    order.cancellation = { reason, note: note || undefined, byName: user?.name, at: new Date() };
    await order.save({ session });

    const sold = await StockMove.find({ orderId: String(order._id), type: 'sale' }).session(session);
    for (const move of sold) {
      await moveStock({
        itemId: move.itemId, sizeId: move.sizeId, qty: -move.qty, cost: move.cost, nextCost: (size) => averageCost(size.stock, size.cost, -move.qty, move.cost),
        type: 'cancel', orderId: String(order._id), line: move.line, ref: `Bill #${order.dailyToken}`, dayKey: order.dayKey, byName: user?.name, session,
      });
    }
    if (order.customerId) {
      const undo = { orderCount: -1, totalSpent: -order.total };
      const owed = khataPart(order);
      if (owed) {
        await applyKhata({ customerId: order.customerId, delta: -owed, type: 'reversal', orderToken: order.dailyToken, orderId: String(order._id), note: `Bill #${order.dailyToken} cancelled`, byName: user?.name, session, alsoInc: undo });
      } else {
        await Customer.updateOne({ _id: order.customerId }, { $inc: undo }, { session });
      }
      // What was handed over beyond the bill goes back too, unless someone already took that payment back.
      const extra = order.khataPaid
        ? await KhataEntry.findOneAndUpdate({ customerId: order.customerId, orderId: String(order._id), type: 'payment', reversedAt: { $exists: false } }, { $set: { reversedAt: new Date().toISOString() } }, { session })
        : null;
      if (extra) {
        await applyKhata({ customerId: order.customerId, delta: -extra.amount, type: 'reversal', method: extra.method, dayKey: order.dayKey, orderToken: order.dailyToken, orderId: String(order._id), note: `Bill #${order.dailyToken} cancelled`, byName: user?.name, session });
      }
    }
    return order;
  });

  await logAudit({
    action: 'order.cancelled',
    actor: auditActor(c),
    target: { type: 'order', id, label: `#${cancelled.dailyToken}` },
    changes: reason ? { after: { reason, note } } : undefined,
  });
  return c.json(cancelled);
}

export default {
  list: listOrders,
  history: orderHistory,
  stream: streamOrders,
  get: getOrder,
  timeline: orderTimeline,
  create: createOrder,
  return: returnOrder,
  cancel: cancelOrder,
};
