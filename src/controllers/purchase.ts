import type { Context } from 'hono';
import productTitle from '@shared/product_title';
import lineTotal, { roundQty, roundRate } from '@shared/quantity';
import { allowsDecimals } from '@shared/units';
import MenuItem from '../models/menu_item';
import Purchase from '../models/purchase';
import StockMove from '../models/stock_move';
import nextNumber from '../services/counter';
import moveStock, { averageCost, averageCostWithout } from '../services/stock';
import applySupplier from '../services/supplier_khata';
import logAudit, { auditActor } from '../utils/audit';
import { toObjectId } from '../utils/auth_users';
import dayKey from '../utils/day_key';
import httpError from '../utils/http_error';
import runInTransaction from '../utils/transaction';
import { hasPermission } from '../middlewares/permission_guard';
import type { PurchaseCreate } from '../validations/purchase';

const PAGE = 50;

/** Purchases, the latest first, a page at a time (`?before=<number>`); of one supplier with `?supplierId=`. */
export async function listPurchases(c: Context) {
  const { supplierId, before } = c.req.query();
  const purchases = await Purchase.find({ ...(supplierId && { supplierId }), ...(Number(before) > 0 && { number: { $lt: Number(before) } }) }).sort({ number: -1 }).limit(PAGE + 1);
  const page = purchases.slice(0, PAGE);
  return c.json({ purchases: page, next: purchases.length > PAGE ? page.at(-1)!.number : null });
}

export async function getPurchase(c: Context) {
  const id = c.req.param('id') ?? '';
  const purchase = toObjectId(id) ? await Purchase.findById(id) : null;
  if (!purchase) return c.json({ message: 'Purchase not found' }, 404);
  return c.json(purchase);
}

/**
 * Goods bought: on the shelf, in the supplier's khata, and whatever was paid out of the drawer, in one transaction. The
 * supplier's discount and the carriage are spread over the products by value, so a product's cost is what it really cost.
 */
