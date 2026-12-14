// Integration and unit tests covering the metered gateway endpoint, MCP Streamable HTTP tools
// via @tensorpass/aiconnect's McpToolSource, and tool approval policy decisions.

import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import {
  McpToolSource, approvalPolicyOf, decideApproval,
} from '@tensorpass/aiconnect';
import { createGatewayServer } from '../src/server/httpServer.ts';
import { GATEWAY_TOOLS, GatewayStore, TOOL_NAMES } from '../src/server/store.ts';

async function withServer(
  store: GatewayStore,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = createGatewayServer(store);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test('POST /api/meter enforces API key auth, RPM rate limits with Retry-After, and monthly quotas', async () => {
  let clock = 1_700_000_000_000;
  const store = new GatewayStore(() => clock);
  const acmeKey = store.getTenant('acme-prod')!.apiKey;
  const globexKey = store.getTenant('globex-staging')!.apiKey;

  await withServer(store, async (baseUrl) => {
    // Missing or invalid key -> 401
    const unauth = await fetch(`${baseUrl}/api/meter`, { method: 'POST', body: '{}' });
    assert.equal(unauth.status, 401);

    // acme-prod has rpmLimit = 5: first 5 succeed, 6th returns 429 with Retry-After
    for (let i = 0; i < 5; i += 1) {
      const ok = await fetch(`${baseUrl}/api/meter`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': acmeKey },
        body: JSON.stringify({ units: 1 }),
      });
      assert.equal(ok.status, 200);
    }

    const limited = await fetch(`${baseUrl}/api/meter`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': acmeKey },
      body: JSON.stringify({ units: 1 }),
    });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);

    // Advancing clock past the 60s window allows requests again
    clock += 61_000;
    const recovered = await fetch(`${baseUrl}/api/meter`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': acmeKey },
      body: JSON.stringify({ units: 1 }),
    });
    assert.equal(recovered.status, 200);

    // globex-staging starts at 9,998 / 10,000: 2 units succeed, next unit returns 402
    const lastTwo = await fetch(`${baseUrl}/api/meter`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': globexKey },
      body: JSON.stringify({ units: 2 }),
    });
    assert.equal(lastTwo.status, 200);

    const overQuota = await fetch(`${baseUrl}/api/meter`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': globexKey },
      body: JSON.stringify({ units: 1 }),
    });
    assert.equal(overQuota.status, 402);
  });
});

test('McpToolSource lists all 4 gateway tools with annotations and executes read & mutating flows over HTTP', async () => {
  const store = new GatewayStore();
  const originalKey = store.getTenant('acme-prod')!.apiKey;

  await withServer(store, async (baseUrl) => {
    const source = new McpToolSource(`${baseUrl}/api/mcp`);
    const tools = await source.listTools();

    assert.deepEqual(
      tools.map((tool) => tool.name),
      [
        TOOL_NAMES.checkTenantUsage,
        TOOL_NAMES.inspectWebhookDeliveries,
        TOOL_NAMES.updateRateLimit,
        TOOL_NAMES.rotateTenantKey,
      ],
    );
    assert.equal(tools.find((t) => t.name === TOOL_NAMES.checkTenantUsage)?.annotations?.readOnlyHint, true);
    assert.equal(tools.find((t) => t.name === TOOL_NAMES.rotateTenantKey)?.annotations?.destructiveHint, true);

    // Read-only: inspect failed webhooks
    const webhooksRaw = await source.callTool(TOOL_NAMES.inspectWebhookDeliveries, { status: 'failed' });
    const webhooks = JSON.parse(String(webhooksRaw)) as { count: number; deliveries: Array<{ statusCode: number }> };
    assert.equal(webhooks.count, 2);
    assert.ok(webhooks.deliveries.every((d) => d.statusCode >= 400));

    // Mutating: raise RPM limit and verify audit log
    const updatedRaw = await source.callTool(TOOL_NAMES.updateRateLimit, {
      tenantId: 'acme-prod',
      rpmLimit: 25,
      reason: 'Product launch',
    });
    const updated = JSON.parse(String(updatedRaw)) as { previousRpm: number; rpmLimit: number };
    assert.equal(updated.previousRpm, 5);
    assert.equal(updated.rpmLimit, 25);

    // Mutating (destructive): rotate API key and verify old key immediately returns 401
    await source.callTool(TOOL_NAMES.rotateTenantKey, {
      tenantId: 'acme-prod',
      reason: 'Scheduled rotation',
    });
    const revoked = await fetch(`${baseUrl}/api/meter`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': originalKey },
      body: JSON.stringify({ units: 1 }),
    });
    assert.equal(revoked.status, 401);
    assert.equal(store.snapshot().auditLog.length, 2);
  });
});

test('AI Connect approval policy allows read-only tools and gates mutating gateway tools', () => {
  const approvedKinds = new Set<string>();
  const byName = new Map(GATEWAY_TOOLS.map((tool) => [tool.name, tool]));

  const askPolicy = approvalPolicyOf({
    mode: 'ask',
    rules: [
      { tool: TOOL_NAMES.rotateTenantKey, effect: 'ask' },
      { tool: TOOL_NAMES.updateRateLimit, effect: 'ask' },
    ],
  });

  // Read-only tools run without prompting
  const usageDecision = decideApproval({
    call: { id: 'c1', name: TOOL_NAMES.checkTenantUsage, arguments: {} },
    tool: byName.get(TOOL_NAMES.checkTenantUsage),
    policy: askPolicy,
    approvedKinds,
  });
  assert.equal(usageDecision.verdict, 'run');

  const webhookDecision = decideApproval({
    call: { id: 'c2', name: TOOL_NAMES.inspectWebhookDeliveries, arguments: { status: 'failed' } },
    tool: byName.get(TOOL_NAMES.inspectWebhookDeliveries),
    policy: askPolicy,
    approvedKinds,
  });
  assert.equal(webhookDecision.verdict, 'run');

  // Mutating tools require explicit operator approval
  const rpmDecision = decideApproval({
    call: { id: 'c3', name: TOOL_NAMES.updateRateLimit, arguments: { tenantId: 'acme-prod', rpmLimit: 20 } },
    tool: byName.get(TOOL_NAMES.updateRateLimit),
    policy: askPolicy,
    approvedKinds,
  });
  assert.equal(rpmDecision.verdict, 'ask');

  // Even under Trust mode, the site rule keeps destructive key rotation gated
  const trustWithRule = approvalPolicyOf({
    mode: 'trust',
    rules: [{ tool: TOOL_NAMES.rotateTenantKey, effect: 'ask' }],
  });
  const rotateDecision = decideApproval({
    call: { id: 'c4', name: TOOL_NAMES.rotateTenantKey, arguments: { tenantId: 'acme-prod' } },
    tool: byName.get(TOOL_NAMES.rotateTenantKey),
    policy: trustWithRule,
    approvedKinds,
  });
  assert.equal(rotateDecision.verdict, 'ask');
});
