import type { Context } from 'hono';
import Branch from '../models/branch';
import logAudit from '../utils/audit';

export async function listBranches(c: Context) {
  const includeArchived = c.req.query('all') === 'true';
  const filter = includeArchived ? {} : { archivedAt: { $exists: false } };
  const branches = await Branch.find(filter).sort({ createdAt: 1 });
  return c.json(branches);
}

export async function getBranch(c: Context) {
  const id = c.req.param('id') ?? '';
  const branch = await Branch.findById(id);
  if (!branch) {
    return c.json({ message: 'Branch not found' }, 404);
  }
  return c.json(branch);
}

export async function updateBranch(c: Context) {
  const id = c.req.param('id') ?? '';
  const body = c.get('validatedJson') || (await c.req.json());

  const before = await Branch.findById(id);
  if (!before) {
    return c.json({ message: 'Branch not found' }, 404);
  }

  const updated = await Branch.findByIdAndUpdate(id, { $set: body }, { returnDocument: 'after' });

  const user = c.get('user');
  await logAudit({
    action: 'branch.updated',
    actor: { userId: user?.id, name: user?.name, via: 'web' },
    target: { type: 'branch', id, label: updated?.name },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    changes: { before: before.toObject() as any, after: updated?.toObject() as any },
  });

  return c.json(updated);
}

export default { list: listBranches, get: getBranch, update: updateBranch };
