# Sidekick knowledge sync and freshness

## What is indexed

Sidekick maintains a searchable D1 FTS5 index of public FlowBot product documentation and selected source files. The index is for product explanations and implementation context only. It does not contain customer bots, conversations, credentials, payment data or Shopify access tokens.

The GitHub sync job indexes these FlowBot main-branch sources:

- Root guides: `README.md`, `MCP.md`, `DEPLOY.md`, `llms.txt`, `llms-full.txt`
- Canonical runtime references: `backend/block-catalog.js`, `backend/assistant.js`, `backend/engine.js`, `backend/docs.js`
- MCP implementation and setup: `backend/plugins/mcp/**`
- User/developer guides: `docs/**/*.md` and `docs/**/*.mdx`

## Source-of-truth order

1. Live MCP tools and schemas are authoritative for current feature support and the authenticated user's account data.
2. Live docs returned by `get_flowbot_knowledge`, `search_flowbot_docs` and `get_flowbot_doc` are authoritative for product setup and usage.
3. The D1 index is secondary context for explanations and repository implementation details.

Sidekick dynamically discovers the complete tool list from the authenticated user's MCP server for each chat request. Do not hard-code tool names or tool counts. The internal `search_flowbot_knowledge` function searches D1 only; it is not a replacement for the live MCP `get_flowbot_knowledge` tool.

## How synchronization works

1. A push to `Aditya-132/flowbot` branch `main` triggers the configured GitHub webhook.
2. The Worker verifies `x-hub-signature-256` using `GITHUB_WEBHOOK_SECRET`.
3. The Worker fetches the commit tree and indexes only the allowlisted documentation and source paths.
4. Each file is stored with its source path, content hash, category and commit SHA; FTS5 rows are refreshed.
5. The Worker updates the indexed commit and sync status after the complete sync succeeds.

The webhook handler ignores non-main pushes and other repositories. The sync rejects truncated Git trees and records failures rather than reporting a partial sync as successful.

## Configure the webhook

In the FlowBot GitHub repository, add a webhook:

- Payload URL: `https://<worker-domain>/webhooks/github`
- Content type: `application/json`
- Secret: the value configured as `GITHUB_WEBHOOK_SECRET`
- Events: Push events only

The current handler indexes pushes to `main`. Changes on feature branches are not indexed until merged into `main`.

## Verify freshness

- Public health: `GET /health` returns `indexed_commit`, `last_success_at` and `last_error`.
- Authenticated status: `GET /v1/knowledge/status` returns the indexed commit and indexed file count.
- Compare `indexed_commit` with the latest FlowBot `main` commit.
- If stale, inspect `last_error` and Worker logs, fix the webhook/network/DB issue, then re-run the sync through the deployment's approved operational process.

## Safe use by the agent

For every FlowBot-specific request, Sidekick should:

1. Call live MCP `get_flowbot_knowledge`.
2. Fetch exact block and integration references from live MCP.
3. Search/fetch the relevant live docs.
4. Use D1 only for supplementary implementation details.
5. Explain uncertainty when live sources disagree; never silently prefer stale indexed text.

Do not use the knowledge index as a source of live customer state. Use account-scoped MCP tools for bot data and supported connected integration data.
