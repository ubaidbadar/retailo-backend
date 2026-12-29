import resolveBranchId from '../utils/resolve_branch';
import PrintJob from '../models/print_job';
import type { Context } from 'hono';
import Order from '../models/order';
import httpError from '../utils/http_error';
import printHeader from '../utils/print_header';
import queuePrintJobs from '../utils/queue_print_jobs';

/** Print a bill's receipt on the counter's printer. 409 when no printer is set up for it, so the app prints in the browser instead. */
export async function createPrintJob(c: Context) {
  const { orderId, layout } = c.get('validatedJson') as { orderId: string; kind: 'receipt'; layout?: 'light' | 'professional' };
  const order = await Order.findById(orderId).catch(() => null);
  if (!order) throw httpError(404, 'Bill not found');

  await resolveBranchId(c, order.branchId);
  const label = order.status === 'cancelled' ? 'CANCELLED' : order.returnedTotal ? 'RETURNED' : '';
  const jobIds: string[] = [];
  const queued = await queuePrintJobs(order, { ...printHeader(c), layout }, label, jobIds);
  if (!queued) return c.json({ message: 'No printer is connected for receipts', queued: 0 }, 409);
  return c.json({ queued, jobIds }, 201);
}

async function status(c: Context) {
  const ids = (c.req.query('ids') ?? '').split(',');
  if (ids.length > 50 || ids.some(id => !/^[a-f0-9]{24}$/i.test(id))) throw httpError(400, 'Invalid print jobs');
  const branchId = await resolveBranchId(c);
  const jobs = await PrintJob.find({ _id: { $in: ids }, branchId }).select('status').lean();
  if (jobs.length !== ids.length) throw httpError(404, 'Print jobs not found');
  c.header('Cache-Control', 'no-store');
  return c.json({ status: jobs.every(job => job.status === 'printed') ? 'submitted'
    : jobs.some(job => job.status === 'failed') ? 'failed' : 'pending' });
}

export default { create: createPrintJob, status };
