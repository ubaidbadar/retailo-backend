import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { app } from '../index';
import Order from '../src/models/order';
import StockMove from '../src/models/stock_move';
import MenuItem from '../src/models/menu_item';
import dayKey from '../src/utils/day_key';
import { runWithoutTenant } from '../src/middlewares/tenant_context';
import { call, hire, ok, openStore, person, refused, startDatabase, stopDatabase, type Json, type Person } from './helpers';

let owner: Person;
let salesman: Person;
let category: string;
const id = () => crypto.randomUUID();

beforeAll(async () => {
  await startDatabase();
  owner = await openStore();
  salesman = await hire(owner, 'salesman@store.test', 'Salman', 'salesman');
  category = (await ok(owner, 'POST', '/menu/categories', { name: 'Pipes' }))._id;
}, 60_000);
afterAll(stopDatabase);

async function product(name: string, size: Json = {}, more: Json = {}) {
  const item = await ok(owner, 'POST', '/menu/items', { categoryId: category, name, sizes: [{ price: 100, cost: 60, stock: 10, ...size }], ...more });
  return { itemId: item._id as string, sizeId: item.sizes[0]._id as string };
}
const sizeOf = async (itemId: string) => ((await ok(owner, 'GET', '/menu')).items as Json[]).find((item) => item._id === itemId)!.sizes[0] as Json;
const sell = (who: Person, items: Json[], more: Json = {}) => ok(who, 'POST', '/orders', { items, clientId: id(), ...more });
const customer = (name: string, phone: string) => ok(owner, 'POST', '/customers', { name, phone });

