const configured = (process.env.CLIENT_ORIGIN || 'http://localhost:3000')
  .split(',')
  .map((origin) => origin.trim().replace(/\/+$/, ''))
  .filter(Boolean);

/**
 * The Windows app (../pc) opens its installed files under "desktop." before the store's own address, so its sign-in
 * cookie counts as the same site. No such page exists on the internet; the name belongs to whoever owns the address.
 */
const desktop = configured.filter((origin) => origin.startsWith('https://')).map((origin) => origin.replace('https://', 'https://desktop.'));

/** Origins allowed to call the API with cookies: CLIENT_ORIGIN (comma-separated for several), its Windows app, and local dev servers. */
const allowedOrigins = [...new Set([...configured, ...desktop, ...(process.env.NODE_ENV === 'production' ? [] : ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://localhost:5173', 'http://127.0.0.1:5173'])])];

export default allowedOrigins;
