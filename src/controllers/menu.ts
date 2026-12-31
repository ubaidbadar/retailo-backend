import type { Context } from 'hono';
import type { ClientSession } from 'mongoose';
import type { z } from 'zod';
import { roundQty } from '@shared/quantity';
import type { SizeParts } from '@shared/size_name';
import MenuCategory from '../models/menu_category';
import MenuItem, { type IMenuItem, type IMenuSize } from '../models/menu_item';
import StockMove from '../models/stock_move';
import { hasPermission } from '../middlewares/permission_guard';
import { getTenantId } from '../middlewares/tenant_context';
import logAudit, { auditActor } from '../utils/audit';
import dayKey from '../utils/day_key';
import escapeRegex from '../utils/escape_regex';
import httpError from '../utils/http_error';
import runInTransaction from '../utils/transaction';
import { toObjectId } from '../utils/auth_users';
import storePhoto from '../utils/store_photo';
import { sizesSchema, type bulkMenuSchema, type menuItemSchema, type menuItemUpdateSchema, type menuSizeSchema, type stockCountSchema } from '../validations/menu';

type SizeInput = z.output<typeof menuSizeSchema>;
type Product = Omit<IMenuItem, '_id'> & { _id?: unknown };

/** Prices a product had before; the last few are enough to check bills made offline. */
const KEEP_OLD_PRICES = 10;

/** A product as the apps show it. Costs only go to people who may see them. */
function productJson(item: Product, seesCost: boolean) {
  return {
    _id: String(item._id),
    categoryId: item.categoryId,
    name: item.name,
    brand: item.brand || undefined,
    unit: item.unit,
    description: item.description || undefined,
    photo: item.photo,
    photoSizes: item.photoSizes,
    sizes: item.sizes.map((size) => ({
      _id: String(size._id),
      name: size.name,
      code: size.code || undefined,
      colour: size.colour || undefined,
      pack: size.pack || undefined,
      price: size.price,
      stock: roundQty(size.stock),
      minStock: size.minStock,
      barcode: size.barcode,
      ...(seesCost && { cost: size.cost }),
    })),
    details: item.details?.length ? item.details.map(({ key, value }) => ({ key, value })) : undefined,
    hidden: item.hidden,
  };
}

const seesCost = (c: Context) => hasPermission(c, 'menu:cost');

/** No two products share a barcode, or scanning it could sell the wrong one. */
async function checkBarcodes(sizes: SizeInput[], selfId: string | undefined, session: ClientSession) {
  const codes = sizes.map((size) => size.barcode).filter((code): code is string => Boolean(code));
  if (!codes.length) return;
  const other = await MenuItem.findOne({ 'sizes.barcode': { $in: codes }, ...(selfId && { _id: { $ne: selfId } }) }).session(session);
  if (other) throw httpError(409, `"${other.name}" already has this barcode`);
}

async function checkCategory(categoryId: string | undefined, session: ClientSession) {
  if (categoryId === undefined) return;
  const found = toObjectId(categoryId) && (await MenuCategory.exists({ _id: categoryId }).session(session));
  if (!found) throw httpError(400, 'Pick a category');
}

/** The history line for stock a new size starts with. */
async function writeOpening(item: Product, sizes: IMenuSize[], byName: string | undefined, session: ClientSession) {
  const day = dayKey();
  const moves = sizes
    .filter((size) => size.stock)
    .map((size) => ({
      itemId: String(item._id), sizeId: String(size._id), name: item.name, sizeName: size.name || undefined, type: 'opening' as const,
      qty: size.stock, cost: size.cost, stockAfter: size.stock, by: byName ? { name: byName } : undefined, dayKey: day,
    }));
  if (moves.length) await StockMove.create(moves, { session, ordered: true });
}

const partsOf = ({ code, colour, pack }: SizeParts): SizeParts => ({ code: code || undefined, colour: colour || undefined, pack: pack || undefined });

/** An app from before codes sends only the name back: the saved code, colour and pack stay, unless it renamed the size. */
const keptParts = (size: SizeInput, old: IMenuSize) =>
  partsOf(size.code === undefined && size.colour === undefined && size.pack === undefined && size.name === old.name ? old : size);

