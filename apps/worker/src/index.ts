import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import { z } from 'zod';
import { Effect } from 'effect';
import {
  jsonValue,
  MAX_EVENT_PAYLOAD_BYTES,
  PROTOCOL_VERSION,
  publishRequest,
} from '@internal/realtime-protocol';
import type { JsonValue } from '@internal/realtime-protocol';
import { verifyApiKey, verifySubscriberToken } from './auth';
import { AuthError, ValidationError } from './errors';
import { verifyPusherSignature } from './pusher';
import { eq } from 'drizzle-orm';
import { applications } from './db/schema';
import { q } from './db/service';
import { doCall, run } from './http';
import { registerAdminRoutes } from './admin';
import { ApplicationDO } from './do/application-do';
import type { Env, AppEnv } from './env';

export { ApplicationDO };

const app = new Hono<AppEnv>();

app.onError((err, c) => {
  if (err instanceof AuthError) {
    return c.json({ error: { code: err.code, message: err.message } }, err.status);
  }
  if (err instanceof SyntaxError) {
    return c.json(
      { error: { code: 'invalid_json', message: 'request body is not valid JSON' } },
      400,
    );
  }
  if (err instanceof z.ZodError) {
    return c.json(
      { error: { code: 'invalid_request', message: 'request failed validation' } },
      400,
    );
  }
  console.error('unhandled error', err);
  return c.json({ error: { code: 'internal', message: 'internal error' } }, 500);
});

app.notFound((c) => c.json({ error: { code: 'not_found', message: 'not found' } }, 404));

app.get('/health', (c) => c.json({ ok: true, service: 'flaro', protocol: PROTOCOL_VERSION }));

app.get('/v1/connect', (c) =>
  run(
    c,
    Effect.gen(function* () {
      const token = c.req.query('token');
      if (!token) {
        return yield* new AuthError({
          code: 'missing_token',
          message: 'token query param required',
          status: 401,
        });
      }
      const claims = yield* verifySubscriberToken(token);
      const stub = c.env.APP_DO.get(c.env.APP_DO.idFromName(claims.appId));
      const headers = new Headers(c.req.raw.headers);
      headers.set('x-rth-claims', JSON.stringify(claims));
      headers.delete('authorization');
      const forwarded = new Request(c.req.raw.url, { method: 'GET', headers });
      return yield* doCall('ws.forward', () => stub.fetch(forwarded));
    }),
  ),
);

app.post('/v1/apps/:appId/events', (c) =>
  run(
    c,
    Effect.gen(function* () {
      const auth = yield* verifyApiKey(c.req.header('authorization'), 'events:publish');
      const appId = c.req.param('appId');
      if (auth.applicationId !== appId) {
        return yield* new AuthError({
          code: 'app_mismatch',
          message: 'credentials do not belong to this application',
          status: 403,
        });
      }
      const raw = yield* Effect.tryPromise({
        try: () => c.req.text(),
        catch: () =>
          new ValidationError({ code: 'invalid_request', message: 'failed to read request body' }),
      });
      if (raw.length > MAX_EVENT_PAYLOAD_BYTES + 4096) {
        return yield* new AuthError({
          code: 'payload_too_large',
          message: 'request body too large',
          status: 413,
        });
      }
      const body = yield* Effect.try({
        try: () => JSON.parse(raw) as unknown,
        catch: () =>
          new ValidationError({ code: 'invalid_json', message: 'body is not valid JSON' }),
      });
      const parsed = publishRequest.safeParse(body);
      if (!parsed.success) {
        return c.json(
          {
            error: {
              code: 'invalid_request',
              message: parsed.error.issues[0]?.message ?? 'invalid request',
            },
          },
          400,
        );
      }
      const payloadBytes = new TextEncoder().encode(
        JSON.stringify(parsed.data.data ?? null),
      ).length;
      if (payloadBytes > MAX_EVENT_PAYLOAD_BYTES) {
        return yield* new AuthError({
          code: 'payload_too_large',
          message: 'event data exceeds 64KiB',
          status: 413,
        });
      }
      const stub = c.env.APP_DO.get(c.env.APP_DO.idFromName(appId));
      const result = yield* doCall('publishEvent', () =>
        stub.publishEvent(parsed.data.channel, parsed.data.event, parsed.data.data),
      );
      return c.json({ eventId: result.eventId, accepted: true as const });
    }),
  ),
);

// --- Pusher-compatible WebSocket endpoint ---
// pusher-js connects to /app/<key> where key == appId.
app.get('/app/:key', (c) =>
  run(
    c,
    Effect.gen(function* () {
      const key = c.req.param('key');
      const appRow = yield* q((db) =>
        db
          .select({ status: applications.status })
          .from(applications)
          .where(eq(applications.id, key))
          .limit(1)
          .then((rows) => rows[0]),
      );
      if (!appRow) {
        return yield* new AuthError({
          code: 'not_found',
          message: 'application not found',
          status: 404,
        });
      }
      if (appRow.status !== 'active') {
        return yield* new AuthError({
          code: 'app_disabled',
          message: 'application disabled',
          status: 410,
        });
      }
      const stub = c.env.APP_DO.get(c.env.APP_DO.idFromName(key));
      const headers = new Headers(c.req.raw.headers);
      headers.set('x-rth-protocol', 'pusher');
      headers.set('x-rth-app', key);
      headers.delete('authorization');
      const forwarded = new Request(c.req.raw.url, { method: 'GET', headers });
      return yield* doCall('ws.forward', () => stub.fetch(forwarded));
    }),
  ),
);

// --- Pusher-compatible REST API ---
// POST /apps/:id/events, /batch_events, GET /channels, /channels/:channel
const pusherEventBody = z.object({
  name: z.string().min(1),
  channel: z.string().optional(),
  channels: z.array(z.string()).optional(),
  data: z.unknown().optional(),
  socket_id: z.string().optional(),
});

