import type { Context } from 'hono';
import type { z } from 'zod';
import Purchase from '../models/purchase';
import Supplier from '../models/supplier';
import SupplierEntry from '../models/supplier_entry';
import applySupplier from '../services/supplier_khata';
import logAudit, { auditActor } from '../utils/audit';
import { toObjectId } from '../utils/auth_users';
import dayKey from '../utils/day_key';
import httpError from '../utils/http_error';
import runInTransaction from '../utils/transaction';
import type { supplierEntrySchema, supplierSchema, supplierUpdateSchema } from '../validations/purchase';

const find = async (id: string) => {
  const supplier = toObjectId(id) ? await Supplier.findById(id) : null;
  if (!supplier) throw httpError(404, 'Supplier not found');
  return supplier;
};

export async function listSuppliers(c: Context) {
  return c.json(await Supplier.find({}).sort({ name: 1 }).collation({ locale: 'en', strength: 2 }).limit(1000));
}

/** One supplier with their khata, the latest line first. */
export async function getSupplier(c: Context) {
  const supplier = await find(c.req.param('id') ?? '');
  const entries = await SupplierEntry.find({ supplierId: String(supplier._id) }).sort({ createdAt: -1, _id: -1 }).limit(300);
  return c.json({ ...supplier.toJSON(), entries });
}

export async function createSupplier(c: Context) {
  const { openingBalance, ...body } = c.get('validatedJson') as z.output<typeof supplierSchema>;
  const byName = c.get('user')?.name as string | undefined;
  const supplier = await runInTransaction(async (session) => {
    const [created] = await Supplier.create([{ ...body, balance: 0 }], { session });
    if (!openingBalance) return created!;
    return (await applySupplier({ supplierId: String(created!._id), type: 'opening', amount: openingBalance, dayKey: dayKey(), byName, session })).supplier;
  });
  await logAudit({ action: 'supplier.created', actor: auditActor(c), target: { type: 'supplier', id: String(supplier._id), label: supplier.name } });
  return c.json(supplier, 201);
}

export async function updateSupplier(c: Context) {
  const supplier = await find(c.req.param('id') ?? '');
  supplier.set(c.get('validatedJson') as z.output<typeof supplierUpdateSchema>);
  await supplier.save();
  return c.json(supplier);
}

/** Only a supplier with no purchases and nothing owed; the rest are history. */
export async function deleteSupplier(c: Context) {
  const supplier = await find(c.req.param('id') ?? '');
  const id = String(supplier._id);
  if (supplier.balance !== 0) return c.json({ message: `${supplier.name} has a khata balance. Settle it first.` }, 400);
  if ((await Purchase.exists({ supplierId: id })) || (await SupplierEntry.exists({ supplierId: id }))) return c.json({ message: `${supplier.name} has a history, so they stay on the list` }, 400);
  await Supplier.deleteOne({ _id: id });
  await logAudit({ action: 'supplier.deleted', actor: auditActor(c), target: { type: 'supplier', id, label: supplier.name } });
  return c.json({ success: true });
}

/** Money paid to a supplier (lowers what the store owes), or a correction either way. */
export async function createSupplierEntry(c: Context) {
  const supplierId = c.req.param('id') ?? '';
  const { type, amount, method, note } = c.get('validatedJson') as z.output<typeof supplierEntrySchema>;
  const byName = c.get('user')?.name as string | undefined;
  await find(supplierId);
  const { supplier, entry } = await runInTransaction((session) =>
    applySupplier({ supplierId, type, amount: type === 'payment' ? -amount : amount, method: type === 'payment' ? method : undefined, note: note || undefined, dayKey: dayKey(), byName, session })
  );
  await logAudit({ action: `supplier.${type}`, actor: auditActor(c), target: { type: 'supplier', id: supplierId, label: supplier.name }, changes: { after: { amount: entry.amount, balanceAfter: entry.balanceAfter } } });
  return c.json({ supplier, entry }, 201);
}

export default { list: listSuppliers, get: getSupplier, create: createSupplier, update: updateSupplier, delete: deleteSupplier, entry: createSupplierEntry };
