import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PixelloomClient } from '../client.js';
import { DEFAULT_POLL_AFTER_S } from '../policy.js';
import { PixelloomError } from '../errors.js';
import { registerReadTool, registerTool } from './shared.js';
import { registerDownloadTools } from './download.js';

const createInput = {
  mode: z.enum(['t2v', 'i2v', 'flf2v']),
  prompt: z.string().max(1500),
  orientation: z.enum(['landscape', 'portrait']),
  first_frame: z.string().optional(),
  last_frame: z.string().optional(),
  seed: z.number().int().min(0).max(2147483647).optional(),
  metadata: z.record(z.string(), z.string()).optional(),
  confirm_charge: z.literal(true).describe('Required confirmation: this paid render deducts 10 credits.'),
  idempotency_key: z.string().regex(/^[A-Za-z0-9_-]{22,128}$/).optional().describe('Supply the returned key only to retry this exact render with identical inputs.'),
};

type RenderInput = {
  mode: 't2v' | 'i2v' | 'flf2v'; prompt: string; orientation: 'landscape' | 'portrait';
  first_frame?: string; last_frame?: string; seed?: number; metadata?: Record<string, string>;
  confirm_charge: true; idempotency_key?: string;
};

export function registerRenderTools(server: McpServer, client: PixelloomClient, config: { allowPaid: boolean; maxRenders: number }): void {
  const logicalRenders = new Map<string, string>();
  registerTool(server, 'create_render', 'Submit one paid Pixelloom render. Off by default: the user must set PIXELLOOM_ALLOW_PAID=1 in the server environment first. This deducts 10 credits per the published pricing (verify current pricing with get_pricing). Requires confirm_charge: true. Returns immediately with id, status, poll_after_s, and idempotency_key; call get_render later to poll. Use the same returned key and identical request body after an uncertain response. A 409 idempotency_conflict must be resolved by checking the original request; never retry with a new key. Failed renders are not recreated automatically. Prompts should be English and mode-specific: t2v uses “### Segment 1” and “pictures: none”; i2v describes <Picture 1> as the first frame; flf2v describes <Picture 1> as first and <Picture 2> as last, with continuous action. Time cues use [at Xs] from 0 to about 5.17 seconds. Pixelloom accepts no other picture references. Input images must not contain people.', createInput, async (argsRaw) => {
    if (!config.allowPaid) throw new PixelloomError(403, 'paid_renders_disabled', 'Paid render creation is off by default. Tell the user that create_render deducts 10 credits from their Pixelloom account, and that to allow it they must set PIXELLOOM_ALLOW_PAID=1 in the MCP server environment and restart the server. Do not retry until they have done so.');
    const args = argsRaw as RenderInput;
    if ((args.mode === 'i2v' || args.mode === 'flf2v') && !args.first_frame) throw new PixelloomError(400, 'invalid_request', 'first_frame is required for i2v and flf2v.', undefined, 'first_frame');
    if (args.mode !== 'flf2v' && args.last_frame) throw new PixelloomError(400, 'invalid_request', 'last_frame is supported only for flf2v.', undefined, 'last_frame');
    if (args.mode === 'flf2v' && !args.last_frame) throw new PixelloomError(400, 'invalid_request', 'last_frame is required for flf2v.', undefined, 'last_frame');
    if (args.mode === 't2v' && args.prompt.length < 1) throw new PixelloomError(400, 'invalid_request', 't2v prompt must not be empty.', undefined, 'prompt');
    if (args.metadata && (Object.keys(args.metadata).length > 16 || new TextEncoder().encode(JSON.stringify(args.metadata)).byteLength > 2048)) throw new PixelloomError(400, 'invalid_request', 'metadata must contain at most 16 string values and be no larger than 2 KB.', undefined, 'metadata');

    const body = { mode: args.mode, prompt: args.prompt, orientation: args.orientation,
      ...(args.first_frame === undefined ? {} : { first_frame: args.first_frame }),
      ...(args.last_frame === undefined ? {} : { last_frame: args.last_frame }),
      ...(args.seed === undefined ? {} : { seed: args.seed }),
      ...(args.metadata === undefined ? {} : { metadata: args.metadata }) };
    const key = args.idempotency_key ?? client.newIdempotencyKey();
    try {
      const fingerprint = createHash('sha256').update(JSON.stringify(body)).digest('hex');
      const existing = logicalRenders.get(key);
      if (existing !== undefined && existing !== fingerprint) throw new PixelloomError(409, 'idempotency_conflict', 'This idempotency_key was already used with a different request body.');
      if (existing === undefined && logicalRenders.size >= config.maxRenders) throw new PixelloomError(429, 'session_render_limit', `This process reached its paid render limit (${config.maxRenders}).`);
      if (existing === undefined) logicalRenders.set(key, fingerprint);
      const { data } = await client.request<Record<string, unknown>>('POST', '/renders', body, { 'Idempotency-Key': key });
      return { ...data, idempotency_key: key, poll_after_s: numeric(data.poll_after_s) ?? DEFAULT_POLL_AFTER_S };
    } catch (error) {
      const original = error instanceof PixelloomError
        ? error
        : new PixelloomError(0, 'client_error', error instanceof Error ? error.message : 'Pixelloom request failed.');
      const outcomeUnknown = original.code !== 'session_render_limit' && (original.status === 0 || original.status >= 500);
      throw new PixelloomError(original.status, original.code, original.message, original.retryAfterSeconds,
        original.param, original.category, key,
        original.status === 429
          ? `Rate limited. Wait retry_after_s if given, then retry create_render with the same key (idempotency_key: "${key}") and identical inputs. Do not generate a new key.`
          : outcomeUnknown
          ? `The outcome is unknown. Retry create_render with the same key (idempotency_key: "${key}") and identical inputs. Do not generate a new key.`
          : `This request was rejected. Do not retry it under a new key. Fix the cause first. The key was: ${key}`);
    }
  }, { destructiveHint: false, idempotentHint: false, openWorldHint: true });

  registerReadTool(server, 'get_render', 'Read the current render status, error code/category, refund status/reference, output metadata, and next polling hint. Poll after poll_after_s or Retry-After; default interval is 15 seconds. Do not submit a replacement render when one fails.', { id: z.string().regex(/^rnd_[A-Za-z0-9]+$/) }, async ({ id }) => {
    const safeId = encodeURIComponent(String(id));
    const { data, response } = await client.request<Record<string, unknown>>('GET', `/renders/${safeId}`, undefined, {}, true);
    return { ...data, next_poll_after_s: retryHeader(response.headers) ?? numeric(data.poll_after_s) ?? DEFAULT_POLL_AFTER_S };
  });

  registerDownloadTools(server, client);
}

function numeric(value: unknown): number | undefined { return typeof value === 'number' && Number.isFinite(value) ? value : undefined; }
function retryHeader(headers: Headers): number | undefined { const value = headers.get('retry-after'); if (value === null) return undefined; const n = Number(value); return Number.isFinite(n) && n >= 0 ? n : undefined; }