describe('who may join', () => {
  it('lets anyone sign up and open a store of their own, apart from every other store', async () => {
    const phone = '0301 5550001';
    const mine = await product('Only In The First Store');
    await customer('Shared Phone', phone);
    const sold = await sell(owner, [{ itemId: mine.itemId, qty: 1, price: 100 }]);

    const other = await person('second@store.test', 'Second Owner');
    expect((await call(other, 'GET', '/menu')).status).not.toBe(200);
    const opened = await ok(other, 'POST', '/onboarding', { name: 'Second Store', branchName: 'Main' });
    expect(opened.me.workplace.restaurant.name).toBe('Second Store');

    // Nothing of the first store shows, whichever way it is asked for.
    expect((await ok(other, 'GET', '/menu')).items).toEqual([]);
    expect(await ok(other, 'GET', '/orders')).toEqual([]);
    for (const path of ['/customers', '/suppliers', '/purchases', '/cash', '/orders/history', '/members', '/audit-log', '/khata']) {
      const res = await call(other, 'GET', path);
      expect(await res.text()).not.toMatch(/Only In The First Store|Shared Phone|owner@store\.test|sales@store\.test/);
    }
    expect((await call(other, 'GET', `/orders/${sold._id}`)).status).toBe(404);
    expect((await call(other, 'POST', `/orders/${sold._id}/cancel`, { reason: 'mistake' })).status).toBeGreaterThanOrEqual(400);
    expect((await call(other, 'PATCH', `/menu/items/${mine.itemId}`, { name: 'Taken' })).status).toBe(404);
    expect((await call(other, 'POST', '/orders', { items: [{ itemId: mine.itemId, qty: 1, price: 100 }] })).status).toBeGreaterThanOrEqual(400);
    // Naming the other store outright does not open it either.
    expect((await call(other, 'POST', '/me/workplace', { restaurantId: (await ok(owner, 'GET', '/me')).workplace.restaurant._id })).status).toBeGreaterThanOrEqual(400);

    // The same phone number and the first bill number are free in each store, and the first store is untouched.
    await ok(other, 'POST', '/customers', { name: 'Another', phone });
    const first = await ok(other, 'POST', '/orders', { items: [{ newItem: { name: 'Hinge' }, qty: 1, price: 50 }], clientId: id() });
    expect(first.dailyToken).toBe(1);
    expect(JSON.stringify(await ok(owner, 'GET', '/menu'))).not.toContain('Hinge');
    expect((await ok(owner, 'GET', `/orders/${sold._id}`)).status).toBe('completed');
  });

  it('lets one person have several stores and switch between them', async () => {
    const trader = await person('trader@store.test', 'Trader');
    const one = await ok(trader, 'POST', '/onboarding', { name: 'Paints', branchName: 'Main' });
    await ok(trader, 'POST', '/menu/categories', { name: 'In Paints' });
    await ok(trader, 'POST', '/onboarding', { name: 'Taps', branchName: 'Main' });
    expect((await ok(trader, 'GET', '/menu')).categories).toEqual([]);
    const me = await ok(trader, 'POST', '/me/workplace', { restaurantId: one.restaurantId });
    expect(me.workplace.restaurant.name).toBe('Paints');
    expect(me.restaurants.map((store: Json) => store.name).sort()).toEqual(['Paints', 'Taps']);
    expect((await ok(trader, 'GET', '/menu')).categories).toHaveLength(1);
  });

  it('numbers bills in one running count that a new day does not restart', async () => {
    const item = await product('Counted On');
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString();
    const bill = (placedAt: string) => ok(owner, 'POST', '/orders', { items: [{ itemId: item.itemId, qty: 1, price: 100 }], clientId: id(), placedAt });
    const before = await bill(day(2));
    const after = await bill(day(0));
    expect(before.dayKey).not.toBe(after.dayKey);
    expect(after.dailyToken).toBe(before.dailyToken + 1);
  });

  it('refuses a bill with an emptied price', async () => {
    const item = await product('Never Free');
    expect(await refused(400, owner, 'POST', '/orders', { items: [{ itemId: item.itemId, qty: 1, price: 0 }], clientId: id() })).toContain('Never Free');
  });

  it('takes money given beyond the bill off the old khata, and gives it back when the bill is cancelled', async () => {
    const item = await product('Paid Over');
    const debtor = await ok(owner, 'POST', '/customers', { name: 'Paid Over Customer', phone: '0301 5550077' });
    const balance = async () => (await ok(owner, 'GET', `/customers/${debtor._id}`)).khataBalance;
    const khata = async () => (await ok(owner, 'GET', '/cash')).khata.cash ?? 0;
    const bill = (paidNow: number) => ({ customerId: debtor._id, paymentStatus: 'khata', paidNow, items: [{ itemId: item.itemId, qty: 1, price: 100 }], clientId: id() });
    await ok(owner, 'POST', '/orders', bill(0));
    expect(await balance()).toBe(100);

    const received = await khata();
    const body = bill(500);
    const over = await ok(owner, 'POST', '/orders', body);
    expect(over).toMatchObject({ total: 100, paymentStatus: 'paid', khataPaid: 400 });
    expect(await balance()).toBe(-300);
    expect(await khata()).toBe(received + 400);
    // Sent twice (a dropped answer), it counts once.
    await ok(owner, 'POST', '/orders', body);
    expect(await balance()).toBe(-300);

    await ok(owner, 'POST', `/orders/${over._id}/cancel`, { reason: 'wrong_order' });
    expect(await balance()).toBe(100);
    expect(await khata()).toBe(received);
  });

  it('never deletes a customer who has bills or khata', async () => {
    const item = await product('Bought Once');
    const buyer = await ok(owner, 'POST', '/customers', { name: 'Paid In Full', phone: '0301 5550078' });
    await ok(owner, 'POST', '/orders', { customerId: buyer._id, items: [{ itemId: item.itemId, qty: 1, price: 100 }], clientId: id() });
    expect(await refused(400, owner, 'DELETE', `/customers/${buyer._id}`)).toContain('cannot be deleted');
    const mistake = await ok(owner, 'POST', '/customers', { name: 'Saved By Mistake', phone: '0301 5550079' });
    await ok(owner, 'DELETE', `/customers/${mistake._id}`);
  });

  it('never opens an invitation to someone who only typed the invited address', async () => {
    const roles = (await ok(owner, 'GET', '/roles')) as unknown as Json[];
    const invitation = await ok(owner, 'POST', '/invitations', { channel: 'email', email: 'manager@store.test', roleIds: [roles.find((role) => role.key === 'manager')!._id] });
    const pretender = await person('manager@store.test', 'Pretender');
    expect(await ok(pretender, 'GET', '/my-invitations')).toEqual([]);
    await refused(403, pretender, 'POST', `/my-invitations/${invitation._id}/accept`);
    // The link itself, which only the invited person was sent, works.
    await ok(pretender, 'POST', `/invitations/accept/${invitation.inviteUrl.split('/invite/')[1]}`);
  });

  it('has no restaurant parts left open', async () => {
    for (const path of ['/tables', '/reservations', '/guest-requests', '/menu/addon-groups']) expect((await call(owner, 'GET', path)).status).toBe(404);
    expect((await call(null, 'GET', '/public/t/anything')).status).toBe(401);
    expect((await call(owner, 'POST', '/restaurant/delete', { confirmName: 'Test Store' })).status).toBe(404);
    expect((await call(owner, 'POST', '/branches', { name: 'Two' })).status).toBe(404);
  });
});