export async function createPurchase(c: Context) {
  const body = c.get('validatedJson') as PurchaseCreate;
  if (body.clientId) {
    const existing = await Purchase.findOne({ clientId: body.clientId });
    if (existing) return c.json(existing, 200);
  }
  if (body.paid > 0 && !(await hasPermission(c, 'purchases:pay'))) return c.json({ message: 'You cannot pay suppliers. Save it as unpaid.' }, 403);
  const mayPrice = await hasPermission(c, 'menu:update');
  const byName = c.get('user')?.name as string | undefined;
  const day = dayKey();
  const at = new Date().toISOString();

  const make = () => runInTransaction(async (session) => {
    const ids = [...new Set(body.items.map((item) => item.itemId))].filter((id) => toObjectId(id));
    const products = new Map((await MenuItem.find({ _id: { $in: ids } }).session(session)).map((item) => [String(item._id), item]));
    const items = body.items.map((line) => {
      const product = products.get(line.itemId);
      const size = product?.sizes.find((entry) => String(entry._id) === line.sizeId);
      if (!product || !size) throw httpError(400, 'One of the products no longer exists');
      if (!allowsDecimals(product.unit) && !Number.isInteger(line.qty)) throw httpError(400, `"${product.name}" is bought in whole numbers`);
      return { itemId: line.itemId, sizeId: line.sizeId, name: productTitle(product), sizeName: size.name || undefined, unit: product.unit, qty: roundQty(line.qty), cost: line.cost };
    });
    const subtotal = items.reduce((sum, item) => sum + lineTotal({ price: item.cost, qty: item.qty }), 0);
    const discount = Math.min(body.discount, subtotal);
    const total = subtotal - discount + body.extra;
    if (body.paid > total) throw httpError(400, `The bill is only Rs ${total}. Record anything more as a payment to the supplier.`);
    const landed = subtotal ? total / subtotal : 1;

    const number = await nextNumber('purchases', session);
    const owes = await applySupplier({ supplierId: body.supplierId, type: 'purchase', amount: total, dayKey: day, purchaseNumber: number, note: body.billNo ? `Bill ${body.billNo}` : undefined, byName, session });
    const [saved] = await Purchase.create(
      [{ number, supplierId: body.supplierId, supplierName: owes.supplier.name, billNo: body.billNo || undefined, items, subtotal, discount, extra: body.extra, total, paid: body.paid, method: body.paid ? body.method : undefined, note: body.note || undefined, byName, dayKey: day, clientId: body.clientId }],
      { session }
    );
    const purchaseId = String(saved!._id);
    owes.entry.purchaseId = purchaseId;
    await owes.entry.save({ session });
    if (body.paid) await applySupplier({ supplierId: body.supplierId, type: 'payment', amount: -body.paid, method: body.method, dayKey: day, purchaseId, purchaseNumber: number, byName, session });

    for (const item of items) {
      const cost = roundRate(item.cost * landed);
      await moveStock({ itemId: item.itemId, sizeId: item.sizeId, qty: item.qty, cost, nextCost: (size) => averageCost(size.stock, size.cost, item.qty, cost), type: 'purchase', purchaseId, ref: `Purchase #${number}`, dayKey: day, byName, session });
    }
    if (mayPrice) {
      for (const line of body.items) {
        const size = products.get(line.itemId)!.sizes.find((entry) => String(entry._id) === line.sizeId)!;
        if (line.price === undefined || line.price <= 0 || line.price === size.price) continue;
        await MenuItem.updateOne(
          { _id: line.itemId, 'sizes._id': line.sizeId },
          { $set: { 'sizes.$.price': line.price }, $push: { 'sizes.$.oldPrices': { $each: [{ price: size.price, until: at }], $slice: -10 } } },
          { session }
        );
        size.price = line.price;
      }
    }
    return saved!;
  });

  let purchase: Awaited<ReturnType<typeof make>>;
  try {
    purchase = await make();
  } catch (err) {
    const existing = body.clientId && (err as { code?: number }).code === 11000 ? await Purchase.findOne({ clientId: body.clientId }) : null;
    if (existing) return c.json(existing, 200);
    throw err;
  }
  await logAudit({ action: 'purchase.created', actor: auditActor(c), target: { type: 'purchase', id: String(purchase._id), label: `#${purchase.number} · ${purchase.supplierName}` }, changes: { after: { total: purchase.total, paid: purchase.paid } } });
  return c.json(purchase, 201);
}

/** Undoes a purchase entered by mistake: stock, cost and khata. Money already paid stays with the supplier as an advance. */
export async function cancelPurchase(c: Context) {
  const id = c.req.param('id') ?? '';
  const byName = c.get('user')?.name as string | undefined;
  const day = dayKey();
  const purchase = await runInTransaction(async (session) => {
    const purchase = toObjectId(id) ? await Purchase.findById(id).session(session) : null;
    if (!purchase) throw httpError(404, 'Purchase not found');
    if (purchase.cancelledAt) throw httpError(409, 'This purchase is already cancelled');
    purchase.cancelledAt = new Date().toISOString();
    purchase.cancelledBy = byName;
    await purchase.save({ session });
    const moves = await StockMove.find({ purchaseId: id, type: 'purchase' }).session(session);
    for (const move of moves) {
      await moveStock({ itemId: move.itemId, sizeId: move.sizeId, qty: -move.qty, cost: move.cost, nextCost: (size) => averageCostWithout(size.stock, size.cost, move.qty, move.cost), type: 'purchase_cancel', purchaseId: id, ref: `Purchase #${purchase.number}`, dayKey: day, byName, session });
    }
    await applySupplier({ supplierId: purchase.supplierId, type: 'reversal', amount: -purchase.total, dayKey: day, purchaseId: id, purchaseNumber: purchase.number, note: `Purchase #${purchase.number} cancelled`, byName, session });
    return purchase;
  });
  await logAudit({ action: 'purchase.cancelled', actor: auditActor(c), target: { type: 'purchase', id, label: `#${purchase.number} · ${purchase.supplierName}` } });
  return c.json(purchase);
}

export default { list: listPurchases, get: getPurchase, create: createPurchase, cancel: cancelPurchase };
