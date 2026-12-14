import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PixelloomClient } from './client.js';
import { registerAccountTools } from './tools/account.js';
import { registerPricingTools } from './tools/pricing.js';
import { registerUploadTools } from './tools/upload.js';
import { registerRenderTools } from './tools/render.js';

export type ServerOptions = {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
};

export function createServer(options: ServerOptions = {}): McpServer {
  const env = options.env ?? process.env;
  const allowPaid = env.PIXELLOOM_ALLOW_PAID === '1';
  const rawMax = Number(env.PIXELLOOM_MAX_RENDERS_PER_SESSION ?? '3');
  const maxRenders = Number.isInteger(rawMax) && rawMax >= 0 ? rawMax : 3;
  const client = new PixelloomClient({
    apiKey: env.PIXELLOOM_API_KEY,
    baseUrl: env.PIXELLOOM_BASE_URL,
    inputDir: env.PIXELLOOM_INPUT_DIR,
    fetchImpl: options.fetchImpl,
  });
  const server = new McpServer({ name: 'io.github.beyondfashion-ai/pixelloom', version: '0.1.0' });
  registerAccountTools(server, client);
  registerPricingTools(server, client);
  registerUploadTools(server, client);
  registerRenderTools(server, client, { allowPaid, maxRenders });
  return server;
}
