export const DEFAULT_API_BASE = 'https://pixelloom.dev/v1';
export const USER_AGENT = '@pixelloom/mcp-server/0.1.0';
export const DEFAULT_POLL_AFTER_S = 15;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
export const MAX_READ_ATTEMPTS = 3;

export function retryAfter(headers: Headers): number | undefined {
  const value = headers.get('retry-after');
  if (value === null || value.trim() === '') return undefined;
  const seconds = Number(value.trim());
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

export function sleep(seconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}
