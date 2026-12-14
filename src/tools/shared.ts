import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ZodRawShape } from 'zod';
import { asError } from '../errors.js';

export type ToolHandler = (args: any) => Promise<unknown>;

export function registerTool<T extends ZodRawShape>(server: McpServer, name: string, description: string, inputSchema: T, handler: ToolHandler, annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }): void {
  server.registerTool(name, { description, inputSchema, annotations }, (async (args: Record<string, unknown>) => invoke(() => handler(args))) as never);
}

export function registerReadTool<T extends ZodRawShape>(server: McpServer, name: string, description: string, inputSchema: T, handler: ToolHandler): void {
  registerTool(server, name, description, inputSchema, handler, { readOnlyHint: true, destructiveHint: false, openWorldHint: true });
}

async function invoke(handler: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    const result = await handler();
    return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
  } catch (error) {
    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(asError(error)) }] };
  }
}
