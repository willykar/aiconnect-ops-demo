// In-memory gateway state for the ops console: tenant plans, request/token metering,
// sliding-window RPM enforcement, billing webhook logs, and audit events.

import { randomBytes } from 'node:crypto';
import type { ToolDefinition } from '@tensorpass/aiconnect';

export type PlanTier = 'starter' | 'growth' | 'enterprise';

export interface TenantRecord {
  id: string;
  name: string;
  tier: PlanTier;
  monthlyQuotaRequests: number;
  usedRequests: number;
  rpmLimit: number;
  pricePerThousandUsd: number;
  apiKey: string;
  keyPrefix: string;
  keyRotatedAt: string;
}

export interface WebhookDelivery {
  id: string;
  tenantId: string;
  eventType: string;
  endpoint: string;
  statusCode: number;
  latencyMs: number;
  attempts: number;
  deliveredAt: string;
  error?: string;
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  action: string;
  tenantId: string;
  summary: string;
}

export interface MeterOutcome {
  ok: boolean;
  status: 200 | 401 | 402 | 429;
  tenantId?: string;
  remainingMonthly?: number;
  remainingWindow?: number;
  retryAfterSeconds?: number;
  costUsd?: number;
  error?: string;
}

export interface TenantSnapshot {
  id: string;
  name: string;
  tier: PlanTier;
  monthlyQuotaRequests: number;
  usedRequests: number;
  usagePercent: number;
  estimatedSpendUsd: number;
  rpmLimit: number;
  keyPrefix: string;
  keyRotatedAt: string;
  failedWebhooks: number;
}

export interface GatewaySnapshot {
  tenants: TenantSnapshot[];
  webhooks: WebhookDelivery[];
  auditLog: AuditEntry[];
}

export const TOOL_NAMES = {
  checkTenantUsage: 'check_tenant_usage',
  inspectWebhookDeliveries: 'inspect_webhook_deliveries',
  updateRateLimit: 'update_rate_limit',
  rotateTenantKey: 'rotate_tenant_key',
} as const;

export const GATEWAY_TOOLS: ToolDefinition[] = [
  {
    name: TOOL_NAMES.checkTenantUsage,
    title: 'Check tenant usage',
    description: 'Read a tenant\'s current billing tier, monthly request quota usage, estimated spend, and RPM rate limit. Leave tenantId empty to summarize all tenants.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        tenantId: {
          type: 'string',
          description: 'Optional tenant identifier such as acme-prod, globex-staging, or initech-enterprise.',
        },
      },
    },
  },
  {
    name: TOOL_NAMES.inspectWebhookDeliveries,
    title: 'Inspect webhook deliveries',
    description: 'Read recent billing and usage webhook deliveries with HTTP status codes, latency, retry counts, and failure reasons.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        tenantId: {
          type: 'string',
          description: 'Optional tenant ID to filter webhook deliveries.',
        },
        status: {
          type: 'string',
          enum: ['all', 'failed', 'succeeded'],
          description: 'Filter by delivery outcome. Defaults to all.',
        },
      },
    },
  },
  {
    name: TOOL_NAMES.updateRateLimit,
    title: 'Update tenant rate limit',
    description: 'Change a tenant\'s requests-per-minute (RPM) gateway limit. Requires operator approval before execution.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        tenantId: {
          type: 'string',
          description: 'Tenant ID to update (e.g. acme-prod).',
        },
        rpmLimit: {
          type: 'integer',
          minimum: 1,
          maximum: 10000,
          description: 'New requests-per-minute limit between 1 and 10000.',
        },
        reason: {
          type: 'string',
          description: 'Short operational reason recorded in the audit log.',
        },
      },
      required: ['tenantId', 'rpmLimit'],
    },
  },
  {
    name: TOOL_NAMES.rotateTenantKey,
    title: 'Rotate tenant API key',
    description: 'Immediately revoke a tenant\'s active gateway API key and issue a new one. Destructive: existing clients using the old key will receive 401.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        tenantId: {
          type: 'string',
          description: 'Tenant ID whose gateway API key should be rotated.',
        },
        reason: {
          type: 'string',
          description: 'Reason for key rotation (e.g. suspected leak or scheduled rotation).',
        },
      },
      required: ['tenantId'],
    },
  },
];

