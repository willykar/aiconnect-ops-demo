// HTTP server hosting the MCP endpoint (/api/mcp), live console snapshot (/api/state),
// and metered gateway endpoint (/api/meter).

import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { handleMcpRequest } from './mcpServer.ts';
import type { GatewayStore } from './store.ts';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(response: ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>): void {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  response.end(JSON.stringify(body));
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) {
    return {};
  }
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Request body must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

async function handleMeter(store: GatewayStore, request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.method !== 'POST') {
    sendJson(response, 405, { error: 'Use POST /api/meter.' });
    return;
  }
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(request);
  } catch {
    sendJson(response, 400, { error: 'Malformed JSON body.' });
    return;
  }

  const units = body.units === undefined ? 1 : Number(body.units);
  const apiKeyHeader = request.headers['x-api-key'];
  const apiKey = Array.isArray(apiKeyHeader) ? apiKeyHeader[0] : apiKeyHeader;

  const outcome = apiKey
    ? store.meterRequest(apiKey, units)
    : typeof body.tenantId === 'string'
      ? store.meterTenantById(body.tenantId, units)
      : store.meterRequest(undefined, units);

  const headers: Record<string, string> = {};
  if (outcome.retryAfterSeconds !== undefined) {
    headers['retry-after'] = String(outcome.retryAfterSeconds);
  }
  sendJson(response, outcome.status, outcome, headers);
}

async function serveStatic(pathname: string, response: ServerResponse): Promise<void> {
  const distDir = resolve(process.cwd(), 'dist');
  const target = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const fullPath = resolve(distDir, target);
  if (!fullPath.startsWith(distDir)) {
    sendJson(response, 403, { error: 'Forbidden' });
    return;
  }
  try {
    const data = await readFile(fullPath);
    const type = CONTENT_TYPES[extname(fullPath)] ?? 'application/octet-stream';
    response.writeHead(200, { 'content-type': type }).end(data);
  } catch {
    try {
      const indexHtml = await readFile(join(distDir, 'index.html'));
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(indexHtml);
    } catch {
      sendJson(response, 404, { error: 'Frontend not built yet. Run npm run dev or npm run build.' });
    }
  }
}

export function createGatewayServer(store: GatewayStore): Server {
  return createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');

    const run = async () => {
      if (pathname === '/api/mcp') {
        await handleMcpRequest(store, request, response);
        return;
      }
      if (pathname === '/api/state' && request.method === 'GET') {
        sendJson(response, 200, store.snapshot());
        return;
      }
      if (pathname === '/api/meter') {
        await handleMeter(store, request, response);
        return;
      }
      await serveStatic(pathname, response);
    };

    run().catch((error: unknown) => {
      console.error(error);
      if (!response.headersSent) {
        sendJson(response, 500, { error: 'Internal server error' });
      }
    });
  });
}
