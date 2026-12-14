import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PixelloomClient } from '../client.js';
import { registerTool } from './shared.js';

const input = {
  content_type: z.enum(['image/png', 'image/jpeg', 'image/webp']).describe('Image MIME type. Maximum size: 20 MiB.'),
  image_base64: z.string().optional().describe('Base64 encoded image bytes. Do not pass a URL.'),
  file_name: z.string().optional().describe('Relative file name inside PIXELLOOM_INPUT_DIR. Absolute paths, .. traversal, and symlinks escaping that directory are rejected.'),
};

export function registerUploadTools(server: McpServer, client: PixelloomClient): void {
  registerTool(server, 'upload_image', 'Upload a PNG, JPEG, or WebP image (1 byte–20 MiB) to Pixelloom. The image must not contain people. Provide image_base64 or a relative file_name under PIXELLOOM_INPUT_DIR; URL fetching and arbitrary file reads are not supported. A completed credit purchase is required by the API before uploads. The server sends the exact Content-Type, Content-Length, and If-None-Match: * headers required by the presigned S3 PUT.', input, async (args) => {
    if ((args.image_base64 === undefined) === (args.file_name === undefined)) throw new Error('Provide exactly one of image_base64 or file_name.');
    const uploadInput = args as { image_base64?: string; file_name?: string; content_type: 'image/png' | 'image/jpeg' | 'image/webp' };
    const bytes = await client.imageBytes(uploadInput);
    return client.upload(uploadInput.content_type, bytes);
  }, { destructiveHint: false, openWorldHint: true });
}