const pusherBatchBody = z.object({
  batch: z.array(
    z.object({
      name: z.string(),
      channel: z.string(),
      data: z.unknown().optional(),
      socket_id: z.string().optional(),
    }),
  ),
});

// Pusher sends `data` as a JSON-encoded string; decode it when possible and
// otherwise pass it through verbatim.
function decodePusherData(data: unknown): JsonValue {
  let inner = data;
  if (typeof data === 'string') {
    try {
      inner = JSON.parse(data);
    } catch {
      /* keep raw string */
    }
  }
  const parsed = jsonValue.safeParse(inner);
  return parsed.success ? parsed.data : null;
}

app.post('/apps/:id/events', (c) =>
  run(
    c,
    Effect.gen(function* () {
      const id = c.req.param('id');
      const raw = yield* Effect.tryPromise({
        try: () => c.req.text(),
        catch: () =>
          new ValidationError({ code: 'invalid_request', message: 'failed to read request body' }),
      });
      yield* verifyPusherSignature('POST', id, new URL(c.req.url), raw);
      const body = yield* Effect.try({
        try: () => JSON.parse(raw) as unknown,
        catch: () =>
          new ValidationError({ code: 'invalid_json', message: 'request body is not valid JSON' }),
      });
      const parsed = pusherEventBody.safeParse(body);
      if (!parsed.success || !(parsed.data.channel || parsed.data.channels)) {
        return c.json(
          { error: { code: 'invalid_request', message: 'need name + channel(s)' } },
          400,
        );
      }
      const data = decodePusherData(parsed.data.data);
      const stub = c.env.APP_DO.get(c.env.APP_DO.idFromName(id));
      const targets =
        parsed.data.channels ?? (parsed.data.channel === undefined ? [] : [parsed.data.channel]);
      yield* Effect.forEach(
        targets,
        (channel) =>
          doCall('publishEvent', () =>
            stub.publishEvent(channel, parsed.data.name, data, parsed.data.socket_id),
          ),
        { concurrency: 'unbounded', discard: true },
      );
      return c.json({});
    }),
  ),
);

app.post('/apps/:id/batch_events', (c) =>
  run(
    c,
    Effect.gen(function* () {
      const id = c.req.param('id');
      const raw = yield* Effect.tryPromise({
        try: () => c.req.text(),
        catch: () =>
          new ValidationError({ code: 'invalid_request', message: 'failed to read request body' }),
      });
      yield* verifyPusherSignature('POST', id, new URL(c.req.url), raw);
      const body = yield* Effect.try({
        try: () => JSON.parse(raw) as unknown,
        catch: () =>
          new ValidationError({ code: 'invalid_json', message: 'request body is not valid JSON' }),
      });
      const parsed = pusherBatchBody.safeParse(body);
      if (!parsed.success) {
        return c.json({ error: { code: 'invalid_request', message: 'need batch[]' } }, 400);
      }
      const stub = c.env.APP_DO.get(c.env.APP_DO.idFromName(id));
      yield* Effect.forEach(
        parsed.data.batch,
        (e) =>
          doCall('publishEvent', () =>
            stub.publishEvent(e.channel, e.name, decodePusherData(e.data), e.socket_id),
          ),
        { concurrency: 'unbounded', discard: true },
      );
      return c.json({});
    }),
  ),
);

app.get('/apps/:id/channels', (c) =>
  run(
    c,
    Effect.gen(function* () {
      const id = c.req.param('id');
      yield* verifyPusherSignature('GET', id, new URL(c.req.url), '');
      const stub = c.env.APP_DO.get(c.env.APP_DO.idFromName(id));
      const info = yield* doCall('channelInfo', () => stub.channelInfo());
      const channels: Record<string, Record<string, never>> = {};
      for (const name of Object.keys(info)) {
        channels[name] = {};
      }
      return c.json({ channels });
    }),
  ),
);

app.get('/apps/:id/channels/:channel', (c) =>
  run(
    c,
    Effect.gen(function* () {
      const id = c.req.param('id');
      const channel = c.req.param('channel');
      yield* verifyPusherSignature('GET', id, new URL(c.req.url), '');
      const stub = c.env.APP_DO.get(c.env.APP_DO.idFromName(id));
      const info = yield* doCall('channelInfo', () => stub.channelInfo());
      const count = info[channel];
      if (count === undefined) {
        return c.json({ occupied: false });
      }
      return c.json({ occupied: true, subscription_count: count });
    }),
  ),
);

// Admin SPA shell: page navigations under /admin/ (GET + text/html) get the
// app's index.html; API clients fall through to the JSON routes below.
// Bare / and /admin navigations (and Clerk's satellite __clerk_handshake
// return, which lands on the domain root) get a redirect that keeps the
// query string — dropping it would lose the handshake ticket.
const redirectToAdmin = async (c: Context<AppEnv>, next: Next) => {
  if (!c.req.header('accept')?.includes('text/html')) {
    await next();
    return;
  }
  const url = new URL(c.req.url);
  url.pathname = '/admin/';
  return c.redirect(url.toString());
};
app.get('/', redirectToAdmin);
app.get('/admin', redirectToAdmin);
app.get('/admin/*', async (c, next) => {
  if (!c.req.header('accept')?.includes('text/html') || !c.env.ASSETS) {
    await next();
    return;
  }
  const url = new URL(c.req.url);
  url.pathname = '/admin/index.html';
  url.search = '';
  return c.env.ASSETS.fetch(url.toString());
});

registerAdminRoutes(app);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return app.fetch(request, env, ctx);
  },
};
