import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PixelloomClient } from '../client.js';
import { PixelloomError } from '../errors.js';
import { registerReadTool } from './shared.js';

export function registerDownloadTools(server: McpServer, client: PixelloomClient): void {
  registerReadTool(server, 'get_download_url', 'Get a short-lived output URL for a succeeded render only. The URL expires after 120 seconds; request a new URL if it expires.', { id: z.string().regex(/^rnd_[A-Za-z0-9]+$/) }, async ({ id }) => {
    const safeId = encodeURIComponent(String(id));
    const { data: status } = await client.request<Record<string, unknown>>('GET', `/renders/${safeId}`, undefined, {}, true);
    if (status.status !== 'succeeded') throw new PixelloomError(409, 'output_not_ready', 'A download URL is available only after the render succeeds.');
    const { data } = await client.request('GET', `/renders/${safeId}/download`, undefined, {}, true);
    return data;
  });
}
