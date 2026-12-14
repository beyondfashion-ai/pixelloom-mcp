import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PixelloomClient } from '../client.js';
import { registerReadTool } from './shared.js';

export function registerAccountTools(server: McpServer, client: PixelloomClient): void {
  registerReadTool(server, 'get_account', 'Read the authenticated Pixelloom account credits, active renders, and limits.', {}, async () => {
    const { data } = await client.request('GET', '/account', undefined, {}, true);
    return data;
  });
}
