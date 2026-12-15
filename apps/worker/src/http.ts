import { Effect } from 'effect';
import type { Context, Input } from 'hono';
import type { z } from 'zod';
import { dbLive } from './db/service';
import type { Db } from './db/service';
import { RateLimited, StubError, ValidationError } from './errors';
import type { AuthError, DbError } from './errors';
import type { AppEnv } from './env';

export type AppError = AuthError | ValidationError | DbError | StubError | RateLimited;

export const errorResponse = (error: AppError): Response => {
  switch (error._tag) {
    case 'AuthError':
      return Response.json(
        { error: { code: error.code, message: error.message } },
        { status: error.status },
      );
    case 'ValidationError':
      return Response.json(
        { error: { code: error.code, message: error.message } },
        { status: 400 },
      );
    case 'RateLimited':
      return Response.json(
        { error: { code: 'rate_limited', message: 'publish rate limit reached' } },
        { status: 429 },
      );
    case 'StubError':
      console.error('durable object rpc failed', error.op, error.cause);
      return Response.json(
        { error: { code: 'upstream_error', message: 'realtime backend unavailable' } },
        { status: 502 },
      );
    case 'DbError':
      console.error('database error', error.cause);
      return Response.json(
        { error: { code: 'internal', message: 'internal error' } },
        { status: 500 },
      );
  }
};

// Request boundary: handlers produce `Effect<Response, AppError, Db>`; run()
// injects the per-request Drizzle client and renders expected failures as
// JSON. Defects still reject to Hono's onError.
export const run = (
  c: Context<AppEnv, string, Input>,
  effect: Effect.Effect<Response, AppError, Db>,
): Promise<Response> =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(dbLive(c.env.DB)),
      Effect.catch((error) => Effect.sync(() => errorResponse(error))),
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
export const parseBody = <S extends z.ZodType<z.output<S>, z.ZodTypeDef, unknown>>(
  c: Context<AppEnv, string, Input>,
  schema: S,
): Effect.Effect<z.output<S>, ValidationError> =>
  Effect.tryPromise({
    try: async (): Promise<z.input<S>> => {
      const body: z.input<S> = await c.req.json();
      return body;
    },
    catch: () =>
      new ValidationError({ code: 'invalid_json', message: 'request body is not valid JSON' }),
  }).pipe(
    Effect.flatMap((raw) => {
      const parsed = schema.safeParse(raw);
      return parsed.success
        ? Effect.succeed(parsed.data)
        : Effect.fail(
            new ValidationError({ code: 'invalid_request', message: 'request failed validation' }),
          );
    }),
  );