const WINDOW_MS = 60_000;

function makeKey(seed?: string): { apiKey: string; keyPrefix: string } {
  const token = seed ?? randomBytes(12).toString('hex');
  const apiKey = `tp_live_${token}`;
  return { apiKey, keyPrefix: `${apiKey.slice(0, 14)}…` };
}

function initialTenants(): TenantRecord[] {
  const acme = makeKey('acme91f0a2b4c6d8e0f12345');
  const globex = makeKey('glbx44c2e8a1b9d0f3a76543');
  const initech = makeKey('init77d9b3e2c4a8f1e98765');
  return [
    {
      id: 'acme-prod',
      name: 'Acme Analytics (Prod)',
      tier: 'growth',
      monthlyQuotaRequests: 100_000,
      usedRequests: 84_200,
      rpmLimit: 5,
      pricePerThousandUsd: 1.5,
      ...acme,
      keyRotatedAt: '2026-11-18T09:15:00Z',
    },
    {
      id: 'globex-staging',
      name: 'Globex Staging',
      tier: 'starter',
      monthlyQuotaRequests: 10_000,
      usedRequests: 9_998,
      rpmLimit: 3,
      pricePerThousandUsd: 2.0,
      ...globex,
      keyRotatedAt: '2026-12-01T14:40:00Z',
    },
    {
      id: 'initech-enterprise',
      name: 'Initech Enterprise',
      tier: 'enterprise',
      monthlyQuotaRequests: 1_000_000,
      usedRequests: 312_450,
      rpmLimit: 60,
      pricePerThousandUsd: 0.9,
      ...initech,
      keyRotatedAt: '2026-10-04T11:00:00Z',
    },
  ];
}

function initialWebhooks(): WebhookDelivery[] {
  return [
    {
      id: 'wh_901',
      tenantId: 'acme-prod',
      eventType: 'invoice.payment_failed',
      endpoint: 'https://billing.acme.example/webhooks/tensorpass',
      statusCode: 502,
      latencyMs: 3120,
      attempts: 3,
      deliveredAt: '2026-12-14T07:42:10Z',
      error: 'Upstream gateway returned 502 Bad Gateway',
    },
    {
      id: 'wh_902',
      tenantId: 'acme-prod',
      eventType: 'usage.threshold_80',
      endpoint: 'https://billing.acme.example/webhooks/tensorpass',
      statusCode: 200,
      latencyMs: 142,
      attempts: 1,
      deliveredAt: '2026-12-14T07:10:03Z',
    },
    {
      id: 'wh_903',
      tenantId: 'globex-staging',
      eventType: 'usage.quota_warning',
      endpoint: 'https://hooks.globex.example/billing',
      statusCode: 408,
      latencyMs: 5004,
      attempts: 2,
      deliveredAt: '2026-12-14T07:55:21Z',
      error: 'Request timeout after 5000ms',
    },
    {
      id: 'wh_904',
      tenantId: 'initech-enterprise',
      eventType: 'invoice.paid',
      endpoint: 'https://ops.initech.example/hooks/stripe',
      statusCode: 200,
      latencyMs: 88,
      attempts: 1,
      deliveredAt: '2026-12-14T06:00:12Z',
    },
  ];
}

