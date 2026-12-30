# Retailo Backend

The server for a store's counter, stock, purchases, khata and cash book. Made from Restora: the same sign-in, roles, shared counters, customers, khata, offline work, printing and Windows app. What was a dish is now a product with stock, and an order is now a bill.

Bun, Hono, MongoDB. The other parts are in their own repositories, like Restora:

- [retailo-web](https://github.com/ubaidbadar/retailo-web) — the app people use: React, installable, works without internet
- [retailo-pc](https://github.com/ubaidbadar/retailo-pc) — the Windows app

## Try it on your computer

You need Bun 1.4.3 and MongoDB 8 (or Docker for MongoDB).

```bash
# MongoDB must run as a replica set, even alone: a bill, its stock and its khata are saved together or not at all.
docker run -d --name store-mongo -p 27017:27017 mongo:8 --replSet rs0 --bind_ip_all
docker exec store-mongo mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]})"

bun install && cp .env.example .env   # NODE_ENV=development, PORT=5001, both addresses http://localhost:3000, WEB_DIR empty
bun run dev
```

`BETTER_AUTH_SECRET` in `.env` needs a value. Then run retailo-web and open http://localhost:3000.

## Put it online

One small Linux server (2 GB memory) with Docker, and a domain pointing at it:

```bash
cp .env.example .env   # DOMAIN, CLIENT_ORIGIN (the web app's address), a long random secret
docker compose up -d --build
```

Host retailo-web wherever you like, built with `VITE_API_URL` set to this server's address. Host it under the same domain as this server (for example `app.example.com` and `api.example.com`): on two different domains browsers do not keep the sign-in.

Anyone can create an account and set up their own store. Each store sees only its own data. Staff join a store by an invitation from Settings › Staff.

Photos and the logo are kept on the server. To keep them on Cloudflare R2, fill in the `R2_` settings.

**Set up email before opening sign-up to people** (the `SMTP_` settings; Brevo works). New accounts then confirm their address with an emailed code, and invitations and password reset codes are emailed too. Without it addresses are not checked, invitation links have to be copied and sent by hand, and reset codes are only printed in the server's log (`docker compose logs app`). Every setting is explained in `.env.example`.

**Back up every night**, and keep the copy on another machine:

```bash
docker compose exec -T mongo mongodump --archive --gzip --db store > store-$(date +%F).gz
```

## WhatsApp

Sending a receipt, a khata reminder or an invitation opens your own WhatsApp and needs no setup.

Reading and answering customers inside the app (`/whatsapp`) needs a Meta app with WhatsApp Cloud API and Embedded Signup. Fill in the `WHATSAPP_` settings, set Meta's webhook to `https://<domain>/api/v1/webhooks/whatsapp`, then open `/settings/whatsapp`. These two pages are not in the menu.

## How money and stock work

- A line is charged in whole rupees. Prices may have paisa (Rs 62.50 a foot).
- Goods sold by length, weight or volume can have parts (2.5 ft); pieces cannot.
- A bill is finished when it is saved: paid, or on khata with an optional part paid now. It is not edited. A mistake is cancelled the same day; goods that come back later are a return, which counts on the day it happens.
- A return gives back its share of what was charged, so a discount is shared too. Damaged goods are not put back in stock.
- A product's cost is the average of what is on the shelf. Discount and carriage on a purchase are spread over its goods.
- Stock may go below zero: a sale is never refused because the count was wrong. Count the shelf to correct it.
- Cost and profit are shown only to roles with "See cost prices and profit".
- Without internet the app keeps selling and sends the bills later, at the prices the customer was told. Returns, cancelling, purchases and payments need the internet.

## Developers

```bash
bun run check   # types and tests, on a real MongoDB it downloads
```

- The code keeps Restora's names: `Order` is a bill, `MenuItem` a product, `restaurant` the store. Only what people read was changed.
- `shared/` is the same here and in retailo-web. Change both, and the copy in retailo-pc/web.
- One installation holds many stores, kept apart by `restaurantId` (src/models/plugins/tenant_plugin.ts). Each store has one branch.
