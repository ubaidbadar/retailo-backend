import { expect } from 'bun:test';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { app } from '../index';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = Record<string, any>;

let server: MongoMemoryReplSet;

/** A real one-server replica set, as the store runs it: bills need transactions. */
export async function startDatabase() {
  server = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(server.getUri('store'));
}

export async function stopDatabase() {
  await mongoose.disconnect();
  await server?.stop();
}

export interface Person {
  cookie: string;
  userId: string;
}

export async function signUp(email: string, name: string, headers: Record<string, string> = {}) {
  return app.request('/api/v1/auth/sign-up/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ email, name, password: 'StrongPassword123!' }),
  });
}

export async function person(email: string, name: string, headers: Record<string, string> = {}): Promise<Person> {
  const res = await signUp(email, name, headers);
  expect(res.status).toBe(200);
  return { cookie: res.headers.get('set-cookie') ?? '', userId: ((await res.json()) as Json).user.id };
}

export function call(who: Person | null, method: string, path: string, body?: unknown) {
  return app.request(`/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(who && { Cookie: who.cookie }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Calls and expects success; answers the JSON. */
export async function ok(who: Person | null, method: string, path: string, body?: unknown): Promise<Json> {
  const res = await call(who, method, path, body);
  const text = await res.text();
  if (res.status >= 300) throw new Error(`${method} ${path} answered ${res.status}: ${text}`);
  return text ? (JSON.parse(text) as Json) : {};
}

/** Calls and expects it to be refused with this status; answers the message. */
export async function refused(status: number, who: Person | null, method: string, path: string, body?: unknown): Promise<string> {
  const res = await call(who, method, path, body);
  const json = (await res.json()) as Json;
  if (res.status !== status) throw new Error(`${method} ${path} answered ${res.status}, not ${status}: ${JSON.stringify(json)}`);
  return json.message as string;
}

/** The store's owner, on a store that is set up. */
export async function openStore() {
  const owner = await person('owner@store.test', 'Owner');
  await ok(owner, 'POST', '/onboarding', { name: 'Test Store', branchName: 'Main', phone: '0300 1112223' });
  return owner;
}

/** Someone invited with a role, who has joined. */
export async function hire(owner: Person, email: string, name: string, roleKey: string) {
  const roles = (await ok(owner, 'GET', '/roles')) as unknown as Json[];
  const invitation = await ok(owner, 'POST', '/invitations', { channel: 'email', email, roleIds: [roles.find((role) => role.key === roleKey)!._id], branchScope: 'all' });
  const token = invitation.inviteUrl.split('/invite/')[1] as string;
  const who = await person(email, name, { 'x-invite-token': token });
  await ok(who, 'POST', `/invitations/accept/${token}`);
  return who;
}
