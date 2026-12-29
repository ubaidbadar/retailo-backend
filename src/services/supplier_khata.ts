import type { ClientSession } from 'mongoose';
import Supplier from '../models/supplier';
import SupplierEntry, { type ISupplierEntry } from '../models/supplier_entry';
import httpError from '../utils/http_error';

type SupplierMove = Pick<ISupplierEntry, 'supplierId' | 'type' | 'amount' | 'dayKey'> & Partial<Pick<ISupplierEntry, 'method' | 'purchaseId' | 'purchaseNumber' | 'note'>> & { byName?: string; session: ClientSession };

/** Moves what the store owes a supplier and writes the ledger line with the balance it made. */
export default async function applySupplier({ byName, session, ...entry }: SupplierMove) {
  const supplier = await Supplier.findOneAndUpdate({ _id: entry.supplierId }, { $inc: { balance: entry.amount } }, { returnDocument: 'after', session });
  if (!supplier) throw httpError(404, 'Supplier not found');
  const [saved] = await SupplierEntry.create([{ ...entry, by: byName ? { name: byName } : undefined, balanceAfter: supplier.balance }], { session });
  return { supplier, entry: saved! };
}