const newSize = (size: SizeInput, mayCost: boolean) => ({
  name: size.name, ...partsOf(size), price: size.price, minStock: size.minStock ?? 0, barcode: size.barcode, stock: roundQty(size.stock ?? 0), cost: mayCost ? (size.cost ?? 0) : 0,
});

/** The old prices of a size that now costs `price`. */
const oldPricesOf = (old: IMenuSize, price: number, at: string) =>
  old.price === price ? old.oldPrices : [...(old.oldPrices ?? []), { price: old.price, until: at }].slice(-KEEP_OLD_PRICES);

/** Renumber categories after inserting or moving one. Priority is 1-based. */
async function reorderCategories(categoryId: string, priority: number, session?: ClientSession) {
  const query = MenuCategory.find({}).sort({ sortOrder: 1, createdAt: 1, _id: 1 });
  if (session) query.session(session);
  const categories = await query;
  const currentIndex = categories.findIndex((category) => String(category._id) === categoryId);
  if (currentIndex < 0) throw httpError(404, 'Category not found');

  const [moved] = categories.splice(currentIndex, 1);
  categories.splice(Math.min(priority - 1, categories.length), 0, moved!);

  await MenuCategory.bulkWrite(
    categories.map((category, sortOrder) => ({
      updateOne: {
        filter: { _id: category._id, restaurantId: getTenantId() },
        update: { $set: { sortOrder } },
      },
    })),
    session ? { session } : {}
  );

  categories.forEach((category, sortOrder) => {
    category.sortOrder = sortOrder;
  });
  return categories;
}

/**
 * All products and categories. `?since=<now of the last answer>` answers only the products changed since then, so a phone
 * that already has the list does not load thousands of products after every sale.
 */
export async function getMenu(c: Context) {
  const now = new Date();
  const since = c.req.query('since');
  const from = since ? new Date(since) : null;
  if (from && Number.isNaN(from.getTime())) return c.json({ message: 'Use a time like 2026-01-31T09:30:00.000Z for since' }, 400);
  const [categories, items, withCost] = await Promise.all([
    MenuCategory.find({}).sort({ sortOrder: 1, createdAt: 1, _id: 1 }),
    // A few seconds back, for writes that were being saved while the last answer was made.
    MenuItem.find(from ? { updatedAt: { $gte: new Date(from.getTime() - 10_000) } } : {}).sort({ name: 1 }).lean<Product[]>(),
    seesCost(c),
  ]);
  return c.json({ categories, items: items.map((item) => productJson(item, withCost)), now: now.toISOString() });
}

export async function createCategory(c: Context) {
  const { priority, ...body } = c.get('validatedJson') ;
  const result = await runInTransaction(async (session) => {
    const countQuery = MenuCategory.countDocuments({});
    const lastQuery = MenuCategory.findOne({}).sort({ sortOrder: -1, createdAt: -1, _id: -1 });
    if (session) {
      countQuery.session(session);
      lastQuery.session(session);
    }
    const count = await countQuery;
    const last = await lastQuery;
    const sortOrder = Math.max(count, (last?.sortOrder ?? -1) + 1);
    const [created] = await MenuCategory.create([{ ...body, sortOrder }], session ? { session } : {});
    const categories = await reorderCategories(String(created!._id), priority ?? count + 1, session);
    return { category: categories.find((entry) => String(entry._id) === String(created!._id))!, categories };
  });

  await logAudit({
    action: 'menu_category.created',
    actor: auditActor(c),
    target: { type: 'menu_category', id: String(result.category._id), label: result.category.name },
  });

  return c.json({
    ...result.category.toJSON(),
    categories: result.categories.map((category) => category.toJSON()),
  }, 201);
}

export async function updateCategory(c: Context) {
  const id = c.req.param('id') ?? '';
  const { priority, ...body } = c.get('validatedJson') ;
  const category = await MenuCategory.findByIdAndUpdate(id, { $set: body }, { returnDocument: 'after' });
  if (!category) return c.json({ message: 'Category not found' }, 404);
  if (priority === undefined) return c.json(category);

  const categories = await runInTransaction((session) => reorderCategories(id, priority, session));
  const updated = categories.find((entry) => String(entry._id) === id)!;
  return c.json({
    ...updated.toJSON(),
    categories: categories.map((entry) => entry.toJSON()),
  });
}

