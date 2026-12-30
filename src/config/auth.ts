import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { mongodbAdapter } from 'better-auth/adapters/mongodb';
import { deviceAuthorization } from 'better-auth/plugins';
import { setSessionCookie } from 'better-auth/cookies';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { multiSession } from 'better-auth/plugins/multi-session';
import { createAuthMiddleware } from 'better-auth/api';
import mongoose from 'mongoose';
import allowedOrigins from '../constants/allowed_origins';
import { isSmtpConfigured, sendAccountEmail } from '../services/email';
import appOrigin from '../utils/app_origin';
import { sessionWorkplace, toMe } from '../utils/workplace';

/** Answers that start a sign-in also carry `me`, so the app has everything without a second request. */
const CARRY_ME = new Set(['/sign-up/email', '/sign-in/email', '/sign-in/social', '/email-otp/verify-email', '/multi-session/set-active', '/multi-session/revoke']);

/** Emailed codes and links both work for 10 minutes. */
const CODE_LIFETIME = 600;

const DEV_SECRET = 'store-dev-only-secret-not-for-production';

/** Which sign-in buttons the apps show. The web needs Google's client secret; the app only sends Google's ID token. */
export function signInProviders() {
  const googleClientId = process.env.GOOGLE_CLIENT_ID;
  const webGoogle = Boolean(googleClientId && process.env.GOOGLE_CLIENT_SECRET);
  return {
    web: webGoogle ? ['google'] : [],
    app: googleClientId ? ['google'] : [],
    // A Google web client ID is public. The client secret must never leave the server.
    ...(webGoogle ? { googleClientId } : {}),
  };
}

function authSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (secret && secret.length >= 32) return secret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('BETTER_AUTH_SECRET must be set (32+ characters) in production');
  }
  return DEV_SECRET;
}

/** The page an emailed link ends on (callbackURL, e.g. "/") is in the web app, which may be hosted apart from this server. */
function backToApp(url: string): string {
  const link = new URL(url);
  link.searchParams.set('callbackURL', new URL(link.searchParams.get('callbackURL') || '/', appOrigin()).toString());
  return link.toString();
}

/** A one-time code from the emailOTP plugin, which checks it later. */
const makeCode = (email: string, type: 'forget-password' | 'email-verification') =>
  (getAuth().api as unknown as { createVerificationOTP: (input: { body: { email: string; type: string } }) => Promise<string> }).createVerificationOTP({ body: { email, type } });

