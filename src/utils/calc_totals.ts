import lineTotal from '@shared/quantity';

export interface LineItem {
  price: number;
  qty: number;
}

export interface Totals {
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
}

/** Tax is on the subtotal after the discount; the delivery fee is not taxed. Each line is rounded to whole rupees first. */
export default function calcTotals(items: LineItem[], discount: number, taxRate: number, deliveryFee = 0): Totals {
  const subtotal = items.reduce((sum, item) => sum + lineTotal(item), 0);
  const applied = Math.min(Math.max(0, Math.round(discount)), subtotal);
  const net = subtotal - applied;
  const tax = Math.round((net * taxRate) / 100);
  return { subtotal, discount: applied, tax, total: net + tax + Math.round(deliveryFee) };
}
