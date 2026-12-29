import { Hono } from 'hono';
import { signInProviders } from '../config/auth';
import Restaurant from '../models/restaurant';
import { runWithoutTenant } from '../middlewares/tenant_context';

const publicRouter = new Hono();

// The sign-in buttons and public Google web client ID for One Tap. No provider secrets.
publicRouter.get('/sign-in-providers', (c) => c.json(signInProviders()));

/** What the sign-in page needs before anyone is signed in: the store's name, or that nobody has set it up yet. */
publicRouter.get('/store', async (c) => {
  const store = await runWithoutTenant(() => Restaurant.findOne({}).select({ name: 1, logo: 1 }).lean());
  return c.json({ ready: Boolean(store), name: store?.name, logo: store?.logo });
});

export default publicRouter;
