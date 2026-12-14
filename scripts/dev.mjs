// Starts both the Node MCP/gateway server and the Vite frontend dev server.

import { spawn } from 'node:child_process';

const server = spawn(process.execPath, ['src/server/index.ts'], { stdio: 'inherit' });
const client = spawn(process.execPath, ['node_modules/vite/bin/vite.js'], { stdio: 'inherit' });

function shutdown() {
  server.kill();
  client.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
server.on('exit', (code) => {
  if (code) {
    client.kill();
    process.exit(code);
  }
});