export class GatewayStore {
  private readonly tenants = new Map<string, TenantRecord>();
  private readonly webhooks: WebhookDelivery[];
  private readonly auditLog: AuditEntry[] = [];
  private readonly requestWindows = new Map<string, number[]>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
    for (const tenant of initialTenants()) {
      this.tenants.set(tenant.id, tenant);
    }
    this.webhooks = initialWebhooks();
  }

  getTenant(tenantId: string): TenantRecord | undefined {
    return this.tenants.get(tenantId);
  }

  // Meter a single gateway API call authenticated by x-api-key.
  meterRequest(apiKey: string | undefined, units = 1): MeterOutcome {
    if (!apiKey) {
      return { ok: false, status: 401, error: 'Missing x-api-key header.' };
    }
    const tenant = [...this.tenants.values()].find((item) => item.apiKey === apiKey);
    if (!tenant) {
      return { ok: false, status: 401, error: 'Invalid or revoked API key.' };
    }
    if (!Number.isInteger(units) || units < 1 || units > 100) {
      return { ok: false, status: 401, error: 'units must be an integer between 1 and 100.' };
    }

    const currentMs = this.now();
    const cutoff = currentMs - WINDOW_MS;
    const timestamps = (this.requestWindows.get(tenant.id) ?? []).filter((ts) => ts > cutoff);

    if (timestamps.length >= tenant.rpmLimit) {
      const oldest = timestamps[0] ?? currentMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + WINDOW_MS - currentMs) / 1000));
      this.requestWindows.set(tenant.id, timestamps);
      return {
        ok: false,
        status: 429,
        tenantId: tenant.id,
        remainingMonthly: Math.max(0, tenant.monthlyQuotaRequests - tenant.usedRequests),
        remainingWindow: 0,
        retryAfterSeconds,
        error: `Rate limit exceeded (${tenant.rpmLimit} req/min). Retry in ${retryAfterSeconds}s.`,
      };
    }

    if (tenant.usedRequests + units > tenant.monthlyQuotaRequests) {
      return {
        ok: false,
        status: 402,
        tenantId: tenant.id,
        remainingMonthly: Math.max(0, tenant.monthlyQuotaRequests - tenant.usedRequests),
        remainingWindow: Math.max(0, tenant.rpmLimit - timestamps.length),
        error: `Monthly quota exhausted (${tenant.usedRequests}/${tenant.monthlyQuotaRequests}).`,
      };
    }

    timestamps.push(currentMs);
    this.requestWindows.set(tenant.id, timestamps);
    tenant.usedRequests += units;

    const costUsd = Number(((units / 1000) * tenant.pricePerThousandUsd).toFixed(6));
    return {
      ok: true,
      status: 200,
      tenantId: tenant.id,
      remainingMonthly: tenant.monthlyQuotaRequests - tenant.usedRequests,
      remainingWindow: tenant.rpmLimit - timestamps.length,
      costUsd,
    };
  }

  // Pure helper so the UI can trigger a real metered call for a selected tenant without exposing secrets in URLs.
  meterTenantById(tenantId: string, units = 1): MeterOutcome {
    const tenant = this.tenants.get(tenantId);
    if (!tenant) {
      return { ok: false, status: 401, error: `Unknown tenant ${tenantId}.` };
    }
    return this.meterRequest(tenant.apiKey, units);
  }

  snapshot(): GatewaySnapshot {
    const tenants = [...this.tenants.values()].map((tenant): TenantSnapshot => ({
      id: tenant.id,
      name: tenant.name,
      tier: tenant.tier,
      monthlyQuotaRequests: tenant.monthlyQuotaRequests,
      usedRequests: tenant.usedRequests,
      usagePercent: Number(((tenant.usedRequests / tenant.monthlyQuotaRequests) * 100).toFixed(1)),
      estimatedSpendUsd: Number(((tenant.usedRequests / 1000) * tenant.pricePerThousandUsd).toFixed(2)),
      rpmLimit: tenant.rpmLimit,
      keyPrefix: tenant.keyPrefix,
      keyRotatedAt: tenant.keyRotatedAt,
      failedWebhooks: this.webhooks.filter((w) => w.tenantId === tenant.id && w.statusCode >= 400).length,
    }));
    return {
      tenants,
      webhooks: [...this.webhooks],
      auditLog: [...this.auditLog],
    };
  }

  // Execute one of the 4 MCP tools and return either a structured payload or a tool error string.
  callTool(name: string, rawArgs: Record<string, unknown>): { ok: true; data: unknown } | { ok: false; error: string } {
    switch (name) {
      case TOOL_NAMES.checkTenantUsage:
        return this.handleCheckTenantUsage(rawArgs);
      case TOOL_NAMES.inspectWebhookDeliveries:
        return this.handleInspectWebhooks(rawArgs);
      case TOOL_NAMES.updateRateLimit:
        return this.handleUpdateRateLimit(rawArgs);
      case TOOL_NAMES.rotateTenantKey:
        return this.handleRotateTenantKey(rawArgs);
      default:
        return { ok: false, error: `Unknown tool: ${name}` };
    }
  }

  private handleCheckTenantUsage(args: Record<string, unknown>): { ok: true; data: unknown } | { ok: false; error: string } {
    const tenantId = typeof args.tenantId === 'string' && args.tenantId.trim() ? args.tenantId.trim() : undefined;
    const all = this.snapshot().tenants;
    if (!tenantId) {
      return { ok: true, data: { tenants: all } };
    }
    const found = all.find((tenant) => tenant.id === tenantId);
    if (!found) {
      return { ok: false, error: `No tenant found with id "${tenantId}". Known tenants: ${all.map((t) => t.id).join(', ')}.` };
    }
    return { ok: true, data: found };
  }

  private handleInspectWebhooks(args: Record<string, unknown>): { ok: true; data: unknown } | { ok: false; error: string } {
    const tenantId = typeof args.tenantId === 'string' && args.tenantId.trim() ? args.tenantId.trim() : undefined;
    const status = typeof args.status === 'string' ? args.status : 'all';
    if (status !== 'all' && status !== 'failed' && status !== 'succeeded') {
      return { ok: false, error: 'status must be one of "all", "failed", or "succeeded".' };
    }
    if (tenantId && !this.tenants.has(tenantId)) {
      return { ok: false, error: `No tenant found with id "${tenantId}".` };
    }
    const deliveries = this.webhooks.filter((item) => {
      if (tenantId && item.tenantId !== tenantId) {
        return false;
      }
      if (status === 'failed') {
        return item.statusCode >= 400;
      }
      if (status === 'succeeded') {
        return item.statusCode < 400;
      }
      return true;
    });
    return { ok: true, data: { count: deliveries.length, deliveries } };
  }

  private handleUpdateRateLimit(args: Record<string, unknown>): { ok: true; data: unknown } | { ok: false; error: string } {
    const tenantId = typeof args.tenantId === 'string' ? args.tenantId.trim() : '';
    const tenant = this.tenants.get(tenantId);
    if (!tenant) {
      return { ok: false, error: `No tenant found with id "${tenantId}".` };
    }
    const rpmLimit = Number(args.rpmLimit);
    if (!Number.isInteger(rpmLimit) || rpmLimit < 1 || rpmLimit > 10_000) {
      return { ok: false, error: 'rpmLimit must be an integer between 1 and 10000.' };
    }
    const previousRpm = tenant.rpmLimit;
    tenant.rpmLimit = rpmLimit;
    const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : 'Operator adjustment';
    this.recordAudit('update_rate_limit', tenant.id, `RPM ${previousRpm} → ${rpmLimit} (${reason})`);
    return { ok: true, data: { tenantId: tenant.id, previousRpm, rpmLimit, reason } };
  }

  private handleRotateTenantKey(args: Record<string, unknown>): { ok: true; data: unknown } | { ok: false; error: string } {
    const tenantId = typeof args.tenantId === 'string' ? args.tenantId.trim() : '';
    const tenant = this.tenants.get(tenantId);
    if (!tenant) {
      return { ok: false, error: `No tenant found with id "${tenantId}".` };
    }
    const previousKeyPrefix = tenant.keyPrefix;
    const next = makeKey();
    tenant.apiKey = next.apiKey;
    tenant.keyPrefix = next.keyPrefix;
    tenant.keyRotatedAt = new Date(this.now()).toISOString();
    const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : 'Operator rotation';
    this.recordAudit('rotate_tenant_key', tenant.id, `Key ${previousKeyPrefix} → ${tenant.keyPrefix} (${reason})`);
    return {
      ok: true,
      data: {
        tenantId: tenant.id,
        previousKeyPrefix,
        newKeyPrefix: tenant.keyPrefix,
        rotatedAt: tenant.keyRotatedAt,
        reason,
      },
    };
  }

  private recordAudit(action: string, tenantId: string, summary: string): void {
    this.auditLog.unshift({
      id: `aud_${this.auditLog.length + 1}`,
      timestamp: new Date(this.now()).toISOString(),
      action,
      tenantId,
      summary,
    });
  }
}
