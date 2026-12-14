// Stateless Streamable HTTP MCP server exposing the gateway's read-only and approval-gated tools.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { GATEWAY_TOOLS } from './store.ts';
import type { GatewayStore } from './store.ts';

function buildMcpServer(store: GatewayStore): Server {
  const server = new Server(
    { name: 'gateway-ops-console', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: GATEWAY_TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const result = store.callTool(params.name, (params.arguments ?? {}) as Record<string, unknown>);
    if (!result.ok) {
      return {
        isError: true,
        content: [{ type: 'text', text: result.error }],
      };
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(result.data) }],
    };
  });

  return server;
}

export async function handleMcpRequest(
  store: GatewayStore,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const server = buildMcpServer(store);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  response.on('close', () => {
    void transport.close();
    void server.close();
  });

  await server.connect(transport);
  await transport.handleRequest(request, response);
}