export async function updateCategoryPriority(c: Context) {
  const id = c.req.param('id') ?? '';
  const { priority } = c.get('validatedJson') as { priority: number };
  const categories = await runInTransaction((session) => reorderCategories(id, priority, session));
  return c.json(categories);
}

export async function deleteCategory(c: Context) {
  const id = c.req.param('id') ?? '';
  const products = await MenuItem.countDocuments({ categoryId: id });
  if (products > 0) {
    return c.json({ message: `Move or delete its ${products} product${products === 1 ? '' : 's'} first` }, 400);
  }
  const category = await MenuCategory.findByIdAndDelete(id);
  if (!category) return c.json({ message: 'Category not found' }, 404);
  return c.json({ success: true, message: 'Category deleted' });
}

export async function createMenuItem(c: Context) {
  const { photo, ...body } = c.get('validatedJson') as z.output<typeof menuItemSchema>;
  const mayCost = await seesCost(c);
  const stored = await storePhoto(c, photo, 'products');
  const item = await runInTransaction(async (session) => {
    await checkCategory(body.categoryId, session);
    await checkBarcodes(body.sizes, undefined, session);
    const [created] = await MenuItem.create([{ ...body, ...stored, sizes: body.sizes.map((size) => newSize(size, mayCost)) }], { session });
    await writeOpening(created!, created!.sizes, c.get('user')?.name, session);
    return created!;
  });
  await logAudit({ action: 'menu_item.created', actor: auditActor(c), target: { type: 'menu_item', id: String(item._id), label: item.name } });
  return c.json(productJson(item.toObject(), mayCost), 201);
}

/**
 * Changes a product. Sizes are matched by id: a known size keeps its stock (stock changes only by selling, buying and
 * counting), a new one may start with some, and one left out is removed if it has nothing on the shelf.
 */
export async function updateMenuItem(c: Context) {
  const id = c.req.param('id') ?? '';
  const { photo, sizes, ...body } = c.get('validatedJson') as z.output<typeof menuItemUpdateSchema>;
  const mayCost = await seesCost(c);
  const stored = await storePhoto(c, photo, 'products');
  const at = new Date().toISOString();

  const { item, before } = await runInTransaction(async (session) => {
    const item = toObjectId(id) ? await MenuItem.findById(id).session(session) : null;
    if (!item) throw httpError(404, 'Product not found');
    const before = item.toObject();
    await checkCategory(body.categoryId, session);
    item.set(body);
    if (stored === null) item.set({ photo: undefined, photoSizes: undefined });
    else if (stored) item.set({ photo: stored.photo, photoSizes: stored.photoSizes ?? item.photoSizes });

    let added: string[] = [];
    if (sizes) {
      await checkBarcodes(sizes, id, session);
      const saved = new Map(item.sizes.map((size) => [String(size._id), size]));
      const kept = new Set(sizes.map((size) => size._id).filter(Boolean));
      const dropped = item.sizes.find((size) => !kept.has(String(size._id)) && size.stock > 0);
      if (dropped) throw httpError(400, `"${dropped.name || item.name}" still has ${roundQty(dropped.stock)} in stock. Count it as 0 first.`);
      const next = sizes.map((size) => {
        const old = size._id ? saved.get(size._id) : undefined;
        if (!old) return newSize(size, mayCost);
        return { _id: old._id, name: size.name, ...keptParts(size, old), price: size.price, minStock: size.minStock ?? old.minStock, barcode: size.barcode, stock: old.stock, cost: mayCost && size.cost !== undefined ? size.cost : old.cost, oldPrices: oldPricesOf(old, size.price, at) };
      });
      item.set('sizes', next);
      added = item.sizes.filter((size) => !saved.has(String(size._id))).map((size) => String(size._id));
    }
    await item.save({ session });
    await writeOpening(item, item.sizes.filter((size) => added.includes(String(size._id))), c.get('user')?.name, session);
    return { item, before };
  });

  // Only the prices that changed, and not all of a paint's hundred.
  const was = new Map(before.sizes.map((size) => [String(size._id), size]));
  const changed = item.sizes.filter((size) => was.has(String(size._id)) && was.get(String(size._id))!.price !== size.price);
  const prices = (sizes: IMenuSize[]) => sizes.slice(0, 10).map((size) => [size.name, `Rs ${size.price}`].filter(Boolean).join(' ')).join(', ') + (sizes.length > 10 ? ` and ${sizes.length - 10} more` : '');
  await logAudit({
    action: 'menu_item.updated',
    actor: auditActor(c),
    target: { type: 'menu_item', id, label: item.name },
    changes: changed.length ? { before: { price: prices(changed.map((size) => was.get(String(size._id))!)) }, after: { price: prices(changed) } } : undefined,
  });
  return c.json(productJson(item.toObject(), mayCost));
}