function createAuth() {
  const db = mongoose.connection.getClient().db();

  return betterAuth({
    // The adapter and Better Auth each bring their own copy of the core types; they are the same at run time.
    database: mongodbAdapter(db, { transaction: false }) as unknown as BetterAuthOptions['database'],
    // The client calls /api/v1/auth/* through its axios base URL.
    basePath: '/api/v1/auth',
    // This server's own address: links in emails come here first, and backToApp then sends them on to the app.
    baseURL: process.env.BETTER_AUTH_URL || allowedOrigins[0],
    secret: authSecret(),
    trustedOrigins: allowedOrigins,
    emailAndPassword: {
      enabled: true,
      // Anyone may sign up; each person makes their own store or joins one by invitation. With email set up (SMTP),
      // nobody signs in until they confirm their address. Without it no code could arrive, so an unconfirmed address
      // never opens an invitation by itself: that takes the invitation's link (see listMyInvitations).
      requireEmailVerification: isSmtpConfigured() && process.env.NODE_ENV !== 'test',
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: CODE_LIFETIME,
      // POST /request-password-reset sends a code (for /email-otp/reset-password) and the old link, which older apps use.
      sendResetPassword: async ({ user, url }) => {
        const code = await makeCode(user.email, 'forget-password');
        await sendAccountEmail({
          to: user.email,
          subject: `${code} is your Retailo password reset code`,
          art: 'reset',
          heading: 'Reset your password',
          body: 'Someone asked to reset the password of your Retailo account. If it was you, enter this code in Retailo to choose a new one.',
          code,
          buttonLabel: 'Or choose a new password here',
          url: backToApp(url),
          note: 'The code and the link work for 10 minutes. Did not ask for this? Ignore this email; your password stays the same.',
        });
      },
    },
    emailVerification: {
      sendOnSignUp: isSmtpConfigured(),
      // Signing in before verifying sends a fresh email.
      sendOnSignIn: isSmtpConfigured(),
      autoSignInAfterVerification: true,
      expiresIn: CODE_LIFETIME,
      // A code for /email-otp/verify-email, and the old one-tap link, which older apps use.
      sendVerificationEmail: async ({ user, url }) => {
        const code = await makeCode(user.email, 'email-verification');
        await sendAccountEmail({
          to: user.email,
          subject: `${code} is your Retailo code`,
          art: 'verify',
          heading: 'Confirm your email',
          body: 'Enter this code in Retailo to confirm your email and start using it.',
          code,
          buttonLabel: 'Or confirm with one tap',
          url: backToApp(url),
          note: 'The code and the link work for 10 minutes. Did not sign up for Retailo? You can ignore this email.',
        });
      },
    },
    // Google: the web goes through Google's page and back to /callback/google; the app signs in natively and sends the
    // ID token to /sign-in/social. Android's token is issued to the web client, the iPhone's to the iOS client.
    // Off until GOOGLE_CLIENT_ID is set. A Google email joins an existing account only once that account confirmed it.
    socialProviders: process.env.GOOGLE_CLIENT_ID
      ? {
          google: {
            clientId: [process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_IOS_CLIENT_ID].filter((id): id is string => Boolean(id)),
            clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
            prompt: 'select_account',
          },
        }
      : {},
    databaseHooks: {
      user: {
        create: {
          // An account is bound to its email (invitations), so one made by Google needs Google to have confirmed it.
          before: async (user, ctx) => (ctx?.path === '/sign-up/email' || user.emailVerified ? undefined : false),
        },
      },
    },
    session: {
      // Keep trusted store browsers signed in across ordinary restarts and long closures.
      // Active sessions roll forward daily; revocation and password-reset invalidation still apply.
      expiresIn: 365 * 24 * 60 * 60,
      updateAge: 24 * 60 * 60,
      // Where this sign-in works now. Set only by the server (POST /me/workplace, /me/branch, onboarding, joining).
      additionalFields: {
        activeRestaurantId: { type: 'string', required: false, input: false },
        activeBranchId: { type: 'string', required: false, input: false },
      },
    },
    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        // The Windows client uses the same HttpOnly session as the web app.
        // The browser approves a device code. Never pass a session token through a URL.
        if (ctx.path === '/device/token') {
          const result = ctx.context.returned as { access_token?: string } | undefined;
          if (!result?.access_token) return;
          const session = await ctx.context.internalAdapter.findSession(result.access_token);
          if (!session) return ctx.json({ error: 'expired_token' }, { status: 400 });
          const found = await sessionWorkplace(session.user.id, session.session as typeof session.session & { activeRestaurantId?: string | null; activeBranchId?: string | null });
          await setSessionCookie(ctx, session);
          return ctx.json({ signedIn: true, me: toMe({ user: session.user, via: 'web', ...found }) });
        }
        if (!CARRY_ME.has(ctx.path)) return;
        const returned = ctx.context.returned;
        const started = ctx.context.newSession;
        if (!started || !returned || returned instanceof Error) return;
        const found = await sessionWorkplace(started.user.id, started.session as typeof started.session & { activeRestaurantId?: string | null; activeBranchId?: string | null });
        return ctx.json({ ...(returned as object), me: toMe({ user: started.user, via: 'web', ...found }) });
      }),
    },
    // Of the code routes only /email-otp/verify-email and /email-otp/reset-password are used. Signing in with a code
    // would skip the password, so it stays off with the rest.
    disabledPaths: [
      '/email-otp/send-verification-otp',
      '/email-otp/check-verification-otp',
      '/email-otp/request-password-reset',
      '/forget-password/email-otp',
      '/sign-in/email-otp',
      '/email-otp/request-email-change',
      '/email-otp/change-email',
    ],
    plugins: [
      deviceAuthorization({
        verificationUri: '/desktop-login',
        validateClient: (clientId) => clientId === 'store-windows',
      }),
      multiSession(),
      // Codes are made in the two senders above; the plugin checks them. Only a hash is stored, 5 wrong tries end a code.
      emailOTP({
        expiresIn: CODE_LIFETIME,
        allowedAttempts: 5,
        storeOTP: 'hashed',
        rateLimit: { window: 60, max: 5 },
        // Never called: the plugin's own sending routes are switched off above.
        sendVerificationOTP: async () => {},
      }),
    ],
  });
}

let authInstance: ReturnType<typeof createAuth> | null = null;
let authClient: unknown = null;

/** Created on first use, after Mongoose has connected, and again if Mongoose reconnects with a new client. */
export function getAuth() {
  const client = mongoose.connection.getClient();
  if (!authInstance || authClient !== client) {
    authInstance = createAuth();
    authClient = client;
  }
  return authInstance;
}

export const auth = new Proxy({} as ReturnType<typeof createAuth>, {
  get(_target, prop) {
    return getAuth()[prop as keyof ReturnType<typeof createAuth>];
  },
});

export default auth;
