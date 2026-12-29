import type { ClientSession } from 'mongoose';
import DailyCounter from '../models/daily_counter';
import { getTenantId } from '../middlewares/tenant_context';

/** The next number of a running count (bills, purchases). It never starts again and, inside a transaction, never skips. */
export default async function nextNumber(name: 'bills' | 'purchases', session: ClientSession) {
  const counter = await DailyCounter.findOneAndUpdate(
    { restaurantId: getTenantId(), branchId: 'store', dayKey: name },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after', session }
  );
  return counter.seq ?? 1;
}