/** Deletes a product that was never bought, sold or counted; one with a history is only taken off sale. */
export async function deleteMenuItem(c: Context) {
  const id = c.req.param('id') ?? '';
  const result = await runInTransaction(async (session) => {
    const item = toObjectId(id) ? await MenuItem.findById(id).session(session) : null;
    if (!item) throw httpError(404, 'Product not found');
    if (await StockMove.exists({ itemId: id }).session(session)) {
      item.hidden = true;
      await item.save({ session });
      return { item, hidden: true };
    }
    await MenuItem.deleteOne({ _id: id }, { session });
    return { item, hidden: false };
  });
  await logAudit({ action: result.hidden ? 'menu_item.hidden' : 'menu_item.deleted', actor: auditActor(c), target: { type: 'menu_item', id, label: result.item.name } });
  return c.json({ hidden: result.hidden });
}

/** Sets the stock to what was counted on the shelf, with a history line for each difference. */
export async function countStock(c: Context) {
  const { counts, note } = c.get('validatedJson') as z.output<typeof stockCountSchema>;
  const byName = c.get('user')?.name as string | undefined;
  const day = dayKey();
  const withCost = await seesCost(c);
  const changed = await runInTransaction(async (session) => {
    const found = await MenuItem.find({ _id: { $in: counts.map((entry) => entry.itemId).filter((id) => toObjectId(id)) } }).session(session);
    const items = new Map(found.map((item) => [String(item._id), item]));
    const moves = [];
    for (const { itemId, sizeId, counted } of counts) {
      const item = items.get(itemId);
      const size = item?.sizes.find((entry) => String(entry._id) === sizeId);
      if (!item || !size) throw httpError(400, 'One of the products no longer exists');
      const difference = roundQty(counted - size.stock);
      if (!difference) continue;
      size.stock = counted;
      moves.push({ itemId, sizeId, name: item.name, sizeName: size.name || undefined, type: 'count' as const, qty: difference, cost: size.cost, stockAfter: counted, note: note || undefined, by: byName ? { name: byName } : undefined, dayKey: day });
    }
    for (const item of items.values()) if (item.isModified()) await item.save({ session });
    if (moves.length) await StockMove.create(moves, { session, ordered: true });
    return { items: [...items.values()], moves };
  });
  if (changed.moves.length) {
    await logAudit({
      action: 'stock.counted',
      actor: auditActor(c),
      target: { type: 'stock', label: changed.moves.length === 1 ? [changed.moves[0]!.name, changed.moves[0]!.sizeName].filter(Boolean).join(' · ') : `${changed.moves.length} products` },
      changes: { after: { note: note || undefined, lines: changed.moves.slice(0, 50).map((move) => ({ name: move.name, detail: move.sizeName, was: roundQty(move.stockAfter - move.qty), now: move.stockAfter })) } },
    });
  }
  return c.json({ items: changed.items.map((item) => productJson(item.toObject(), withCost)), changed: changed.moves.length });
}

/** Everything that moved one product's stock, the latest first. */
export async function stockHistory(c: Context) {
  const itemId = c.req.param('id') ?? '';
  const withCost = await seesCost(c);
  const moves = await StockMove.find({ itemId }).sort({ createdAt: -1, _id: -1 }).limit(200).lean();
  return c.json(moves.map(({ cost, restaurantId: _restaurant, ...move }) => ({ ...move, _id: String(move._id), ...(withCost && { cost }) })));
}

