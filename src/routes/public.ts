import { Hono } from 'hono';
import { signInProviders } from '../config/auth';

const publicRouter = new Hono();

// The sign-in buttons and public Google web client ID for One Tap. No provider secrets.
publicRouter.get('/sign-in-providers', (c) => c.json(signInProviders()));

export default publicRouter;
