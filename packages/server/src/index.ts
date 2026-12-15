import { Effect, Result, Schedule } from 'effect';
import { z } from 'zod';
import { publishRequest, publishResponse } from '@internal/realtime-protocol';
import type { PublishRequest } from '@internal/realtime-protocol';

const publishErrorBody = z
  .object({
    error: z.object({ code: z.string(), message: z.string() }).partial(),
  })
  .partial();

export class RealtimeError extends Error {
  code: string;
  status?: number;
  eventId?: string;

  constructor(code: string, message: string, status?: number, eventId?: string) {
    super(message);
    this.name = 'RealtimeError';
    this.code = code;
    this.status = status;
    this.eventId = eventId;
  }
}

export interface RealtimeServerOptions {
  baseUrl: string;
  appId: string;
  apiKey: string;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface PublishOptions {
  channel: string;
  event: string;
  data?: unknown;
}

export class RealtimeServer {
  private baseUrl: string;
  private appId: string;
  private apiKey: string;
  private timeoutMs: number;
  private maxRetries: number;

  constructor(opts: RealtimeServerOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.appId = opts.appId;
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.maxRetries = opts.maxRetries ?? 0;
  }

  async publish(opts: PublishOptions): Promise<{ eventId: string }> {
    const body = publishRequest.parse({
      channel: opts.channel,
      event: opts.event,
      data: opts.data,
    });
    const result = await Effect.runPromise(Effect.result(this.publishEffect(body)));
    if (Result.isFailure(result)) {
      throw result.failure;
    }
    return result.success;
  }

  private publishEffect(body: PublishRequest): Effect.Effect<{ eventId: string }, RealtimeError> {
    const { baseUrl, appId, apiKey, timeoutMs, maxRetries } = this;
    const url = `${baseUrl}/v1/apps/${encodeURIComponent(appId)}/events`;
    const attempt = Effect.gen(function* () {
      const res = yield* Effect.tryPromise({
        try: (signal) =>
          fetch(url, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify(body),
            signal,
          }),
        catch: (error) =>
          new RealtimeError(
            'network_error',
            error instanceof Error ? error.message : 'network error',
          ),
      });

      const json: unknown = yield* Effect.promise(() => res.json().catch(() => null));

      if (!res.ok) {
        const errBody = publishErrorBody.safeParse(json);
        const err = errBody.success ? errBody.data.error : undefined;
        return yield* Effect.fail(
          new RealtimeError(
            err?.code ?? `http_${res.status}`,
            err?.message ?? `publish failed with status ${res.status}`,
            res.status,
          ),
        );
      }
      const parsed = publishResponse.safeParse(json);
      if (!parsed.success) {
        return yield* Effect.fail(
          new RealtimeError('bad_response', 'publish response failed validation', res.status),
        );
      }
      return { eventId: parsed.data.eventId };
    });

    return attempt.pipe(
      // Interrupting the effect aborts the fetch via its signal.
      Effect.timeoutOption(timeoutMs),
      Effect.flatMap((out) =>
        out._tag === 'None'
          ? Effect.fail(
              new RealtimeError('network_error', `publish timed out after ${timeoutMs}ms`),
            )
          : Effect.succeed(out.value),
      ),
      Effect.retry(
        Schedule.min([Schedule.exponential('1 second'), Schedule.spaced('8 seconds')]).pipe(
          Schedule.jittered,
          Schedule.upTo({ times: maxRetries }),
          Schedule.setInputType<RealtimeError>(),
          Schedule.while(
            ({ input }) => input.code === 'network_error' || (input.status ?? 0) >= 500,
          ),
        ),
      ),
    );
  }
}