describe('products', () => {
  it('shows costs only to people who may see them', async () => {
    const { itemId } = await product('Cost Test');
    expect((await sizeOf(itemId)).cost).toBe(60);
    const seen = ((await ok(salesman, 'GET', '/menu')).items as Json[]).find((item) => item._id === itemId)!;
    expect(seen.sizes[0]).not.toHaveProperty('cost');
    await sell(salesman, [{ itemId, qty: 1, price: 100 }]);
    const history = (await ok(salesman, 'GET', `/menu/items/${itemId}/history`)) as unknown as Json[];
    expect(history).toHaveLength(2);
    for (const move of history) expect(move).not.toHaveProperty('cost');
    const text = JSON.stringify([await ok(salesman, 'GET', '/orders'), await ok(salesman, 'GET', '/menu')]);
    expect(text).not.toContain('"cost"');
  });

  it('keeps stock and cost when a product is edited, and refuses to drop a size with stock', async () => {
    const item = await ok(owner, 'POST', '/menu/items', { categoryId: category, name: 'Elbow', sizes: [{ name: '1/2 inch', price: 40, cost: 20, stock: 50 }, { name: '1 inch', price: 70, cost: 40, stock: 0 }] });
    const [half, inch] = item.sizes as Json[];
    const edited = await ok(owner, 'PATCH', `/menu/items/${item._id}`, { name: 'PPR Elbow', sizes: [{ _id: half!._id, name: '1/2 inch', price: 45, stock: 999 }] });
    expect(edited.name).toBe('PPR Elbow');
    expect(edited.sizes).toHaveLength(1);
    expect(edited.sizes[0]).toMatchObject({ _id: half!._id, price: 45, stock: 50, cost: 20 });
    expect(await refused(400, owner, 'PATCH', `/menu/items/${item._id}`, { sizes: [{ name: 'Other', price: 1 }] })).toContain('still has 50 in stock');
    expect(inch).toBeTruthy();
  });

  it('imports a list, and leaves products it has as they are or takes their prices and new sizes', async () => {
    const list = (price: number, more: Json[] = []) => [
      { category: 'Imported Paints', name: 'Imported Enamel', brand: 'Rangeen', sizes: [{ code: '407', colour: 'Mango', pack: 'Gallon', price, stock: 5 }, ...more] },
      { category: 'imported paints', name: 'Imported Tape', unit: 'roll', sizes: [{ price: 40, barcode: 'IMP-1' }] },
    ];
    expect(await ok(owner, 'POST', '/menu/bulk', { items: list(3600) })).toEqual({ added: 2, updated: 0, unchanged: 0, skipped: [] });
    const menu = await ok(owner, 'GET', '/menu');
    const made = (menu.categories as Json[]).filter((entry) => entry.name.toLowerCase() === 'imported paints');
    expect(made).toHaveLength(1);
    const enamel = async () => ((await ok(owner, 'GET', '/menu')).items as Json[]).find((item) => item.name === 'Imported Enamel')!;
    expect((await enamel()).categoryId).toBe(made[0]!._id);

    expect(await ok(owner, 'POST', '/menu/bulk', { items: list(3900) })).toMatchObject({ added: 0, unchanged: 2 });
    expect((await enamel()).sizes[0]).toMatchObject({ price: 3600, stock: 5 });

    const more = [{ code: '405', colour: 'Sky', pack: 'Gallon', price: 3700, stock: 2 }];
    expect(await ok(owner, 'POST', '/menu/bulk', { items: list(3900, more), onExisting: 'update' })).toMatchObject({ added: 0, updated: 1, unchanged: 1, skipped: [] });
    expect((await enamel()).sizes).toMatchObject([{ price: 3900, stock: 5 }, { name: '405 Sky · Gallon', price: 3700, stock: 2 }]);

    // One that cannot be saved does not stop the others.
    const mixed = [{ category: 'Imported Paints', name: 'Same Barcode', sizes: [{ price: 1, barcode: 'IMP-1' }] }, { category: 'Imported Paints', name: 'Fine', sizes: [{ price: 1 }] }];
    expect(await ok(owner, 'POST', '/menu/bulk', { items: mixed })).toMatchObject({ added: 1, skipped: [{ name: 'Same Barcode', reason: '"Imported Tape" already has this barcode' }] });
    expect((await call(salesman, 'POST', '/menu/bulk', { items: mixed })).status).toBe(403);
  });

  it('refuses the same barcode twice and says which product has it', async () => {
    await product('Scanned', { barcode: '8961234' });
    expect(await refused(409, owner, 'POST', '/menu/items', { categoryId: category, name: 'Other', sizes: [{ price: 1, barcode: '8961234' }] })).toContain('Scanned');
  });

  it('keeps stock for each code and size, and lets two companies use the same code', async () => {
    const paint = async (brand: string, codes: [string, string][]) =>
      ok(owner, 'POST', '/menu/items', { categoryId: category, name: 'Plastic Emulsion', brand, sizes: codes.flatMap(([code, colour]) => ['Small', 'Large'].map((pack) => ({ code, colour, pack, price: pack === 'Large' ? 4200 : 1150, cost: 100, stock: 2 }))) });
    const sunrise = await paint('Sunrise', [['401', 'Off White'], ['407', 'Mango Yellow']]);
    const berger = await paint('Berger', [['407', 'Sea Green']]);
    const row = async (item: Json, name: string) => ((await ok(owner, 'GET', '/menu')).items as Json[]).find((entry) => entry._id === item._id)!.sizes.find((size: Json) => size.name === name) as Json;
    const large = await row(sunrise, '407 Mango Yellow · Large');
    expect(large).toMatchObject({ code: '407', colour: 'Mango Yellow', pack: 'Large', stock: 2 });

    const bill = await sell(salesman, [{ itemId: sunrise._id, sizeId: large._id, qty: 1, price: 4200 }]);
    expect(bill.items[0]).toMatchObject({ name: 'Sunrise Plastic Emulsion', sizeName: '407 Mango Yellow · Large' });
    expect((await row(sunrise, '407 Mango Yellow · Large')).stock).toBe(1);
    expect((await row(sunrise, '407 Mango Yellow · Small')).stock).toBe(2);
    expect((await row(berger, '407 Sea Green · Large')).stock).toBe(2);

    // One code is one colour within a product.
    const twice = [{ code: '1', colour: 'Red', pack: 'Small', price: 5 }, { code: '1', colour: 'Blue', pack: 'Small', price: 5 }];
    expect((await call(owner, 'POST', '/menu/items', { categoryId: category, name: 'Two Colours', sizes: twice })).status).toBe(400);

    // An app from before codes sends only names back: nothing is lost. A new name written by it wins.
    const old = (sunrise.sizes as Json[]).map(({ _id, name, price }) => ({ _id, name, price }));
    await ok(owner, 'PATCH', `/menu/items/${sunrise._id}`, { sizes: old });
    expect(await row(sunrise, '407 Mango Yellow · Large')).toMatchObject({ code: '407', pack: 'Large', stock: 1 });
    await ok(owner, 'PATCH', `/menu/items/${sunrise._id}`, { sizes: old.map((size, index) => (index ? size : { ...size, name: 'Special' })) });
    expect((await row(sunrise, 'Special')).code).toBeUndefined();

    // Typed in while billing: with the company it is that company's, without it nobody's shelf is guessed.
    const typed = (name: string) => sell(owner, [{ newItem: { name, sizeName: '407 Sea Green · Large' }, qty: 1, price: 4200 }]);
    expect((await typed('berger plastic emulsion')).items[0].itemId).toBe(berger._id);
    await ok(owner, 'POST', '/menu/items', { categoryId: category, name: 'Plastic Emulsion', brand: 'Brighto', sizes: [{ name: '407 Sea Green · Large', price: 1 }] });
    const unknown = (await typed('Plastic Emulsion')).items[0].itemId;
    expect([sunrise._id, berger._id]).not.toContain(unknown);
    expect((await typed('Plastic Emulsion')).items[0].itemId).toBe(unknown);
    expect((await row(berger, '407 Sea Green · Large')).stock).toBe(1);
  });

  it('takes a whole colour card in one product', async () => {
    const sizes = Array.from({ length: 36 }, (_, index) => ['Small', 'Medium', 'Large'].map((pack) => ({ code: String(401 + index), pack, price: 10 }))).flat();
    const card = await ok(owner, 'POST', '/menu/items', { categoryId: category, name: 'Card', sizes });
    expect(card.sizes).toHaveLength(108);
    expect(card.sizes[0].name).toBe('401 · Small');
    await ok(owner, 'PATCH', `/menu/items/${card._id}`, { sizes: card.sizes.map((size: Json) => ({ ...size, stock: undefined, price: 12 })) });
    const log = await ok(owner, 'GET', '/audit?action=menu_item.updated');
    expect(JSON.stringify(log)).toContain('and 98 more');
  });

  it('keeps the filters of a category and what a product says for them', async () => {
    const filters = [{ key: 'company', label: 'Company', on: true }, { key: 'colour', label: 'Colour', on: false }, { key: 'size', label: 'Watt', on: true }, { key: 'xholder', label: 'Holder', on: true }];
    const bulbs = await ok(owner, 'POST', '/menu/categories', { name: 'LED bulbs', filters });
    expect(bulbs.filters).toEqual(filters);
    const saved = async () => ((await ok(owner, 'GET', '/menu')).categories as Json[]).find((entry) => entry._id === bulbs._id)!;
    // An app from before filters sends only the name: they stay.
    await ok(owner, 'PATCH', `/menu/categories/${bulbs._id}`, { name: 'Bulbs' });
    expect(await saved()).toMatchObject({ name: 'Bulbs', filters });
    for (const bad of [[{ key: 'size', label: 'Watt', on: true }, { key: 'xa', label: 'watt', on: true }], [{ key: 'size', label: ' ', on: true }], [{ key: '$bad', label: 'A', on: true }]])
      expect((await call(owner, 'PATCH', `/menu/categories/${bulbs._id}`, { filters: bad })).status).toBe(400);

    const bulb = await ok(owner, 'POST', '/menu/items', { categoryId: bulbs._id, name: 'LED Bulb', sizes: [{ name: '12W', price: 480 }], details: [{ key: 'xholder', value: ' Pin ' }, { key: 'xother', value: '' }] });
    expect(bulb.details).toEqual([{ key: 'xholder', value: 'Pin' }]);
    expect((await ok(owner, 'PATCH', `/menu/items/${bulb._id}`, { name: 'LED Bulb 2' })).details).toEqual([{ key: 'xholder', value: 'Pin' }]);
    expect((await ok(owner, 'PATCH', `/menu/items/${bulb._id}`, { details: [] })).details).toBeUndefined();
  });

  it('takes a product with a history off sale instead of deleting it', async () => {
    const sold = await product('Has history');
    expect(await ok(owner, 'DELETE', `/menu/items/${sold.itemId}`)).toEqual({ hidden: true });
    const unused = await product('No history', { stock: 0 });
    expect(await ok(owner, 'DELETE', `/menu/items/${unused.itemId}`)).toEqual({ hidden: false });
    expect(await refused(400, salesman, 'POST', '/orders', { items: [{ ...sold, qty: 1 }] })).toContain('not sold any more');
  });

  it('answers only what changed since the last look', async () => {
    const first = await product('Old one');
    await runWithoutTenant(() => MenuItem.collection.updateMany({}, { $set: { updatedAt: new Date(Date.now() - 3_600_000) } }));
    const { now } = await ok(owner, 'GET', '/menu');
    await sell(owner, [{ ...first, qty: 1 }]);
    const { items } = await ok(owner, 'GET', `/menu?since=${encodeURIComponent(now)}`);
    expect(items.map((item: Json) => item._id)).toEqual([first.itemId]);
  });

  it('counts the shelf', async () => {
    const { itemId, sizeId } = await product('Counted');
    await refused(403, salesman, 'POST', '/menu/stock/count', { counts: [{ itemId, sizeId, counted: 7 }] });
    expect((await ok(owner, 'POST', '/menu/stock/count', { counts: [{ itemId, sizeId, counted: 7 }], note: 'Two broken' })).changed).toBe(1);
    expect((await sizeOf(itemId)).stock).toBe(7);
    expect(((await ok(owner, 'GET', `/menu/items/${itemId}/history`)) as unknown as Json[])[0]).toMatchObject({ type: 'count', qty: -3, stockAfter: 7 });
  });
});

