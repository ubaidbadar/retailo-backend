import { Hono } from 'hono';
import path from 'path';

/**
 * The app's built files (`WEB_DIR`, the web folder's `dist`), so one server and one address run the whole store. Leave
 * WEB_DIR empty when the app is hosted somewhere else.
 */
const webApp = new Hono();
const root = process.env.WEB_DIR ? path.resolve(process.env.WEB_DIR) : null;

if (root) {
  webApp.get('*', async (c) => {
    if (c.req.path.startsWith('/api/')) return c.notFound();
    // Normalized first, so a path can never climb out of the folder.
    const name = path.normalize(decodeURIComponent(c.req.path));
    const file = Bun.file(path.join(root, name));
    const isFile = path.extname(name) !== '' && (await file.exists());
    if (!isFile && path.extname(name)) return c.notFound();
    // Every other address is a page of the app, which shows it itself.
    const answer = isFile ? file : Bun.file(path.join(root, 'index.html'));
    const hashed = name.startsWith('/assets/');
    return new Response(answer, { headers: { 'Cache-Control': isFile && hashed ? 'public, max-age=31536000, immutable' : 'no-cache' } });
  });
}

export default webApp;
