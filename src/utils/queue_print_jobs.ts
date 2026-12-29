import PrintAgent from '../models/print_agent';
import PrintJob from '../models/print_job';
import type { IOrder } from '../models/order';

/** A computer that has not been heard from for this long is off; the app then prints in the browser instead. */
const ONLINE_MS = 60_000;

/**
 * Queues a bill's receipt on every connected receipt printer of its store and answers how many there were. `label` is
 * printed after the bill number ("#12 CANCELLED"). Each printer takes its slips from the Windows app.
 */
export default async function queuePrintJobs(order: IOrder, header: Record<string, unknown>, label: string, jobIds: string[]) {
  const agents = await PrintAgent.find({ branchId: order.branchId, client: 'desktop', lastSeenAt: { $gte: new Date(Date.now() - ONLINE_MS).toISOString() } });
  const snapshot = JSON.parse(JSON.stringify(order)) as Record<string, unknown>;
  snapshot.receiptDate = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
  }).format(new Date(order.placedAt ?? order.createdAt ?? Date.now()));
  if (label) snapshot.dailyToken = `${order.dailyToken} ${label}`;

  const jobs = agents.flatMap((agent) =>
    agent.printers
      .filter((printer) => printer.present && printer.prints.includes('receipt'))
      .map((printer) => ({
        branchId: order.branchId,
        agentId: String(agent._id),
        printer: printer.systemName,
        kind: 'receipt' as const,
        orderId: String(order._id),
        orderKey: order.clientId || String(order._id),
        width: printer.width,
        copies: printer.copies,
        order: snapshot,
        header,
      }))
  );
  if (!jobs.length) return 0;
  const saved = await PrintJob.insertMany(jobs);
  jobIds.push(...saved.map((job) => String(job._id)));
  return saved.length;
}