describe('bills', () => {
  it('takes the stock down, numbers bills one after another and is finished at once', async () => {
    const item = await product('Tap');
    const a = await sell(salesman, [{ ...item, qty: 3, price: 100 }]);
    const b = await sell(salesman, [{ ...item, qty: 1, price: 100 }]);
    expect(a).toMatchObject({ total: 300, status: 'completed', paymentStatus: 'paid', paymentMethod: 'cash' });
    expect(b.dailyToken).toBe(a.dailyToken + 1);
    expect((await sizeOf(item.itemId)).stock).toBe(6);
  });

  it('sells measured goods in parts, and pieces only whole', async () => {
    const wire = await product('Wire', { price: 35.5, cost: 20, stock: 100 }, { unit: 'ft' });
    const bill = await sell(salesman, [{ ...wire, qty: 2.5, price: 35.5 }, { ...wire, qty: 0.1, price: 35.5 }]);
    expect(bill.subtotal).toBe(89 + 4); // 88.75 and 3.55, each line to whole rupees
    expect((await sizeOf(wire.itemId)).stock).toBe(97.4);
    expect(await refused(400, salesman, 'POST', '/orders', { items: [{ ...(await product('Tap 2')), qty: 1.5 }] })).toContain('whole numbers');
  });

  it('saves a bill once however many times it is sent, even at the same moment', async () => {
    const item = await product('Retry');
    const body = { items: [{ ...item, qty: 2, price: 100 }], clientId: id() };
    const answers = await Promise.all([1, 2, 3, 4].map(() => ok(salesman, 'POST', '/orders', body)));
    expect(new Set(answers.map((bill) => bill._id)).size).toBe(1);
    expect((await sizeOf(item.itemId)).stock).toBe(8);
  });

  it('keeps the stock right when many counters sell the same product together', async () => {
    const item = await product('Busy', { stock: 100 });
    const bills = await Promise.all(Array.from({ length: 12 }, () => sell(salesman, [{ ...item, qty: 5, price: 100 }])));
    expect((await sizeOf(item.itemId)).stock).toBe(40);
    const numbers = bills.map((bill) => bill.dailyToken as number).sort((a, b) => a - b);
    expect(new Set(numbers).size).toBe(12);
    expect(numbers.at(-1)! - numbers[0]!).toBe(11);
  }, 30_000);

  it('sells what the count says is not there, and shows it below zero', async () => {
    const item = await product('Not counted', { stock: 1 });
    await sell(salesman, [{ ...item, qty: 3, price: 100 }]);
    expect((await sizeOf(item.itemId)).stock).toBe(-2);
  });

  it('saves nothing at all when one line is wrong', async () => {
    const item = await product('All or nothing');
    const before = await Order.countDocuments({});
    await refused(400, owner, 'POST', '/orders', { items: [{ ...item, qty: 1 }, { itemId: 'ffffffffffffffffffffffff', qty: 1 }] });
    expect(await Order.countDocuments({})).toBe(before);
    expect((await sizeOf(item.itemId)).stock).toBe(10);
  });

  it('lets only the right people change prices and give discounts', async () => {
    const item = await product('Bargain');
    expect(await refused(409, salesman, 'POST', '/orders', { items: [{ ...item, qty: 1, price: 80 }] })).toContain('is now Rs 100');
    await refused(403, salesman, 'POST', '/orders', { items: [{ ...item, qty: 1, price: 100 }], discount: 10 });
    const bill = await sell(owner, [{ ...item, qty: 1, price: 80 }], { discount: 10 });
    expect(bill).toMatchObject({ subtotal: 80, discount: 10, total: 70 });
    expect(bill.items[0]).toMatchObject({ price: 80, menuPrice: 100, priceOverridden: true });
    await ok(owner, 'PATCH', '/settings', { orderActions: { customPrices: false } });
    await refused(409, owner, 'POST', '/orders', { items: [{ ...item, qty: 1, price: 80 }] });
    await ok(owner, 'PATCH', '/settings', { orderActions: { customPrices: true } });
  });

  it('keeps the price a customer was charged offline, though it changed before the bill arrived', async () => {
    const item = await product('Price moved');
    const placedAt = new Date(Date.now() - 3_600_000).toISOString();
    await ok(owner, 'PATCH', `/menu/items/${item.itemId}`, { sizes: [{ _id: item.sizeId, price: 130 }] });
    const bill = await sell(salesman, [{ ...item, qty: 2, price: 100 }], { placedAt });
    expect(bill.total).toBe(200);
    expect(bill.items[0].priceOverridden).toBe(false);
    // The old price does not work for a bill made now, nor any other price for the old one.
    await refused(409, salesman, 'POST', '/orders', { items: [{ ...item, qty: 1, price: 100 }], placedAt: new Date().toISOString() });
    await refused(409, salesman, 'POST', '/orders', { items: [{ ...item, qty: 1, price: 90 }], placedAt });
  });

  it('puts all or part of a bill on khata', async () => {
    const item = await product('Khata item');
    const buyer = await customer('Kashif', '0300 5550001');
    const part = await sell(salesman, [{ ...item, qty: 5, price: 100 }], { customerId: buyer._id, paymentStatus: 'khata', paidNow: 200 });
    expect(part.payments).toEqual([{ method: 'cash', amount: 200 }, { method: 'khata', amount: 300 }]);
    await sell(salesman, [{ ...item, qty: 1, price: 100 }], { customerId: buyer._id, paymentStatus: 'khata' });
    expect((await ok(owner, 'GET', `/customers/${buyer._id}`)).khataBalance).toBe(400);
    const full = await sell(salesman, [{ ...item, qty: 1, price: 100 }], { customerId: buyer._id, paymentStatus: 'khata', paidNow: 500 });
    // Rs 100 pays this bill; the other Rs 400 clears what they owed.
    expect(full).toMatchObject({ paymentStatus: 'paid', khataPaid: 400 });
    expect((await ok(owner, 'GET', `/customers/${buyer._id}`)).khataBalance).toBe(0);
    await refused(400, salesman, 'POST', '/orders', { items: [{ ...item, qty: 1 }], paymentStatus: 'khata' });
    // A bill's khata line is undone by cancelling the bill, never on its own.
    const lines = (await ok(owner, 'GET', `/customers/${buyer._id}/khata`)) as unknown as Json[];
    await refused(400, owner, 'POST', `/customers/${buyer._id}/khata/${lines.find((line) => line.type === 'order')!._id}/reverse`);
  });
});

