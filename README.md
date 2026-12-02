# FlowBot Sidekick

Independent AI-agent service for [FlowBot](https://github.com/Aditya-132/flowbot).

**Repository boundary:** this repository owns the Sidekick agent service, knowledge retrieval, model integration, GitHub knowledge sync and deployment. The Sidekick UI stays inside the FlowBot application. FlowBot's frontend and backend remain on Vercel.

## Architecture

```
FlowBot UI + Vercel backend
        | authenticated, short-lived user assertion
        v
Cloudflare Worker (this repository)
  |-- D1 full-text knowledge retrieval
  |-- Cloudflare Workers AI
  |-- FlowBot remote MCP client (per-user bearer token)
  |-- GitHub push webhook + repository knowledge sync
        |
        v
https://flochatbot.com/mcp
  |-- list_bots / get_bot
  |-- create_bot / update_bot
  |-- validate_bot / simulate_bot
  |-- get_flowbot_knowledge / get_block_reference
```

The FlowBot UI is intentionally not implemented here. A later FlowBot-side change will add the launcher/chat panel and an authenticated Vercel gateway.

## Included in this branch

- Cloudflare Worker routes for health, authenticated chat and knowledge status.
- Workers AI binding and configurable model identifier.
- D1 FTS5 knowledge retrieval with source path metadata.
- FlowBot MCP client adapter using a delegated per-user bearer token.
- Bounded agent tool loop and conservative create/edit policy.
- GitHub webhook HMAC verification and repository source indexing.
- D1 schema/migration, deployment configuration and initial test.

## Security contract

The browser must never receive a FlowBot MCP token or Sidekick service secret. The FlowBot Vercel backend must authenticate the session, resolve that user's own OAuth/MCP access token, and sign a short-lived assertion:

`base64url(JSON({sub, exp, flowbotAccessToken})) + "." + base64url(HMAC-SHA256(secret, encodedPayload))`

Assertions should expire within 60 seconds. The Worker validates the signature and expiry, then uses the delegated token for that request. Never use one global MCP token for all customers. The exact gateway contract and required FlowBot-side work are in [docs/FLOWBOT_INTEGRATION.md](docs/FLOWBOT_INTEGRATION.md).

## Local development

1. Use Node.js 20+.
2. Run `npm install`.
3. Create the D1 database and apply migrations:
   `npx wrangler d1 create flowbot-sidekick`
   `npx wrangler d1 migrations apply flowbot-sidekick --local`
4. Copy `.env.example` to `.dev.vars` and set local secrets.
5. Run `npm run dev`.

## Cloudflare deployment

1. Create a D1 database named `flowbot-sidekick` and put its ID in `wrangler.toml`.
2. Apply migrations: `npx wrangler d1 migrations apply flowbot-sidekick`.
3. Configure secrets using `wrangler secret put SIDECAR_SERVICE_SECRET` and `wrangler secret put GITHUB_WEBHOOK_SECRET`.
4. Deploy with `npm run deploy`.
5. Add a push-only webhook in the FlowBot GitHub repository:
   - Payload URL: `https://<worker-domain>/webhooks/github`
   - Content type: `application/json`
   - Secret: the configured `GITHUB_WEBHOOK_SECRET`
   - Branch: `main` (the handler ignores other refs).

Do not deploy until the D1 database ID, secrets and FlowBot gateway are configured.

## Known integration gaps

- The FlowBot-side Vercel gateway and per-user delegated-token handoff are not implemented in this repository.
- FlowBot MCP already provides source-backed documentation, block catalog, graph validation and safe simulation. Sidekick should prefer those live tools over stale indexed copies.
- Production execution logs are not currently exposed through the MCP tools inspected for this integration. Error Doctor can explain source-backed block behavior and simulator/validation failures; production trace diagnosis needs a scoped, sanitized FlowBot execution-trace API/tool.
- Editing must be protected by a server-enforced confirmation/preview protocol before it is enabled for end users. The current agent policy is a scaffold, not a complete approval system.
- FTS5 is the initial no-vector-cost retrieval path. Embeddings/vector search are not required for the first version.

## Commands

- `npm run dev` — local Worker
- `npm run typecheck` — TypeScript checks
- `npm test` — tests
- `npm run deploy` — deploy Worker
