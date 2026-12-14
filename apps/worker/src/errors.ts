import { Data, Schema } from 'effect';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

// Domain errors carried in the Effect error channel; `run` in ./http maps them
// onto the JSON error envelope. AuthError keeps the historical { code, message,
// status } shape so wire responses are unchanged.
export class AuthError extends Data.TaggedError('AuthError')<{
  code: string;
  message: string;
  status: ContentfulStatusCode;
}> {}

export class ValidationError extends Data.TaggedError('ValidationError')<{
  code: 'invalid_json' | 'invalid_request';
  message: string;
}> {}

export class DbError extends Data.TaggedError('DbError')<{
  cause: unknown;
}> {}

export class StubError extends Data.TaggedError('StubError')<{
  op: string;
  cause: unknown;
}> {}

export class RateLimited extends Schema.TaggedError<RateLimited>()('RateLimited', {}) {}