describe('quick add', () => {
  it('saves a product typed in while billing, with the bill, once', async () => {
    const newItem = { name: 'Flexible Pipe', sizeName: '24 inch', unit: 'pc' };
    const first = await sell(salesman, [{ newItem, qty: 2, price: 350 }]);
    expect(first).toMatchObject({ total: 700 });
    // Another offline counter typed the same thing.
    const again = await sell(salesman, [{ newItem: { ...newItem, name: 'flexible pipe' }, qty: 1, price: 360 }], { placedAt: new Date(Date.now() - 600_000).toISOString() });
    expect(again.items[0]).toMatchObject({ itemId: first.items[0].itemId, price: 360, menuPrice: 350, priceOverridden: true });
    expect(await sizeOf(first.items[0].itemId)).toMatchObject({ price: 350, cost: 0, stock: -3, name: '24 inch' });
    // Online, retyping a known product is no way around its price.
    await refused(409, salesman, 'POST', '/orders', { items: [{ newItem, qty: 1, price: 10 }] });
    const log = ((await ok(owner, 'GET', '/audit?action=menu_item.quick_added')) as unknown as Json[]).filter((entry) => entry.target.label.startsWith('Flexible Pipe'));
    expect(log).toHaveLength(1);
    expect(log[0]!.actor.name).toBe('Salman');
  });

  it('needs a price, and the permission', async () => {
    await refused(400, salesman, 'POST', '/orders', { items: [{ newItem: { name: 'No price' }, qty: 1 }] });
    const roles = (await ok(owner, 'GET', '/roles')) as unknown as Json[];
    const role = roles.find((entry) => entry.key === 'salesman')!;
    await ok(owner, 'PATCH', `/roles/${role._id}`, { permissions: role.permissions.filter((permission: string) => permission !== 'menu:quick_add') });
    await refused(403, salesman, 'POST', '/orders', { items: [{ newItem: { name: 'Not allowed' }, qty: 1, price: 5 }] });
    await ok(owner, 'POST', `/roles/${role._id}/reset`);
  });
});

