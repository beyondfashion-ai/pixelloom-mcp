import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PixelloomClient } from '../client.js';
import { registerReadTool } from './shared.js';

export function registerPricingTools(server: McpServer, client: PixelloomClient): void {
  registerReadTool(server, 'get_pricing', 'Read current Pixelloom render pricing, credit packs, dimensions, and payment terms.', {}, async () => {
    const { data } = await client.request('GET', '/pricing', undefined, {}, true);
    return data;
  });
}
