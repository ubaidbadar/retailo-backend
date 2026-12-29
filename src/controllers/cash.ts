import type { Context } from 'hono';
import type { z } from 'zod';
import CashEntry from '../models/cash_entry';
import { moneyMoved } from '../services/money';
import logAudit, { auditActor } from '../utils/audit';
import { toObjectId } from '../utils/auth_users';
import dayKey from '../utils/day_key';
import dayRange from '../utils/day_range';
import type cashEntrySchema from '../validations/cash';

/** The cash book of a span of days: what came in and went out by each method, the entries, and what the drawer should hold. */
export async function getCashBook(c: Context) {
  const range = dayRange(c);
  if (!range) return c.json({ message: 'Use dates like 2026-01-31, with from on or before to' }, 400);
  const [moved, untilNow, entries] = await Promise.all([
    moneyMoved({ $gte: range.from, $lte: range.to }),
    moneyMoved({ $lte: range.to }),
    CashEntry.find({ dayKey: { $gte: range.from, $lte: range.to }, removedAt: { $exists: false } }).sort({ createdAt: -1 }).limit(1000),
  ]);
  const closing = untilNow.net.cash;
  return c.json({ ...moved, drawer: { opening: closing - moved.net.cash, closing }, entries });
}

export async function createCashEntry(c: Context) {
  const body = c.get('validatedJson') as z.output<typeof cashEntrySchema>;
  if (body.clientId) {
    const existing = await CashEntry.findOne({ clientId: body.clientId });
    if (existing) return c.json(existing, 200);
  }
  const user = c.get('user');
  const entry = await CashEntry.create({ ...body, by: { name: user?.name }, dayKey: dayKey() });
  await logAudit({ action: `cash.${body.type}`, actor: auditActor(c), target: { type: 'cash', id: String(entry._id), label: entry.note }, changes: { after: { amount: entry.amount, method: entry.method } } });
  return c.json(entry, 201);
}

/** Takes back an entry made by mistake, on the day it was made; it stays in the activity log. */
export async function removeCashEntry(c: Context) {
  const id = c.req.param('id') ?? '';
  const entry = toObjectId(id)
    ? await CashEntry.findOneAndUpdate({ _id: id, dayKey: dayKey(), removedAt: { $exists: false } }, { $set: { removedAt: new Date().toISOString() } }, { returnDocument: 'after' })
    : null;
  if (!entry) return c.json({ message: "Only today's entries can be removed" }, 400);
  await logAudit({ action: 'cash.removed', actor: auditActor(c), target: { type: 'cash', id, label: entry.note }, changes: { before: { amount: entry.amount } } });
  return c.json({ success: true });
}

export default { get: getCashBook, create: createCashEntry, remove: removeCashEntry };
