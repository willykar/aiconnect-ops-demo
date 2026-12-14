// Starts the Gateway Ops Console API and MCP server.

import { createGatewayServer } from './httpServer.ts';
import { GatewayStore } from './store.ts';

const port = Number(process.env.PORT ?? 7200);
const store = new GatewayStore();
const server = createGatewayServer(store);

server.listen(port, () => {
  console.log(`Gateway Ops API + MCP listening on http://localhost:${port}`);
});
