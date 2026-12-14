// Gateway Ops Console: displays live tenant quota/RPM state, lets an operator fire real metered requests
// against /api/meter, and embeds AiChatInline wired to /api/mcp with tool approval enabled.

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ApprovalMode, ApprovalPolicy, ToolCall } from '@tensorpass/aiconnect';
import { AiChatInline } from '@tensorpass/aiconnect-react';
import type { ApprovalDetails, ChatTurn } from '@tensorpass/aiconnect-react';
import type { GatewaySnapshot, MeterOutcome } from '../server/store.ts';

const SYSTEM_PROMPT = [
  'You are the Platform Ops assistant for the TensorPass Gateway Ops Console.',
  'Use check_tenant_usage and inspect_webhook_deliveries to answer questions about tenant quotas, spend, rate limits, and webhook failures.',
  'Only call update_rate_limit or rotate_tenant_key when the operator explicitly asks to change a rate limit or rotate a key.',
  'Keep answers concise and grounded in tool output.',
].join(' ');

const SUGGESTIONS = [
  'Which tenants are closest to their monthly quota?',
  'Show all failed billing webhooks and why they failed',
  'Raise acme-prod rate limit to 20 RPM for their launch',
  'Rotate the API key for globex-staging',
];

const TOOL_LABELS: Record<string, string> = {
  check_tenant_usage: 'Checking tenant usage & quota',
  inspect_webhook_deliveries: 'Inspecting webhook deliveries',
  update_rate_limit: 'Updating tenant RPM limit',
  rotate_tenant_key: 'Rotating tenant API key',
};

