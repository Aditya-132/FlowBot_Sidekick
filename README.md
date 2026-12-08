# FlowBot Sidekick

Independent, multilingual AI agent service for [FlowBot](https://github.com/Aditya-132/flowbot).

**Repository boundary:** this repository owns the Sidekick agent, D1 knowledge retrieval, Workers AI model integration, live FlowBot MCP client, GitHub knowledge sync and Cloudflare deployment. The Sidekick launcher/UI and authenticated gateway live in the FlowBot repository.

## Architecture

```
FlowBot browser UI
  | same-origin authenticated session
  v
FlowBot Vercel API gateway (/api/sidekick/chat)
  | temporary per-user MCP token + 60-second signed assertion
  v
Cloudflare Worker (this repository)
  |-- dynamic FlowBot MCP tool discovery
  |-- live account-scoped bot/block/docs/integration tools
  |-- D1 FTS5 indexed docs/source as secondary context
  |-- Workers AI multilingual agent
  |-- GitHub push webhook -> refresh D1 knowledge index
  v
https://flochatbot.com/mcp
```

The Worker does not use a global customer MCP token. Each request receives a delegated token for the signed-in FlowBot user. The browser never receives the token, assertion or service secret.

## What Sidekick can do

- Answer FlowBot feature and setup questions in the user's language, including Hindi/Hinglish.
- Discover all tools currently exposed by the authenticated FlowBot MCP server; tool discovery is dynamic, not a fixed list.
- Read current block types, config fields, output ports, workflow rules and documentation from live MCP.
- Search the repository's indexed docs/source for extra implementation context.
- List/read the user's bots; create inactive drafts; inspect and validate workflow graphs; run safe simulations.
- Inspect supported connected integration data exposed by MCP, such as the user's synced Shopify products.
- Explain activation steps, while leaving activation and secret entry to the user in FlowBot.

Sidekick must not activate bots, send live WhatsApp messages, execute live Shopify writes, alter credentials or expose secrets. Editing an existing bot requires explicit user confirmation.

## Source-of-truth order

1. **Live MCP tools** are authoritative for current account data, supported block schemas, tool availability, integrations, docs and validation.
2. **FlowBot's server-rendered docs** in `backend/docs.js` explain user-facing setup and behavior.
3. **Canonical source files** such as `backend/block-catalog.js`, `backend/engine.js`, `backend/plugins/mcp/knowledge.js` define supported behavior and integration limits.
4. **Sidekick D1 index** is secondary repository context. It is refreshed from FlowBot `main` push webhooks and must never be treated as a source of customer secrets, bots, orders or live state.

For FlowBot-specific requests, Sidekick should call `get_flowbot_knowledge` first, then fetch the exact block/integration reference and relevant docs. It should use the indexed D1 knowledge only for additional implementation context or when live docs do not answer the question.

## User guide

1. Sign in to FlowBot and open **Ask Sidekick** from the launcher.
2. Ask naturally, in English, Hindi or Hinglish. Example: `Mere grocery store ke liye WhatsApp bot bana, categories, catalog, cart aur payment flow ke saath.`
3. Share only business details needed to build the workflow. Never paste passwords, provider tokens or payment keys into chat.
4. Sidekick reads current schemas/docs, creates an inactive draft, validates it and simulates meaningful paths.
5. Review the draft in the FlowBot builder. Configure provider credentials in secure FlowBot settings, connect a test number, test again and activate manually.
6. For existing bots, Sidekick inspects the current flow, explains the proposed edit and waits for confirmation before saving.

## Current FlowBot feature map

- **Visual workflow builder:** deterministic flow engine; normal automation does not require AI.
- **AI Builder / AI Reply / AI Takeover:** optional AI capabilities. Read the current live block catalog for exact fields and safety settings.
- **WhatsApp Mini Store:** Store Catalog and Cart blocks; up to 3 products per Store Catalog block, one image per product; multiple catalogs share a customer cart.
- **AI Shopping Assistant:** FlowBot-managed Groq recommendation assistant grounded in configured Store Catalog products; it adds selected products to the shared cart with no global three-product recommendation cap; each Store Catalog block still holds at most 3 configured products. It does not check live inventory or invent products/prices. Product cards are shown image → name/price → description → specifications → Add to Cart, one product at a time.
- **Order & Billing:** up to 100 products per list, separate customer-facing `priceShown` and billing `priceUsed`, combined itemised bill.
- **Shopify Admin:** separate OAuth integration. MCP can inspect connected stores and synced product cache; Simulator allows cached List/Search only. No Storefront cart/checkout or inventory writes.
- **Payments:** Payment Gateway uses the merchant's own Razorpay/Stripe settings; secrets stay in FlowBot. Payment Link is a static URL and does not verify payment.
- **WhatsApp providers:** Meta Cloud API, Twilio, Green API, Whapi.cloud and Whinta. Provider support for interactive message formats can vary.
- **Instagram:** not currently an available FlowBot channel or MCP integration. Do not promise it as supported.

The current feature catalog and docs are served live through MCP, so this summary is orientation only and may not contain every block.

## Local development

1. Use Node.js 20+.
2. Run `npm install`.
3. Create D1 and apply migrations:
   `npx wrangler d1 create flowbot-sidekick`
   `npx wrangler d1 migrations apply flowbot-sidekick --local`
4. Copy `.env.example` to `.dev.vars` and set local secrets.
5. Run `npm run dev`.

## Cloudflare deployment

1. Create a D1 database named `flowbot-sidekick` and put its ID in `wrangler.toml`.
2. Apply migrations: `npx wrangler d1 migrations apply flowbot-sidekick`.
3. Set `SIDECAR_SERVICE_SECRET` and `GITHUB_WEBHOOK_SECRET` using `wrangler secret put`.
4. Deploy with `npm run deploy`.
5. Configure a push-only GitHub webhook in `Aditya-132/flowbot`:
   - URL: `https://<worker-domain>/webhooks/github`
   - Secret: `GITHUB_WEBHOOK_SECRET`
   - Events: Pushes
   - Branch: `main` (the handler ignores other refs).
6. Configure FlowBot Vercel with `SIDEKICK_WORKER_URL` and the same `SIDECAR_SERVICE_SECRET`.

## Verify knowledge freshness

- `GET /health` returns the last indexed commit and sync error.
- Authenticated `GET /v1/knowledge/status` returns indexed commit and file count.
- After a FlowBot main-branch push, confirm the indexed commit matches the pushed commit.
- If indexing fails, inspect Worker logs and `last_error`, then retry after correcting the issue.

## Commands

- `npm run dev` — local Worker
- `npm run typecheck` — TypeScript checks
- `npm test` — tests
- `npm run deploy` — deploy Worker
