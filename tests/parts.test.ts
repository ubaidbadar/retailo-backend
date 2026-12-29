import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { createHmac, createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { app } from '../index';
import Branch from '../src/models/branch';
import Order from '../src/models/order';
import WhatsAppConnection from '../src/models/whatsapp_connection';
import { runWithTenant } from '../src/middlewares/tenant_context';
import { encryptWhatsAppToken } from '../src/utils/whatsapp_crypto';
import { call, hire, ok, openStore, refused, signUp, startDatabase, stopDatabase, type Json, type Person } from './helpers';

// The parts kept from Restora, as this store uses them: sign-in, terminals, printing and WhatsApp.

const GOOGLE_CLIENT = 'web-client.apps.googleusercontent.com';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const SECRET = 'webhook-secret';
const sentToMeta: string[] = [];
let owner: Person;

beforeAll(async () => {
  process.env.GOOGLE_CLIENT_ID = GOOGLE_CLIENT;
  process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  process.env.WHATSAPP_APP_SECRET = SECRET;
  process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);
  const realFetch = globalThis.fetch;
  spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }] });
    if (url.includes('graph.facebook.com')) {
      sentToMeta.push(String(init?.body));
      return Response.json({ messages: [{ id: 'wamid.out' }] });
    }
    return realFetch(input, init);
  }) as typeof fetch);
  await startDatabase();
}, 60_000);
afterAll(stopDatabase);

const auth = (path: string, body: unknown) =>
  app.request(`/api/v1/auth${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' }, body: JSON.stringify(body) });

function google(email: string) {
  const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: 'RS256', kid: 'k', typ: 'JWT' })}.${b64({ iss: 'https://accounts.google.com', aud: GOOGLE_CLIENT, sub: randomUUID(), email, email_verified: true, name: email, iat: now, exp: now + 3600 })}`;
  const token = `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(privateKey).toString('base64url')}`;
  return auth('/sign-in/social', { provider: 'google', idToken: { token } });
}

describe('sign-in', () => {
  it('asks the first owner for the setup code', async () => {
    process.env.SETUP_CODE = 'blue-pipe-42';
    expect((await signUp('owner@store.test', 'Owner')).status).toBe(403);
    expect((await signUp('owner@store.test', 'Owner', { 'x-setup-code': 'blue-pipe-43' })).status).toBe(403);
    expect((await google('stranger@gmail.com')).status).not.toBe(200);
    expect((await signUp('early@store.test', 'Owner', { 'x-setup-code': 'blue-pipe-42' })).status).toBe(200);
    delete process.env.SETUP_CODE;
    // Start again without anyone, for the rest of the tests.
    const mongoose = (await import('mongoose')).default;
    await mongoose.connection.db!.collection('user').deleteMany({});
    owner = await openStore();
  });

  it('lets a Google account in only when its email was invited', async () => {
    expect((await google('stranger@gmail.com')).status).not.toBe(200);
    const roles = (await ok(owner, 'GET', '/roles')) as unknown as Json[];
    expect(roles.map((role) => role.key).sort()).toEqual(['manager', 'owner', 'salesman']);
    await ok(owner, 'POST', '/invitations', { channel: 'email', email: 'invited@gmail.com', roleIds: [roles.find((role) => role.key === 'manager')!._id] });
    const res = await google('invited@gmail.com');
    expect(res.status).toBe(200);
    const manager = { cookie: res.headers.get('set-cookie') ?? '', userId: '' };
    const [mine] = (await ok(manager, 'GET', '/my-invitations')) as unknown as Json[];
    await ok(manager, 'POST', `/my-invitations/${mine!._id}/accept`);
    expect((await ok(manager, 'GET', '/me')).workplace.roleNames).toEqual(['Manager']);
  });

  it('resets a forgotten password with a code', async () => {
    const printed: string[] = [];
    const log = spyOn(console, 'log').mockImplementation((...args) => void printed.push(args.join(' ')));
    await auth('/request-password-reset', { email: 'owner@store.test', redirectTo: '/reset-password' });
    await Bun.sleep(50);
    log.mockRestore();
    const code = /Subject: (\d{6})/.exec(printed.join('\n'))?.[1];
    expect((await auth('/email-otp/reset-password', { email: 'owner@store.test', otp: code, password: 'NewPassword456!' })).status).toBe(200);
    expect((await call(owner, 'GET', '/me')).status).toBe(401);
    const back = await auth('/sign-in/email', { email: 'owner@store.test', password: 'NewPassword456!' });
    expect(back.status).toBe(200);
    owner = { ...owner, cookie: back.headers.get('set-cookie') ?? '' };
  });
});