describe('returns and cancelling', () => {
  it('gives back only the share of a discounted bill, down to the last rupee', async () => {
    const item = await product('Returned', { price: 333, stock: 10 });
    const bill = await sell(owner, [{ ...item, qty: 3, price: 333 }], { discount: 100 });
    expect(bill.total).toBe(899);
    await refused(403, salesman, 'POST', `/orders/${bill._id}/return`, { items: [{ line: 0, qty: 1 }], method: 'cash' });
    const one = await ok(owner, 'POST', `/orders/${bill._id}/return`, { items: [{ line: 0, qty: 1 }], method: 'cash' });
    expect(one.returnedTotal).toBe(300);
    expect(await refused(400, owner, 'POST', `/orders/${bill._id}/return`, { items: [{ line: 0, qty: 3 }], method: 'cash' })).toContain('Only 2');
    const clientId = id();
    await ok(owner, 'POST', `/orders/${bill._id}/return`, { items: [{ line: 0, qty: 2 }], method: 'cash', clientId });
    const all = await ok(owner, 'POST', `/orders/${bill._id}/return`, { items: [{ line: 0, qty: 2 }], method: 'cash', clientId });
    expect(all.returnedTotal).toBe(899);
    expect(all.returns).toHaveLength(2);
    expect((await sizeOf(item.itemId)).stock).toBe(10);
  });

  it('takes a return off the khata, and leaves broken goods off the shelf', async () => {
    const item = await product('Broken');
    const buyer = await customer('Rashid', '0300 5550002');
    const bill = await sell(owner, [{ ...item, qty: 4, price: 100 }], { customerId: buyer._id, paymentStatus: 'khata' });
    await ok(owner, 'POST', `/orders/${bill._id}/return`, { items: [{ line: 0, qty: 1 }], method: 'khata', restock: false });
    expect(await ok(owner, 'GET', `/customers/${buyer._id}`)).toMatchObject({ khataBalance: 300, totalSpent: 300 });
    expect((await sizeOf(item.itemId)).stock).toBe(6);
    await refused(400, owner, 'POST', `/orders/${bill._id}/cancel`, { reason: 'wrong_order' });
  });

  it("undoes today's bill completely, and only today's", async () => {
    const item = await product('Cancelled');
    const buyer = await customer('Tariq', '0300 5550003');
    const bill = await sell(owner, [{ ...item, qty: 4, price: 100 }], { customerId: buyer._id, paymentStatus: 'khata', paidNow: 100 });
    await refused(403, salesman, 'POST', `/orders/${bill._id}/cancel`, { reason: 'wrong_order' });
    const [first, second] = await Promise.all([call(owner, 'POST', `/orders/${bill._id}/cancel`, { reason: 'wrong_order' }), call(owner, 'POST', `/orders/${bill._id}/cancel`, { reason: 'wrong_order' })]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect(await sizeOf(item.itemId)).toMatchObject({ stock: 10, cost: 60 });
    expect(await ok(owner, 'GET', `/customers/${buyer._id}`)).toMatchObject({ khataBalance: 0, totalSpent: 0, orderCount: 0 });
    const old = await sell(owner, [{ ...item, qty: 1, price: 100 }]);
    await Order.updateOne({ _id: old._id }, { $set: { dayKey: '2026-01-01' } });
    expect(await refused(400, owner, 'POST', `/orders/${old._id}/cancel`, {})).toContain('made today');
  });
});

describe('purchases and suppliers', () => {
  it('puts goods on the shelf at their real cost and what is unpaid on the supplier', async () => {
    const item = await product('Bought', { cost: 60, stock: 10 });
    const supplier = await ok(owner, 'POST', '/suppliers', { name: 'Lahore Traders', phone: '0300 1', openingBalance: 500 });
    await refused(403, salesman, 'GET', '/purchases');
    const clientId = id();
    const body = { supplierId: supplier._id, items: [{ ...item, qty: 10, cost: 80, price: 120 }], extra: 100, discount: 0, paid: 300, clientId };
    const bought = await ok(owner, 'POST', '/purchases', body);
    expect(bought).toMatchObject({ subtotal: 800, total: 900, paid: 300 });
    expect((await ok(owner, 'POST', '/purchases', body))._id).toBe(bought._id);
    // 10 at 60 and 10 at 90 (80 and its share of the carriage).
    expect(await sizeOf(item.itemId)).toMatchObject({ stock: 20, cost: 75, price: 120 });
    const khata = await ok(owner, 'GET', `/suppliers/${supplier._id}`);
    expect(khata.balance).toBe(500 + 900 - 300);
    expect(khata.entries.map((entry: Json) => entry.balanceAfter)).toEqual([1100, 1400, 500]);
    await refused(400, owner, 'POST', '/purchases', { supplierId: supplier._id, items: [{ ...item, qty: 1, cost: 10 }], paid: 50 });

    await ok(owner, 'POST', `/purchases/${bought._id}/cancel`);
    expect(await sizeOf(item.itemId)).toMatchObject({ stock: 10, cost: 60 });
    // The 300 already paid stays with them.
    expect((await ok(owner, 'GET', `/suppliers/${supplier._id}`)).balance).toBe(200);
    await refused(409, owner, 'POST', `/purchases/${bought._id}/cancel`);
    await ok(owner, 'POST', `/suppliers/${supplier._id}/khata`, { type: 'payment', amount: 200, method: 'bank' });
    expect((await ok(owner, 'GET', `/suppliers/${supplier._id}`)).balance).toBe(0);
  });
});

describe('the numbers', () => {
  it('adds up: sales, profit, khata and the drawer', async () => {
    // A clean day: everything before this belongs to another one.
    await runWithoutTenant(async () => {
      const mongoose = (await import('mongoose')).default;
      for (const name of ['orders', 'stockmoves', 'khataentries', 'supplierentries', 'cashentries']) {
        await mongoose.connection.collection(name).updateMany({ dayKey: { $exists: true } }, { $set: { dayKey: '2026-01-01' } });
      }
      await mongoose.connection.collection('orders').updateMany({ 'returns.0': { $exists: true } }, { $set: { 'returns.$[].dayKey': '2026-01-01' } });
    });
    const day = dayKey();
    const before = (await ok(owner, 'GET', '/cash')).drawer.closing as number;

    const item = await product('Numbers', { price: 100, cost: 60, stock: 100 });
    const uncosted = await product('No cost', { price: 50, cost: 0, stock: 5 });
    const buyer = await customer('Naveed', '0300 5550009');
    await sell(salesman, [{ ...item, qty: 10, price: 100 }]);
    const mixed = await sell(owner, [{ ...item, qty: 5, price: 100 }, { ...uncosted, qty: 1, price: 50 }], { customerId: buyer._id, paymentStatus: 'khata', paidNow: 150 });
    await sell(owner, [{ ...item, qty: 1, price: 100 }], { paymentMethod: 'bank' });
    const wrong = await sell(owner, [{ ...item, qty: 7, price: 100 }]);
    await ok(owner, 'POST', `/orders/${wrong._id}/cancel`, { reason: 'duplicate' });
    await ok(owner, 'POST', `/orders/${mixed._id}/return`, { items: [{ line: 0, qty: 1 }], method: 'cash' });
    const paid = await ok(salesman, 'POST', `/customers/${buyer._id}/khata`, { type: 'payment', amount: 300, method: 'cash' });
    expect(paid.balanceAfter).toBe(100);
    const extra = await ok(salesman, 'POST', `/customers/${buyer._id}/khata`, { type: 'payment', amount: 50, method: 'cash' });
    await ok(owner, 'POST', `/customers/${buyer._id}/khata/${extra._id}/reverse`);
    await ok(owner, 'POST', '/cash', { type: 'expense', amount: 90, note: 'Tea' });
    await ok(owner, 'POST', '/cash', { type: 'out', amount: 500, note: 'Owner took home' });
    const slip = await ok(owner, 'POST', '/cash', { type: 'expense', amount: 1000, note: 'Typed wrong' });
    await ok(owner, 'DELETE', `/cash/${slip._id}`);

    const { stats, top } = await ok(owner, 'GET', `/dashboard?from=${day}&to=${day}`);
    // 1000 + 550 + 100 billed, 100 came back.
    expect(stats).toMatchObject({ sales: 1550, returned: 100, orderCount: 3, cancelledCount: 1, cash: 1150, digital: 100, onKhata: 400, khataReceived: 300 });
    // 15 of "Numbers" stayed sold, at 60 each.
    expect(stats.profit).toEqual({ goodsCost: 900, gross: 650, expenses: 90, net: 560, uncosted: 1 });
    const menu = (await ok(owner, 'GET', '/menu')).items as Json[];
    const live = menu.filter((entry) => !entry.hidden);
    expect(stats.uncosted).toBe(live.filter((entry) => entry.sizes.some((size: Json) => !size.cost)).length);
    expect(stats.lowStock).toBe(live.filter((entry) => entry.sizes.every((size: Json) => size.stock <= 0)).length);
    expect(top[0]).toMatchObject({ name: 'Numbers', qty: 15, sales: 1500 });

    const cash = await ok(owner, 'GET', '/cash');
    // In: 1000 + 150 bills, 300 khata. Out: 100 return, 90 tea, 500 taken.
    expect(cash.net).toMatchObject({ cash: 760, bank: 100 });
    expect(cash.drawer).toEqual({ opening: before, closing: before + 760 });
    expect(cash.entries).toHaveLength(2);
    await refused(403, salesman, 'GET', '/cash');
    await refused(403, salesman, 'GET', '/dashboard');
  });

  it('finds bills by number, customer and product, and counts them', async () => {
    const day = dayKey();
    const all = await ok(owner, 'GET', `/orders/history?from=${day}&to=${day}`);
    expect(all.summary).toMatchObject({ count: 4, sales: 1550, returned: 1, byStatus: { completed: 3, cancelled: 1 }, byPayment: { paid: 2, khata: 1 } });
    expect((await ok(owner, 'GET', `/orders/history?from=${day}&to=${day}&payment=khata`)).orders).toHaveLength(1);
    expect((await ok(owner, 'GET', `/orders/history?from=${day}&to=${day}&returned=1`)).orders).toHaveLength(1);
    expect((await ok(owner, 'GET', `/orders/history?from=${day}&to=${day}&q=no%20cost`)).orders).toHaveLength(1);
    expect((await ok(owner, 'GET', `/orders/history?from=${day}&to=${day}&q=Naveed`)).orders).toHaveLength(1);
    const number = all.orders[0].dailyToken;
    expect((await ok(owner, 'GET', `/orders/history?from=${day}&to=${day}&q=${number}`)).orders[0].dailyToken).toBe(number);
  });
});

describe('the stock history', () => {
  it('always adds up to the stock on the shelf', async () => {
    const items = await runWithoutTenant(() => MenuItem.find({}));
    const sums = new Map((await runWithoutTenant(() => StockMove.aggregate<{ _id: string; qty: number }>([{ $group: { _id: '$sizeId', qty: { $sum: '$qty' } } }]))).map((row) => [row._id, row.qty]));
    expect(items.length).toBeGreaterThan(20);
    for (const item of items) for (const size of item.sizes) expect(Math.abs((sums.get(String(size._id)) ?? 0) - size.stock)).toBeLessThan(0.0005);
  });
});

describe('the receipt’s QR page', () => {
  it('shows the bill to anyone with its code, and nothing about the customer', async () => {
    const buyer = await customer('Secret Person', '0300 5559999');
    const bill = await sell(owner, [{ ...(await product('<b>Shown</b>')), qty: 1, price: 100 }], { customerId: buyer._id });
    const page = await (await app.request(`/v/${bill.verificationCode}`)).text();
    expect(page).toContain(`Bill #${bill.dailyToken}`);
    expect(page).toContain('&#60;b&#62;Shown');
    expect(page).not.toContain('Secret');
    expect(page).not.toContain('555');
    expect((await app.request('/v/aaaaaaaaaaaaaaaaaaaaaa')).status).toBe(404);
  });
});
