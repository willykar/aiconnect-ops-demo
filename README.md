# Gateway Ops Console — AI Connect + MCP + Tool Approval Demo

A small, self-contained Platform Ops Console built with **`@tensorpass/aiconnect`** and **`@tensorpass/aiconnect-react`**.

It pairs a metered Node/TypeScript API gateway with a stateless **MCP Streamable HTTP** server (`/api/mcp`) and AI Connect's **tool approval** flow, so an operator can inspect tenant quotas and billing webhooks immediately while state-changing actions require explicit confirmation.

## What it demonstrates

- **Metered Gateway API (`POST /api/meter`)**: Per-tenant `x-api-key` authentication, sliding-window RPM rate limiting (`429` with `Retry-After`), monthly quota enforcement (`402`), and per-request cost accounting.
- **Stateless MCP Server (`POST /api/mcp`)**: Four tools with MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`):
  - `check_tenant_usage` *(read-only)* — quota burn, spend, and RPM limit per tenant
  - `inspect_webhook_deliveries` *(read-only)* — billing webhook status codes, latency, and errors
  - `update_rate_limit` *(mutating, approval-gated)* — changes a tenant's RPM limit and writes an audit entry
  - `rotate_tenant_key` *(destructive, always approval-gated)* — revokes the active key immediately and issues a new prefix
- **AI Connect React UI (`AiConnectProvider` + `AiChatInline`)**:
  - Wired to `mcp="/api/mcp"` with `approval` policy (`Ask` / `Auto` / `Trust` mode switcher + site rules that keep destructive actions gated)
  - Custom `approvalDetails` cards showing the exact tenant, before/after RPM, or key revocation warning
  - Live tenant cards and audit log that refresh when tool calls complete

## Quick start

```bash
npm install
npm test
npm run dev
```

Open `http://localhost:5173`. Click **Send metered request** on any tenant card to exercise `/api/meter` (and trigger `429` / `402` live), or connect AI Wallet / a web account in the **Ops Assistant** to run the MCP tools with approval cards.

## Scripts

| Command | Description |
| --- | --- |
| `npm test` | Runs unit & HTTP integration tests (`node:test`) covering `/api/meter`, `McpToolSource` over `/api/mcp`, and `decideApproval` |
| `npm run typecheck` | Strict TypeScript check (`tsc --noEmit`) |
| `npm run build` | Builds the React frontend with Vite |
| `npm run dev` | Starts the Node API/MCP server (`:7200`) and Vite dev server (`:5173`) |
