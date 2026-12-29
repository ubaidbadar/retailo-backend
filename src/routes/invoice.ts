import { Hono } from 'hono';
import lineTotal from '@shared/quantity';
import { runWithoutTenant } from '../middlewares/tenant_context';
import rateLimit from '../middlewares/rate_limit';
import Order from '../models/order';
import Restaurant from '../models/restaurant';

const escape = (text: unknown) => String(text ?? '').replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const number = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 2 });
const rs = (value: number) => `Rs ${number.format(value)}`;

const page = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escape(title)}</title>
<style>body{margin:0;background:#f4f5f7;color:#111827;font:16px/1.5 system-ui,sans-serif}main{max-width:34rem;margin:0 auto;padding:2rem 1rem}section{background:#fff;border-radius:.75rem;padding:1.25rem;margin-top:1rem}h1{font-size:1.4rem;margin:0}h2{font-size:1.2rem;margin:0}p{margin:.25rem 0;color:#4b5563}table{width:100%;border-collapse:collapse;margin-top:1rem;font-size:.9rem}th,td{padding:.5rem 0 .5rem .5rem;border-bottom:1px solid #e5e7eb;text-align:end;vertical-align:top}th:first-child,td:first-child{text-align:start;padding-inline-start:0}dl div{display:flex;justify-content:space-between}dd{margin:0}.total{font-weight:700;font-size:1.15rem;border-top:1px solid #e5e7eb;padding-top:.5rem;margin-top:.5rem}.bad{color:#b91c1c}</style></head>
<body><main>${body}</main></body></html>`;

/**
 * The page a receipt's QR code opens: one bill as it is saved now, to compare with the paper. The link is a long random
 * code; it shows no customer and gives no way into the app.
 */
const invoiceRouter = new Hono();

invoiceRouter.get('/v/:code', rateLimit({ scope: 'invoice-verification', limit: 30, windowMs: 60_000 }), async (c) => {
  c.header('Cache-Control', 'no-store');
  const code = c.req.param('code');
  const order = /^[A-Za-z0-9_-]{22}$/.test(code) ? await runWithoutTenant(() => Order.findOne({ verificationCode: code }).lean()) : null;
  const store = order ? await runWithoutTenant(() => Restaurant.findById(order.restaurantId).select({ name: 1 }).lean()) : null;
  if (!order || !store) return c.html(page('Bill not found', '<section><h1>Bill not found</h1><p>This link is not valid. Please ask the store.</p></section>'), 404);

  const cancelled = order.status === 'cancelled';
  const date = new Intl.DateTimeFormat('en-PK', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(order.placedAt ?? order.createdAt!));
  const row = (label: string, value: string, className = '') => `<div class="${className}"><dt>${label}</dt><dd>${value}</dd></div>`;
  const items = order.items
    .map((item) => `<tr><td>${escape(item.name)}${item.sizeName ? `<br><small>${escape(item.sizeName)}</small>` : ''}</td><td>${number.format(item.qty)} ${escape(item.unit ?? '')}</td><td>${number.format(item.price)}</td><td>${number.format(lineTotal(item))}</td></tr>`)
    .join('');
  return c.html(
    page(
      `Bill #${order.dailyToken}`,
      `<section><h1 class="${cancelled ? 'bad' : ''}">${cancelled ? 'This bill was cancelled' : 'Bill found'}</h1><p>This is the bill as the store has it now. Compare it with your receipt.</p></section>
      <section><h2>${escape(store.name)}</h2><p>Bill #${order.dailyToken} · ${escape(date)}</p><p>${cancelled ? 'Cancelled' : order.paymentStatus === 'paid' ? 'Paid' : 'On khata'}</p>
      <table><thead><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Amount</th></tr></thead><tbody>${items}</tbody></table>
      <dl>${row('Subtotal', rs(order.subtotal))}${order.discount ? row('Discount', `− ${rs(order.discount)}`) : ''}${order.tax ? row(`Tax (${order.taxRate}%)`, rs(order.tax)) : ''}${order.deliveryFee ? row('Delivery', rs(order.deliveryFee)) : ''}${row('Total', rs(order.total), 'total')}${order.returnedTotal ? row('Returned later', `− ${rs(order.returnedTotal)}`) : ''}</dl></section>`
    )
  );
});

export default invoiceRouter;