/** The product another one's barcode is on, or nothing. */
async function barcodeOwner(sizes: SizeInput[], selfId: string | undefined, session: ClientSession) {
  try {
    await checkBarcodes(sizes, selfId, session);
  } catch (error) {
    if ((error as { status?: number }).status !== 409) throw error;
    return (error as Error).message;
  }
}

/**
 * Many products at once, from a file. Categories are matched by name and made when new. A product with the same name from
 * the same company is already there: it is left as it is, or takes the file's prices and new sizes. One that cannot be
 * saved is skipped with the reason, and the others are still saved.
 */
export async function bulkMenuImport(c: Context) {
  const { items, onExisting } = c.get('validatedJson') as z.output<typeof bulkMenuSchema>;
  const mayCost = await seesCost(c);
  const byName = c.get('user')?.name as string | undefined;
  const at = new Date().toISOString();
  const same = (text: string) => new RegExp(`^${escapeRegex(text)}$`, 'i');
  const result = await runInTransaction(async (session) => {
    let added = 0;
    let updated = 0;
    let unchanged = 0;
    const skipped: { name: string; reason: string }[] = [];
    const categories = new Map((await MenuCategory.find({}).session(session)).map((category) => [category.name.toLowerCase(), String(category._id)]));
    for (const { category, sizes, ...item } of items) {
      const saved = await MenuItem.findOne({ name: same(item.name), brand: item.brand ? same(item.brand) : { $in: ['', null] } }).session(session);
      if (saved) {
        if (onExisting === 'skip') {
          unchanged++;
          continue;
        }
        const fresh: SizeInput[] = [];
        for (const size of sizes) {
          const old = saved.sizes.find((entry) => entry.name.toLowerCase() === size.name.toLowerCase()) ?? saved.sizes.find((entry) => size.barcode && entry.barcode === size.barcode);
          if (!old) fresh.push(size);
          else if (old.price !== size.price) {
            old.oldPrices = oldPricesOf(old, size.price, at);
            old.price = size.price;
          }
        }
        const all = [...saved.toObject().sizes.map(({ name, code, colour, pack, price, barcode }) => ({ name, code, colour, pack, price, barcode })), ...fresh];
        const problem = fresh.length ? (sizesSchema.safeParse(all).error?.issues[0]?.message ?? (await barcodeOwner(fresh, String(saved._id), session))) : undefined;
        if (problem) {
          skipped.push({ name: item.name, reason: problem });
          continue;
        }
        if (!fresh.length && !saved.isModified()) {
          unchanged++;
          continue;
        }
        const before = saved.sizes.length;
        if (fresh.length) saved.set('sizes', [...saved.sizes, ...fresh.map((size) => newSize(size, mayCost))]);
        await saved.save({ session });
        await writeOpening(saved, saved.sizes.slice(before), byName, session);
        updated++;
        continue;
      }
      const taken = await barcodeOwner(sizes, undefined, session);
      if (taken) {
        skipped.push({ name: item.name, reason: taken });
        continue;
      }
      let categoryId = categories.get(category.toLowerCase());
      if (!categoryId) {
        const [created] = await MenuCategory.create([{ name: category, sortOrder: categories.size }], { session });
        categoryId = String(created!._id);
        categories.set(category.toLowerCase(), categoryId);
      }
      const [created] = await MenuItem.create([{ ...item, categoryId, sizes: sizes.map((size) => newSize(size, mayCost)) }], { session });
      await writeOpening(created!, created!.sizes, byName, session);
      added++;
    }
    return { added, updated, unchanged, skipped };
  });
  if (result.added || result.updated) {
    await logAudit({ action: 'menu.imported', actor: auditActor(c), target: { type: 'menu', label: [result.added && `${result.added} products added`, result.updated && `${result.updated} products updated`].filter(Boolean).join(', ') } });
  }
  return c.json(result, 201);
}

export default {
  getMenu, createCategory, updateCategory, updateCategoryPriority, deleteCategory,
  createMenuItem, updateMenuItem, deleteMenuItem, countStock, stockHistory, bulkMenuImport,
};
