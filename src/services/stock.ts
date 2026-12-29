import type { ClientSession } from 'mongoose';
import { roundQty, roundRate } from '@shared/quantity';
import MenuItem, { type IMenuItem, type IMenuSize } from '../models/menu_item';
import StockMove, { type IStockMove } from '../models/stock_move';
import httpError from '../utils/http_error';

/**
 * What one unit costs after `qty` more came in at `cost`. Stock at or below zero has nothing to average with, and a cost
 * nobody knows (0) never pulls a known one down.
 */
export function averageCost(stock: number, cost: number, qty: number, incoming: number): number {
  if (incoming <= 0) return cost;
  if (stock <= 0 || cost <= 0) return roundRate(incoming);
  return roundRate((stock * cost + qty * incoming) / (stock + qty));
}

/** The cost before `qty` came in at `incoming`, for a purchase entered by mistake. */
export function averageCostWithout(stock: number, cost: number, qty: number, incoming: number): number {
  const left = stock - qty;
  if (left <= 0) return cost;
  const back = (stock * cost - qty * incoming) / left;
  return back > 0 ? roundRate(back) : cost;
}

type MoveDetails = Pick<IStockMove, 'type' | 'dayKey'> & Partial<Pick<IStockMove, 'orderId' | 'line' | 'purchaseId' | 'ref' | 'note'>> & { byName?: string };

interface MoveStock extends MoveDetails {
  itemId: string;
  sizeId: string;
  /** + comes in, − goes out. */
  qty: number;
  /** Cost of one unit in this move; the product's own cost when not given. */
  cost?: number;
  /** The product's cost after the move, worked out from what it was. Left alone when not given. */
  nextCost?: (size: IMenuSize) => number;
  session: ClientSession;
}

/** Changes the stock of one size and writes its history line, in the caller's transaction. */
export default async function moveStock({ itemId, sizeId, qty, cost, nextCost, session, byName, ...details }: MoveStock) {
  const item = await MenuItem.findOne({ _id: itemId, 'sizes._id': sizeId }).session(session);
  const size = item?.sizes.find((entry) => String(entry._id) === sizeId);
  if (!item || !size) throw httpError(400, 'One of the products no longer exists');
  const unitCost = cost ?? size.cost;
  const stockAfter = roundQty(size.stock + qty);
  const costAfter = nextCost ? nextCost(size) : size.cost;
  await MenuItem.updateOne({ _id: itemId, 'sizes._id': sizeId }, { $set: { 'sizes.$.stock': stockAfter, 'sizes.$.cost': costAfter } }, { session });
  await StockMove.create([{ itemId, sizeId, name: item.name, sizeName: size.name || undefined, qty: roundQty(qty), cost: unitCost, stockAfter, by: byName ? { name: byName } : undefined, ...details }], { session });
  return { item: item as IMenuItem, size, stockAfter };
}
