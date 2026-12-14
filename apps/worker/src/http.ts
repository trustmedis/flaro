import { Effect } from 'effect';
import type { Context } from 'hono';
import { z } from 'zod';
import { dbLive } from './db/service';
import type { Db } from './db/service';
import { AuthError, DbError, RateLimited, StubError, ValidationError } from './errors';
import type { AppEnv } from './env';

export type AppError = AuthError | ValidationError | DbError | StubError | RateLimited;

export const errorResponse = (c: Context<AppEnv>, error: AppError): Response => {
  switch (error._tag) {
    case 'AuthError':
      return c.json({ error: { code: error.code, message: error.message } }, error.status);
    case 'ValidationError':
      return c.json({ error: { code: error.code, message: error.message } }, 400);
    case 'RateLimited':
      return c.json({ error: { code: 'rate_limited', message: 'publish rate limit reached' } }, 429);
    case 'StubError':
      console.error('durable object rpc failed', error.op, error.cause);
      return c.json({ error: { code: 'upstream_error', message: 'realtime backend unavailable' } }, 502);
    case 'DbError':
      console.error('database error', error.cause);
      return c.json({ error: { code: 'internal', message: 'internal error' } }, 500);
  }
};

// Request boundary: handlers produce `Effect<Response, AppError, Db>`; run()
// injects the per-request Drizzle client and renders expected failures as
// JSON. Defects still reject to Hono's onError.
export const run = (c: Context<AppEnv>, effect: Effect.Effect<Response, AppError, Db>): Promise<Response> =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(dbLive(c.env.DB)),
      Effect.catch((error) => Effect.sync(() => errorResponse(c, error))),
    ),
  );

// Wrap a Durable Object RPC, mapping the DO's 'rate_limited' string error into
// RateLimited and everything else into StubError.
export const doCall = <A>(op: string, f: () => Promise<A>) =>
  Effect.tryPromise({
    try: f,
    catch: (cause) =>
      cause instanceof Error && cause.message === 'rate_limited'
        ? new RateLimited()
        : new StubError({ op, cause }),
  });

// Parse + validate a JSON request body; failures map to the same 400 envelopes
// the global onError used to produce.
export const parseBody = <S extends z.ZodTypeAny>(
  c: Context<AppEnv>,
  schema: S,
): Effect.Effect<z.output<S>, ValidationError> =>
  Effect.tryPromise({
    try: () => c.req.json(),
    catch: () => new ValidationError({ code: 'invalid_json', message: 'request body is not valid JSON' }),
  }).pipe(
    Effect.flatMap((raw) =>
      Effect.try({
        try: () => schema.parse(raw),
        catch: () => new ValidationError({ code: 'invalid_request', message: 'request failed validation' }),
      })),
  );