export function App() {
  const [snapshot, setSnapshot] = useState<GatewaySnapshot | null>(null);
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>('ask');
  const [meterNotice, setMeterNotice] = useState<Record<string, string>>({});

  const refreshState = useCallback(async () => {
    const response = await fetch('/api/state');
    if (response.ok) {
      setSnapshot((await response.json()) as GatewaySnapshot);
    }
  }, []);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  const sendMeteredRequest = async (tenantId: string) => {
    const response = await fetch('/api/meter', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId, units: 1 }),
    });
    const outcome = (await response.json()) as MeterOutcome;
    const text = outcome.ok
      ? `200 OK · ${outcome.remainingWindow} RPM left · $${outcome.costUsd?.toFixed(4)}`
      : `${outcome.status} ${outcome.error ?? 'Rejected'}`;
    setMeterNotice((prev) => ({ ...prev, [tenantId]: text }));
    await refreshState();
  };

  // Site policy: destructive key rotation always requires operator confirmation even in Auto/Trust mode.
  const approval = useMemo<ApprovalPolicy>(() => ({
    mode: approvalMode,
    rules: [
      { tool: 'rotate_tenant_key', effect: 'ask' },
      { tool: 'update_rate_limit', effect: 'ask' },
    ],
  }), [approvalMode]);

  const approvalDetails = useCallback<ApprovalDetails>((call: ToolCall) => {
    const tenantId = String(call.arguments.tenantId ?? '');
    const tenant = snapshot?.tenants.find((item) => item.id === tenantId);

    if (call.name === 'update_rate_limit') {
      return (
        <div className="ops-approval-card">
          <strong>{tenant?.name ?? tenantId}</strong>
          <span>
            RPM limit: {tenant ? `${tenant.rpmLimit} → ` : ''}
            <strong>{String(call.arguments.rpmLimit)} req/min</strong>
          </span>
          {call.arguments.reason ? <span>Reason: {String(call.arguments.reason)}</span> : null}
        </div>
      );
    }

    if (call.name === 'rotate_tenant_key') {
      return (
        <div className="ops-approval-card ops-approval-danger">
          <strong>Destructive key rotation for {tenant?.name ?? tenantId}</strong>
          <span>Current prefix: <code>{tenant?.keyPrefix ?? 'unknown'}</code> will be revoked immediately.</span>
          {call.arguments.reason ? <span>Reason: {String(call.arguments.reason)}</span> : null}
        </div>
      );
    }

    return null;
  }, [snapshot]);

  // Refresh the live dashboard whenever a mutating tool finishes inside the chat.
  const renderToolResults = useCallback((turn: ChatTurn) => {
    const mutated = turn.tools.some(
      (activity) => (activity.call.name === 'update_rate_limit' || activity.call.name === 'rotate_tenant_key')
        && activity.result !== null,
    );
    if (mutated) {
      queueMicrotask(() => {
        void refreshState();
      });
    }
    return null;
  }, [refreshState]);

  return (
    <div className="ops-shell">
      <header className="ops-header">
        <div>
          <span className="ops-badge">AI Connect + MCP + Tool Approval</span>
          <h1>Gateway Ops Console</h1>
          <p className="ops-subtitle">
            Metered tenant quotas, billing webhook inspection, and human-approved gateway mutations via{' '}
            <code>@tensorpass/aiconnect</code>.
          </p>
        </div>
        <div className="ops-mode-bar" role="group" aria-label="Tool approval mode">
          <span className="ops-mode-label">Approval mode:</span>
          {(['ask', 'auto', 'trust'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className={approvalMode === mode ? 'ops-mode-btn active' : 'ops-mode-btn'}
              onClick={() => setApprovalMode(mode)}
            >
              {mode}
            </button>
          ))}
        </div>
      </header>

      <main className="ops-grid">
        <section className="ops-column" aria-label="Tenants and audit log">
          <div className="ops-section-head">
            <h2>Metered Tenants</h2>
            <button type="button" className="ops-refresh-btn" onClick={() => void refreshState()}>
              Refresh
            </button>
          </div>

          <div className="ops-tenant-list">
            {snapshot?.tenants.map((tenant) => (
              <article key={tenant.id} className="ops-card">
                <div className="ops-card-top">
                  <div>
                    <h3>{tenant.name}</h3>
                    <code className="ops-tenant-id">{tenant.id}</code>
                  </div>
                  <span className={`ops-tier ops-tier-${tenant.tier}`}>{tenant.tier}</span>
                </div>

                <div className="ops-metrics">
                  <div>
                    <span className="ops-label">Quota</span>
                    <strong>
                      {tenant.usedRequests.toLocaleString()} / {tenant.monthlyQuotaRequests.toLocaleString()}
                    </strong>
                    <span className="ops-muted"> ({tenant.usagePercent}%)</span>
                  </div>
                  <div>
                    <span className="ops-label">Rate limit</span>
                    <strong>{tenant.rpmLimit} RPM</strong>
                  </div>
                  <div>
                    <span className="ops-label">Key prefix</span>
                    <code>{tenant.keyPrefix}</code>
                  </div>
                  <div>
                    <span className="ops-label">Failed webhooks</span>
                    <strong className={tenant.failedWebhooks > 0 ? 'ops-warn' : ''}>
                      {tenant.failedWebhooks}
                    </strong>
                  </div>
                </div>

                <div className="ops-progress" aria-hidden="true">
                  <div
                    className={tenant.usagePercent >= 90 ? 'ops-progress-fill danger' : 'ops-progress-fill'}
                    style={{ width: `${Math.min(100, tenant.usagePercent)}%` }}
                  />
                </div>

                <div className="ops-card-actions">
                  <button
                    type="button"
                    className="ops-meter-btn"
                    onClick={() => void sendMeteredRequest(tenant.id)}
                  >
                    Send metered request
                  </button>
                  {meterNotice[tenant.id] ? (
                    <span className="ops-meter-status">{meterNotice[tenant.id]}</span>
                  ) : null}
                </div>
              </article>
            ))}
          </div>

          <div className="ops-audit">
            <h2>Audit Log</h2>
            {snapshot && snapshot.auditLog.length > 0 ? (
              <ul>
                {snapshot.auditLog.map((entry) => (
                  <li key={entry.id}>
                    <code>{entry.action}</code> · <strong>{entry.tenantId}</strong> — {entry.summary}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ops-muted">
                No mutations yet. Ask the assistant to change a rate limit or rotate a key, then approve the card.
              </p>
            )}
          </div>
        </section>

        <section className="ops-chat-column" aria-label="AI Connect Ops Assistant">
          <AiChatInline
            system={SYSTEM_PROMPT}
            mcp="/api/mcp"
            title="Ops Assistant"
            intro="Inspect tenant quotas, check failing webhooks, or request approved gateway changes."
            suggestions={SUGGESTIONS}
            toolLabels={TOOL_LABELS}
            approval={approval}
            approvalDetails={approvalDetails}
            renderToolResults={renderToolResults}
            credit
          />
        </section>
      </main>
    </div>
  );
}
