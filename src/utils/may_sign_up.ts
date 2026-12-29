import { timingSafeEqual } from 'node:crypto';
import mongoose from 'mongoose';
import Invitation from '../models/invitation';
import { runWithoutTenant } from '../middlewares/tenant_context';

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Who may make an account. This is one store's own app, not a public service: the first account needs the setup code from
 * the server's settings (SETUP_CODE), and everyone after that an open invitation, by its link or, when the address is
 * confirmed, by its email. Answers why not, or null when they may.
 */
export default async function maySignUp(email: string, emailConfirmed: boolean, headers: Headers | undefined): Promise<string | null> {
  const first = (await mongoose.connection.getClient().db().collection('user').countDocuments({}, { limit: 1 })) === 0;
  if (first) {
    const wanted = process.env.SETUP_CODE?.trim();
    if (!wanted) return process.env.NODE_ENV === 'production' ? 'Set SETUP_CODE on the server first, then enter it here' : null;
    return same(headers?.get('x-setup-code')?.trim() ?? '', wanted) ? null : 'Enter the setup code from the server settings';
  }
  const token = headers?.get('x-invite-token')?.trim();
  const open = { status: 'pending' as const, expiresAt: { $gt: new Date().toISOString() } };
  const invited = await runWithoutTenant(() =>
    token ? Invitation.exists({ ...open, token }) : emailConfirmed ? Invitation.exists({ ...open, email: email.toLowerCase() }) : null
  );
  return invited ? null : 'Only people the store invited can join. Open the link in your invitation.';
}
