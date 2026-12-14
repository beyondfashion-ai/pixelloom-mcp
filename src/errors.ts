export type NormalizedError = {
  code: string;
  message: string;
  retryable: boolean;
  retry_after_s?: number;
  param?: string;
  category?: string;
  idempotency_key?: string;
  retry_hint?: string;
};

export class PixelloomError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterSeconds?: number,
    readonly param?: string,
    readonly category?: string,
    readonly idempotencyKey?: string,
    readonly retryHint?: string,
  ) {
    super(message);
    this.name = 'PixelloomError';
  }

  normalized(): NormalizedError {
    const retryable = this.status === 429 || this.status === 503 || this.status >= 500;
    return {
      code: this.code,
      message: this.message,
      retryable,
      ...(this.retryAfterSeconds === undefined ? {} : { retry_after_s: this.retryAfterSeconds }),
      ...(this.param === undefined ? {} : { param: this.param }),
      ...(this.category === undefined ? {} : { category: this.category }),
      ...(this.idempotencyKey === undefined ? {} : { idempotency_key: this.idempotencyKey }),
      ...(this.retryHint === undefined ? {} : { retry_hint: this.retryHint }),
    };
  }
}

export function asError(value: unknown): NormalizedError {
  if (value instanceof PixelloomError) return value.normalized();
  return {
    code: 'client_error',
    message: value instanceof Error ? value.message : 'Pixelloom request failed.',
    retryable: false,
  };
}
