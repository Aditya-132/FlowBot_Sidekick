# FlowBot Integration Contract

This repository owns the Sidekick agent service and knowledge index. FlowBot owns the launcher, authenticated Vercel gateway, account authorization and workflow preview/approval UI.

## Request and authorization contract

The browser calls the same-origin FlowBot endpoint `POST /api/sidekick/chat`, never the Cloudflare Worker directly. The FlowBot backend authenticates the user's normal session, resolves that user's own MCP access and signs a short-lived assertion:

```json
{
  "sub": "<FlowBot user id>",
  "exp": 1893456000,
  "flowbotAccessToken": "<user-scoped FlowBot OAuth access token>"
}
```

Signature: `base64url(JSON payload) + "." + base64url(HMAC-SHA256(secret, encodedPayload))`.

Assertions must expire within 60 seconds. Never accept a user ID or MCP token from an untrusted browser field. Never use a shared user token. The browser must never receive the assertion, MCP access token or service secret.

## Chat request

```json
{
  "message": "Build a lead qualification WhatsApp bot",
  "history": [{"role":"user","content":"..."}],
  "flowId": null,
  "selectedBlockId": null,
  "page": "builder"
}
```

The Worker dynamically calls `listTools()` on FlowBot MCP for each chat request. The current MCP tool list and schemas are passed to the agent; do not hard-code a partial tool list. This provides access to all tools exposed by MCP for the authenticated user, subject to the Sidekick safety policy and MCP ownership checks.

## Required agent behavior

- For every FlowBot-specific question or workflow request, call live `get_flowbot_knowledge` first.
- Use live `get_block_reference`, `get_workflow_rules`, `get_integration_reference`, `get_block_details`, `search_blocks`, `search_flowbot_docs` and `get_flowbot_doc` as needed.
- Use D1 indexed docs/source only as secondary implementation context. Live MCP schemas and documentation take precedence.
- Use the current full MCP tool list; never invent tools, block types, config fields or UI paths.
- For new bots: construct a complete graph, call `validate_bot`, create an inactive draft and simulate each meaningful path.
- For existing bots: call `get_bot`, preserve unrelated configuration, present the proposed change and wait for explicit confirmation before `update_bot`.
- Keep all user-facing responses free of internal tool syntax, JSON payloads and secrets.

## Safety boundary

Sidekick may explain FlowBot, create inactive drafts, validate graphs and run safe simulations. It must not activate bots, send live WhatsApp messages, execute live Shopify writes, change provider credentials or expose secrets. Shopify Simulator supports cached List/Search Products only; other Shopify actions are blocked in simulation.

## Knowledge sync

The Worker accepts signed GitHub push webhooks for `Aditya-132/flowbot` on `refs/heads/main`. It indexes:
- `README.md`, `MCP.md`, `DEPLOY.md`, `llms.txt` and `llms-full.txt`
- `backend/docs.js`, `backend/block-catalog.js`, `backend/assistant.js`, `backend/engine.js`
- `backend/plugins/mcp/**`
- Markdown documentation under `docs/`

The index contains product docs and source only. It is not a live store of customer bots, credentials, orders or conversations. Account data must be read through the authenticated MCP tools.

## Deployment and verification

1. Set Cloudflare Worker secrets: `SIDECAR_SERVICE_SECRET` and `GITHUB_WEBHOOK_SECRET`.
2. Set FlowBot Vercel server-side env vars: `SIDEKICK_WORKER_URL` and the matching `SIDECAR_SERVICE_SECRET`.
3. Configure a push webhook on the FlowBot repository with the matching secret and Push events.
4. Deploy the Worker and FlowBot gateway.
5. Verify `GET /health` and authenticated `GET /v1/knowledge/status` show the latest FlowBot main commit and indexed file count.
6. Test documentation Q&A, block explanation, new-bot draft creation, validation, simulation and existing-bot edit confirmation.
7. Confirm browser responses contain no MCP token, signed assertion or service secret.