describe('a shared counter', () => {
  it('bills in the name of whoever unlocked it with their PIN, with their permissions', async () => {
    const salesman = await hire(owner, 'counter@store.test', 'Counter Ali', 'salesman');
    await ok(salesman, 'POST', '/me/pin', { pin: '2849' });
    const registered = await call(owner, 'POST', '/devices', { name: 'Counter', idleLockSeconds: 300 });
    const terminal = { cookie: `pos_device_token=${/pos_device_token=([^;]+)/.exec(registered.headers.get('set-cookie') ?? '')?.[1]}`, userId: '' };
    expect(((await (await call(terminal, 'GET', '/me')).json()) as Json).code).toBe('pos_locked');
    const person = ((await ok(terminal, 'GET', '/pos/people')) as unknown as Json[]).find((entry) => entry.name === 'Counter Ali')!;
    expect((await call(terminal, 'POST', '/pos/unlock', { membershipId: person.membershipId, pin: '1111' })).status).not.toBe(200);
    expect((await ok(terminal, 'POST', '/pos/unlock', { membershipId: person.membershipId, pin: '2849' })).me.user.name).toBe('Counter Ali');
    const bill = await ok(terminal, 'POST', '/orders', { items: [{ newItem: { name: 'Sold at the counter' }, qty: 1, price: 50 }] });
    expect(bill.takenBy).toBe('Counter Ali');
    await refused(403, terminal, 'GET', '/purchases');
    await ok(owner, 'POST', `/members/${person.membershipId}/suspend`);
    expect((await call(terminal, 'GET', '/orders')).status).toBe(401);
  });
});

describe('printing on the Windows app', () => {
  it('sends a receipt to the connected printer, with quantities in parts and the store on top', async () => {
    const agent = await ok(owner, 'POST', '/print-agents', { name: 'Counter PC', client: 'desktop' });
    const paired = await ok(null, 'POST', '/print-agent/pair', { code: agent.pairing.code, client: 'desktop', version: '1.0.0', printers: ['EPSON TM-T20'] });
    const bill = await ok(owner, 'POST', '/orders', { items: [{ newItem: { name: 'Hose', unit: 'ft' }, qty: 2.5, price: 40 }] });
    expect(await refused(409, owner, 'POST', '/print-jobs', { orderId: bill._id })).toContain('No printer');
    await ok(owner, 'PATCH', `/print-agents/${agent._id}/printers/${encodeURIComponent('EPSON TM-T20')}`, { label: 'Counter', prints: ['receipt'], width: 48, copies: 1 });
    const { queued, jobIds } = await ok(owner, 'POST', '/print-jobs', { orderId: bill._id });
    expect(queued).toBe(1);
    const link = (method: string, path: string, body?: unknown) =>
      app.request(`/api/v1/print-agent${path}`, { method, headers: { Authorization: `Bearer ${paired.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const [job] = (await (await link('GET', '/jobs')).json()) as Json[];
    expect(job).toMatchObject({ kind: 'receipt', width: 48, order: { dailyToken: bill.dailyToken, total: 100, items: [{ name: 'Hose', qty: 2.5, unit: 'ft', price: 40 }] }, header: { restaurant: 'Test Store', phone: '0300 1112223' } });
    await link('POST', `/jobs/${job!._id}`, { status: 'printed' });
    expect(await ok(owner, 'GET', `/print-jobs/status?ids=${jobIds.join(',')}`)).toEqual({ status: 'submitted' });
  });
});

describe('WhatsApp', () => {
  it('keeps messages for the inbox, answers nothing by itself and makes no bills', async () => {
    const restaurantId = (await ok(owner, 'GET', '/me')).workplace.restaurant._id as string;
    await runWithTenant(restaurantId, async () => {
      const branch = await Branch.findOne({});
      await WhatsAppConnection.create({ branchId: String(branch!._id), wabaId: 'waba', phoneNumberId: 'number-1', phoneNumberDisplay: '+923001111111', status: 'connected', accessTokenEncrypted: encryptWhatsAppToken('token') });
    });
    const before = await Order.countDocuments({});
    const send = (signedWith: string) => {
      const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { metadata: { phone_number_id: 'number-1' }, messages: [{ id: 'wamid.1', from: '923001234567', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'menu' } }] } }] }] });
      return app.request('/api/v1/webhooks/whatsapp', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': `sha256=${createHmac('sha256', signedWith).update(raw).digest('hex')}` }, body: raw });
    };
    expect((await send('wrong')).status).toBe(401);
    expect((await send(SECRET)).status).toBe(200);
    expect((await send(SECRET)).status).toBe(200);
    expect(sentToMeta).toHaveLength(0);
    expect(await Order.countDocuments({})).toBe(before);
    const [thread] = (await ok(owner, 'GET', '/whatsapp/conversations')) as unknown as Json[];
    expect(thread).toMatchObject({ phone: '03001234567', count: 1, unread: true, replyWindowOpen: true });
    await ok(owner, 'POST', `/whatsapp/conversations/${thread!.phone}/reply`, { phoneNumberId: 'number-1', text: 'Yes, we have it' });
    expect(sentToMeta).toHaveLength(1);
  });
});
