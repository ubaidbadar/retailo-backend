import mongoose, { type ClientSession } from 'mongoose';
import httpError from './http_error';
import isReplicaSet from './is_replica_set';

/**
 * Runs writes that belong together (a bill, its stock and the customer's khata) as one: all of them are saved or none.
 * Two counters selling the same product at the same moment make MongoDB refuse one of them; `withTransaction` runs that
 * one again from the start. `fn` may therefore run more than once and must keep everything it changes inside `session`.
 *
 * Transactions need MongoDB as a replica set (one server is enough, see the README; Atlas is one). Without it nothing
 * is written: half a bill is worse than an error.
 */
export async function runInTransaction<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  if (!isReplicaSet()) throw httpError(503, 'The database is not set up as a replica set, so nothing was saved. See "Database" in the README.');
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(() => fn(session), { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
  } finally {
    await session.endSession();
  }
}

export default runInTransaction;
