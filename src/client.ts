import { randomBytes } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { PixelloomError } from './errors.js';
import { DEFAULT_API_BASE, IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_READ_ATTEMPTS, USER_AGENT, retryAfter, sleep } from './policy.js';

export type ClientOptions = {
  apiKey?: string;
  baseUrl?: string;
  inputDir?: string;
  fetchImpl?: typeof fetch;
};

export class PixelloomClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: ClientOptions = {}) {
    this.baseUrl = (options.baseUrl || DEFAULT_API_BASE).replace(/\/+$/, '');
    const base = new URL(this.baseUrl);
    const localHttpHosts = new Set(['localhost', '127.0.0.1', '::1']);
    const hostname = base.hostname.replace(/^\[|\]$/g, '');
    if (base.protocol !== 'https:' && !(base.protocol === 'http:' && localHttpHosts.has(hostname))) {
      throw new PixelloomError(400, 'invalid_configuration', 'PIXELLOOM_BASE_URL must use HTTPS (HTTP is allowed only for localhost).');
    }
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}, read = false): Promise<{ data: T; response: Response }> {
    const maxAttempts = read ? MAX_READ_ATTEMPTS : 1;
    for (let attempt = 1; ; attempt++) {
      const requestHeaders = new Headers({ Accept: 'application/json', 'User-Agent': USER_AGENT, ...headers });
      if (this.options.apiKey) requestHeaders.set('X-API-Key', this.options.apiKey);
      if (body !== undefined) requestHeaders.set('Content-Type', 'application/json');
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.baseUrl}${path}`, {
          method,
          headers: requestHeaders,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch {
        throw new PixelloomError(0, 'network_error', 'Pixelloom could not be reached. For a render retry, reuse the returned idempotency_key and identical inputs.');
      }
      const data = await parseBody(response);
      if (response.ok) return { data: data as T, response };
      const error = makeApiError(response, data);
      if (!read || attempt >= maxAttempts || (response.status !== 429 && response.status !== 503)) throw error;
      if ((error.retryAfterSeconds ?? 15) > 60) throw error;
      await sleep(error.retryAfterSeconds ?? 15);
    }
  }

  async upload(contentType: string, bytes: Uint8Array): Promise<{ upload_id: string; bytes: number; content_type: string; expires_at: string }> {
    if (!IMAGE_TYPES.has(contentType)) throw new PixelloomError(400, 'invalid_image', 'Image must be PNG, JPEG, or WebP.');
    if (bytes.byteLength < 1 || bytes.byteLength > MAX_IMAGE_BYTES) throw new PixelloomError(400, 'invalid_image', 'Image must be between 1 byte and 20 MiB.');
    const { data } = await this.request<UploadSlot>('POST', '/uploads', { content_type: contentType, bytes: bytes.byteLength });
    if (!data.url || !data.upload_id || !data.fields) throw new PixelloomError(502, 'invalid_upload_response', 'Pixelloom returned an invalid upload response.');
    const s3Headers = new Headers({
      'Content-Type': data.fields['Content-Type'] ?? contentType,
      'Content-Length': String(bytes.byteLength),
      'If-None-Match': data.fields['If-None-Match'] ?? '*',
      'User-Agent': USER_AGENT,
    });
    let put: Response;
    try {
      put = await this.fetchImpl(data.url, { method: 'PUT', headers: s3Headers, body: bytes as BodyInit });
    } catch {
      throw new PixelloomError(502, 'upload_failed', 'The image upload did not complete. Retry the upload tool.');
    }
    if (!put.ok) throw new PixelloomError(502, 'upload_failed', `The image upload failed with status ${put.status}.`);
    return { upload_id: data.upload_id, bytes: bytes.byteLength, content_type: contentType, expires_at: data.expires_at };
  }

  async imageBytes(input: { image_base64?: string; file_name?: string; content_type: string }): Promise<Uint8Array> {
    if (input.image_base64 !== undefined) {
      const value = input.image_base64.replace(/^data:[^,]+,/, '');
      if (value.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 4) throw new PixelloomError(400, 'invalid_image', 'Image must not exceed 20 MiB.');
      const bytes = Buffer.from(value, 'base64');
      if (!bytes.byteLength || bytes.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) throw new PixelloomError(400, 'invalid_image', 'image_base64 must contain valid base64 image data.');
      return new Uint8Array(bytes);
    }
    if (!input.file_name || !this.options.inputDir) throw new PixelloomError(400, 'invalid_image', 'Set PIXELLOOM_INPUT_DIR and provide a file_name, or provide image_base64.');
    if (isAbsolute(input.file_name) || input.file_name.split(/[\\/]/).includes('..')) throw new PixelloomError(400, 'invalid_image', 'file_name must stay inside PIXELLOOM_INPUT_DIR.');
    try {
      const root = await realpath(this.options.inputDir);
      const target = await realpath(resolve(root, input.file_name));
      const rel = relative(root, target);
      if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new PixelloomError(400, 'invalid_image', 'file_name resolves outside PIXELLOOM_INPUT_DIR.');
      const info = await stat(target);
      if (!info.isFile()) throw new PixelloomError(400, 'invalid_image', 'file_name must resolve to a regular file.');
      if (info.size < 1 || info.size > MAX_IMAGE_BYTES) throw new PixelloomError(400, 'invalid_image', 'Image must be between 1 byte and 20 MiB.');
      return new Uint8Array(await readFile(target));
    } catch (error) {
      if (error instanceof PixelloomError) throw error;
      throw new PixelloomError(400, 'invalid_image', 'file_name could not be read from PIXELLOOM_INPUT_DIR.');
    }
  }

  newIdempotencyKey(): string {
    return randomBytes(16).toString('base64url');
  }
}

type UploadSlot = {
  upload_id: string;
  url: string;
  fields: Record<string, string>;
  expires_at: string;
};

async function parseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return {};
  try { return JSON.parse(text) as unknown; } catch { return { message: 'Pixelloom returned an invalid response.' }; }
}

function makeApiError(response: Response, data: unknown): PixelloomError {
  const root = record(data);
  const detail = record(root.error);
  const code = typeof detail.code === 'string' ? detail.code : statusCode(response.status);
  const message = typeof detail.message === 'string' ? detail.message : `Pixelloom request failed with status ${response.status}.`;
  const param = typeof detail.param === 'string' ? detail.param : undefined;
  const category = typeof detail.category === 'string' ? detail.category : undefined;
  return new PixelloomError(response.status, code, message, retryAfter(response.headers), param, category);
}

function statusCode(status: number): string {
  if (status === 402) return 'payment_required';
  if (status === 409) return 'conflict';
  if (status === 429) return 'rate_limited';
  if (status === 503) return 'unavailable';
  return `http_${status}`;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
