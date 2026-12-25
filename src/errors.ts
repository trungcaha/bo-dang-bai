import { NotEnoughScopes } from '@gitroom/nestjs-libraries/integrations/social.abstract';

// Contract §3: every error is {"error": {"kind", "message", ...extra}}.
// MUSE branches on `kind`, never on the HTTP status.
export type ErrorKind =
  | 'refresh-token'
  | 'bad-body'
  | 'retry'
  | 'uncertain'
  | 'missing-app'
  | 'forbidden'
  | 'not-found'
  | 'invalid-request';

export const STATUS_BY_KIND: Record<ErrorKind, number> = {
  'refresh-token': 401,
  'bad-body': 422,
  retry: 503,
  uncertain: 504,
  'missing-app': 409,
  forbidden: 403,
  'not-found': 404,
  'invalid-request': 400,
};

export class ContractError extends Error {
  constructor(
    public readonly kind: ErrorKind,
    message: string,
    public readonly extra: Record<string, unknown> = {}
  ) {
    super(message);
  }

  toJSON() {
    return { error: { kind: this.kind, message: this.message, ...this.extra } };
  }
}

export function isPreConnectError(err: any): boolean {
  const code = String(err?.code || err?.cause?.code || '');
  return /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN)$/.test(code);
}

/**
 * Maps what a Postiz provider throws to a contract error. Providers classify
 * platform answers with handleErrors and throw ApplicationFailure subclasses
 * (stubs/temporalio-activity.ts keeps `type`): refresh_token, bad_body,
 * disconnect, published_with_error. During `/post`, once we call the platform,
 * any unclassified drop/timeout/crash may happen after the platform accepted
 * the post, so it becomes `uncertain` instead of `retry`.
 */
export function fromProviderError(err: any, opts?: { duringPost?: boolean }): ContractError {
  if (err instanceof ContractError) return err;
  const message = String(err?.message || err || 'Unknown Error');
  switch (err?.type) {
    case 'refresh_token':
    case 'disconnect':
      return new ContractError('refresh-token', message);
    case 'bad_body':
      return new ContractError('bad-body', message);
    case 'published_with_error': {
      const d = err?.details?.[0] || {};
      return new ContractError('bad-body', message, {
        postId: d.releaseId || err.releaseId || '',
        releaseURL: d.releaseURL || err.releaseURL || '',
      });
    }
  }
  // NotEnoughScopes is a plain object with a message, not an Error.
  if (err instanceof NotEnoughScopes) {
    return new ContractError('bad-body', message);
  }
  if (/ETELEGRAM:\s*(400|401|404)\b/i.test(message)) {
    return new ContractError('bad-body', message);
  }
  if (opts?.duringPost && !isPreConnectError(err)) {
    return new ContractError('uncertain', message);
  }
  return new ContractError('retry', message);
}
