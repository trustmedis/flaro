import { MAX_TOKEN_TTL_SECONDS, pusherFrame } from '@internal/realtime-protocol';
import { desc, eq, sql } from 'drizzle-orm';
import { Effect, Option, Result } from 'effect';
import { Hono } from 'hono';
import { z } from 'zod';
import { mintApiKey, randomToken, sha256Hex, signSubscriberToken } from './auth';
import { verifyClerkAdminToken } from './clerk';
import { adminUsers, applications, auditLog, credentials } from './db/schema';
import { Db, dbLive, q } from './db/service';
import type { AppEnv, Env } from './env';
import { AuthError, DbError } from './errors';
import { doCall, errorResponse, parseBody, run } from './http';

const createAppBody = z.object({
  name: z.string().min(1).max(128),
  environment: z.string().min(1).max(64).default('dev'),
});

const createCredentialBody = z.object({
  scopes: z
    .array(z.enum(['events:publish', 'connections:authorize', 'apps:read']))
    .min(1)
    .default(['events:publish']),
  expiresInSeconds: z
    .number()
    .int()
    .positive()
    .max(365 * 24 * 3600)
    .optional(),
});

const probePublishBody = z.object({
  channel: z.string().min(1).max(200),
  event: z.string().min(1).max(200),
  data: z.unknown().optional(),
});

const mintTokenBody = z.object({
  sub: z.string().min(1).max(256),
  channels: z.array(z.string().min(1).max(200)).max(256).default([]),
  iss: z.string().min(1).max(200).optional(),
  ttl: z.number().int().positive().max(MAX_TOKEN_TTL_SECONDS).optional(),
});

const auditRow = (actor: string, action: string, appId: string | null, metadata?: unknown) => ({
  id: `aud_${crypto.randomUUID()}`,
  actor,
  action,
  applicationId: appId,
  timestamp: new Date(),
  metadata: metadata === undefined ? null : JSON.stringify(metadata),
});

// Standalone audit write for flows that can't fold it into a db.batch (e.g. the
// conditional bootstrap insert).
const audit = (actor: string, action: string, appId: string | null, metadata?: unknown) =>
  Effect.flatMap(Db, (db) =>
    Effect.tryPromise({
      try: () => db.insert(auditLog).values(auditRow(actor, action, appId, metadata)),
      catch: (cause) => new DbError({ cause }),
    }),
  );

const requireAdmin = Effect.fn('requireAdmin')(function* (
  authorization: string | undefined,
  actorHeader: string | undefined,
  env: Env,
) {
  const auth = authorization;
  if (!auth?.startsWith('Bearer ')) {
    return yield* new AuthError({ code: 'forbidden', message: 'missing credentials', status: 403 });
  }
  const token = auth.slice(7).trim();
  const secret = env.ADMIN_SECRET;
  if (secret && token === secret) {
    return `secret:${actorHeader ?? 'admin'}`;
  }
  if (token.split('.').length === 3) {
    const payload = yield* verifyClerkAdminToken(env, token);
    // Any valid Clerk JWT verifies — admin access additionally requires an
    // admin claim (JWT template `role`, Clerk `org_role`, or
    // `public_metadata.role`), a sub listed in ADMIN_CLERK_SUBS, or a prior
    // grant in admin_users.
    const allowlist = (env.ADMIN_CLERK_SUBS ?? '').split(/[\s,]+/).filter(Boolean);
    if (payload.sub && allowlist.includes(payload.sub)) {
      return `clerk:${payload.sub}`;
    }
    const meta = payload.public_metadata;
    const isAdmin =
      payload.role === 'admin' ||
      payload.org_role === 'admin' ||
      (typeof meta === 'object' && meta !== null && 'role' in meta && meta.role === 'admin');
    if (isAdmin) {
      return `clerk:${payload.sub ?? 'unknown'}`;
    }

    // Bootstrap: with no allowlist configured and an empty admin_users table,
    // the first Clerk user to reach the admin API is granted admin
    // permanently. The conditional insert is a single statement, so exactly
    // one sub can win the race.
    if (!payload.sub) {
      return yield* new AuthError({
        code: 'forbidden',
        message: 'clerk token lacks subject',
        status: 403,
      });
    }
    if (allowlist.length === 0) {
      const claimed = yield* q((db) =>
        db.run(sql`INSERT INTO admin_users (sub, created_at)
        SELECT ${payload.sub}, ${Date.now()}
        WHERE NOT EXISTS (SELECT 1 FROM admin_users)`),
      );
      if (claimed.meta.changes > 0) {
        yield* audit(`clerk:${payload.sub}`, 'admin.bootstrap', null);
        return `clerk:${payload.sub}`;
      }
    }
    const adminRow = yield* q((db) =>
      db
        .select()
        .from(adminUsers)
        .where(eq(adminUsers.sub, payload.sub ?? ''))
        .limit(1)
        .then((rows) => rows[0]),
    );
    if (!adminRow) {
      return yield* new AuthError({
        code: 'forbidden',
        message: 'clerk token lacks admin claim',
        status: 403,
      });
    }
    return `clerk:${payload.sub ?? 'unknown'}`;
  }
  return yield* new AuthError({ code: 'forbidden', message: 'bad admin credentials', status: 403 });
});

const zeroTimeline = () => new Array<number>(60).fill(0);

// All mutation+audit pairs commit as a single D1 batch so a failed audit row
// can't leave the mutation applied but unrecorded.
export function registerAdminRoutes(app: Hono<AppEnv>) {
  const admin = new Hono<AppEnv>();

  admin.use('*', async (c, next) => {
    const result = await Effect.runPromise(
      requireAdmin(c.req.header('authorization'), c.req.header('x-admin-actor'), c.env).pipe(
        Effect.provide(dbLive(c.env.DB)),
        Effect.result,
      ),
    );
    if (Result.isFailure(result)) {
      return errorResponse(result.failure);
    }
    c.set('actor', result.success);
    await next();
  });

  admin.post('/apps', (c) =>
    run(
      c,
      Effect.gen(function* () {
        const body = yield* parseBody(c, createAppBody);
        const db = yield* Db;
        const id = `app_${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`;
        const tokenSecret = randomToken(32);
        const now = new Date();
        yield* Effect.tryPromise({
          try: () =>
            db.batch([
              db.insert(applications).values({
                id,
                name: body.name,
                environment: body.environment,
                status: 'active',
                tokenSecret,
                createdAt: now,
                updatedAt: now,
              }),
              db.insert(auditLog).values(
                auditRow(c.get('actor'), 'app.create', id, {
                  name: body.name,
                  environment: body.environment,
                }),
              ),
            ]),
          catch: (cause) => new DbError({ cause }),
        });
        return c.json({ id, name: body.name, environment: body.environment, tokenSecret }, 201);
      }),
    ),
  );

  admin.get('/apps', (c) =>
    run(
      c,
      Effect.gen(function* () {
        const rows = yield* q((db) =>
          db
            .select({
              id: applications.id,
              name: applications.name,
              environment: applications.environment,
              status: applications.status,
              createdAt: applications.createdAt,
            })
            .from(applications),
        );
        return c.json({ apps: rows });
      }),
    ),
  );

  admin.get('/apps/:id', (c) =>
    run(
      c,
      Effect.gen(function* () {
        const appRow = yield* q((db) =>
          db.query.applications.findFirst({
            columns: {
              id: true,
              name: true,
              environment: true,
              status: true,
              createdAt: true,
              updatedAt: true,
            },
            where: eq(applications.id, c.req.param('id')),
            with: {
              credentials: {
                columns: {
                  id: true,
                  keyId: true,
                  scopes: true,
                  status: true,
                  createdAt: true,
                  expiresAt: true,
                  revokedAt: true,
                },
              },
            },
          }),
        );
        if (!appRow) {
          return c.json({ error: { code: 'not_found', message: 'application not found' } }, 404);
        }
        const { credentials: creds, ...appData } = appRow;
        return c.json({ app: appData, credentials: creds });
      }),
    ),
  );

  admin.post('/apps/:id/disable', (c) =>
    run(
      c,
      Effect.gen(function* () {
        const db = yield* Db;
        const id = c.req.param('id');
        const rows = yield* q((d) =>
          d
            .select({ id: applications.id })
            .from(applications)
            .where(eq(applications.id, id))
            .limit(1),
        );
        if (!rows[0]) {
          return c.json({ error: { code: 'not_found', message: 'application not found' } }, 404);
        }
        yield* Effect.tryPromise({
          try: () =>
            db.batch([
              db
                .update(applications)
                .set({ status: 'disabled', updatedAt: new Date() })
                .where(eq(applications.id, id)),
              db.insert(auditLog).values(auditRow(c.get('actor'), 'app.disable', id)),
            ]),
          catch: (cause) => new DbError({ cause }),
        });
        const stub = c.env.APP_DO.get(c.env.APP_DO.idFromName(id));
        yield* doCall('disconnectAll', () => stub.disconnectAll('application disabled'));
        return c.json({ id, status: 'disabled' });
      }),
    ),
  );

  admin.post('/apps/:id/enable', (c) =>
    run(
      c,
      Effect.gen(function* () {
        const db = yield* Db;
        const id = c.req.param('id');
        const appRow = yield* q((d) =>
          d
            .select({ status: applications.status })
            .from(applications)
            .where(eq(applications.id, id))
            .limit(1)
            .then((r) => r[0]),
        );
        if (!appRow) {
          return c.json({ error: { code: 'not_found', message: 'application not found' } }, 404);
        }
        if (appRow.status !== 'active') {
          yield* Effect.tryPromise({
            try: () =>
              db.batch([
                db
                  .update(applications)
                  .set({ status: 'active', updatedAt: new Date() })
                  .where(eq(applications.id, id)),
                db.insert(auditLog).values(auditRow(c.get('actor'), 'app.enable', id)),
              ]),
            catch: (cause) => new DbError({ cause }),
          });
        }
        // No DO work needed: a drained DO clears `drained` on the next connect.
        return c.json({ id, status: 'active' });
      }),
    ),
  );

  admin.post('/apps/:id/credentials', (c) =>
    run(
      c,
      Effect.gen(function* () {
        const body = yield* parseBody(c, createCredentialBody);
        const db = yield* Db;
        const id = c.req.param('id');
        const appRow = yield* q((d) =>
          d
            .select({ status: applications.status })
            .from(applications)
            .where(eq(applications.id, id))
            .limit(1)
            .then((r) => r[0]),
        );
        if (!appRow) {
          return c.json({ error: { code: 'not_found', message: 'application not found' } }, 404);
        }
        if (appRow.status !== 'active') {
          return c.json(
            { error: { code: 'app_disabled', message: 'application is disabled' } },
            409,
          );
        }
        const { keyId, secret, apiKey } = mintApiKey();
        const credId = `cred_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
        const now = new Date();
        const expiresAt = body.expiresInSeconds
          ? new Date(now.getTime() + body.expiresInSeconds * 1000)
          : null;
        const secretHash = yield* Effect.promise(() => sha256Hex(secret));
        const insertCred = db.insert(credentials).values({
          id: credId,
          applicationId: id,
          keyId,
          secretHash,
          scopes: body.scopes,
          status: 'active',
          createdAt: now,
          expiresAt,
          revokedAt: null,
        });
        yield* Effect.tryPromise({
          try: () =>
            db.batch([
              insertCred,
              db
                .insert(auditLog)
                .values(
                  auditRow(c.get('actor'), 'credential.create', id, { keyId, scopes: body.scopes }),
                ),
            ]),
          catch: (cause) => new DbError({ cause }),
        });
        return c.json({ id: credId, keyId, apiKey, scopes: body.scopes, expiresAt }, 201);
      }),
    ),
  );

  admin.post('/apps/:id/credentials/:keyId/revoke', (c) =>
    run(
      c,
      Effect.gen(function* () {
        const db = yield* Db;
        const id = c.req.param('id');
        const keyId = c.req.param('keyId');
        const cred = yield* q((d) =>
          d
            .select()
            .from(credentials)
            .where(eq(credentials.keyId, keyId))
            .limit(1)
            .then((r) => r[0]),
        );
        if (!cred || cred.applicationId !== id) {
          return c.json({ error: { code: 'not_found', message: 'credential not found' } }, 404);
        }
        if (cred.status !== 'active') {
          return c.json(
            { error: { code: 'already_revoked', message: 'credential already revoked' } },
            409,
          );
        }
        yield* Effect.tryPromise({
          try: () =>
            db.batch([
              db
                .update(credentials)
                .set({ status: 'revoked', revokedAt: new Date() })
                .where(eq(credentials.keyId, keyId)),
              db
                .insert(auditLog)
                .values(auditRow(c.get('actor'), 'credential.revoke', id, { keyId })),
            ]),
          catch: (cause) => new DbError({ cause }),
        });
        return c.json({ keyId, status: 'revoked' });
      }),
    ),
  );

  admin.post('/apps/:id/token-secret', (c) =>
    run(
      c,
      Effect.gen(function* () {
        const db = yield* Db;
        const id = c.req.param('id');
        const rows = yield* q((d) =>
          d
            .select({ status: applications.status })
            .from(applications)
            .where(eq(applications.id, id))
            .limit(1),
        );
        if (!rows[0]) {
          return c.json({ error: { code: 'not_found', message: 'application not found' } }, 404);
        }
        if (rows[0].status !== 'active') {
          return c.json(
            { error: { code: 'app_disabled', message: 'application is disabled' } },
            409,
          );
        }
        const tokenSecret = randomToken(32);
        yield* Effect.tryPromise({
          try: () =>
            db.batch([
              db
                .update(applications)
                .set({ tokenSecret, updatedAt: new Date() })
                .where(eq(applications.id, id)),
              db.insert(auditLog).values(auditRow(c.get('actor'), 'token_secret.rotate', id)),
            ]),
          catch: (cause) => new DbError({ cause }),
        });
        // The DO caches tokenSecret for channel-auth HMACs; drop it so the old
        // secret dies with the rotation. Best-effort: the row already committed.
        const stub = c.env.APP_DO.get(c.env.APP_DO.idFromName(id));
        yield* Effect.ignore(doCall('invalidateAppSecret', () => stub.invalidateAppSecret()));
        return c.json({ id, tokenSecret });
      }),
    ),
  );

  admin.post('/apps/:id/tokens', (c) =>
    run(
      c,
      Effect.gen(function* () {
        const body = yield* parseBody(c, mintTokenBody);
        const id = c.req.param('id');
        const appRow = yield* q((d) =>
          d
            .select({ status: applications.status, tokenSecret: applications.tokenSecret })
            .from(applications)
            .where(eq(applications.id, id))
            .limit(1)
            .then((r) => r[0]),
        );
        if (!appRow) {
          return c.json({ error: { code: 'not_found', message: 'application not found' } }, 404);
        }
        if (appRow.status !== 'active') {
          return c.json(
            { error: { code: 'app_disabled', message: 'application is disabled' } },
            409,
          );
        }
        const token = yield* Effect.promise(() =>
          signSubscriberToken(id, appRow.tokenSecret, {
            sub: body.sub,
            channels: body.channels,
            iss: body.iss,
            ttlSeconds: body.ttl,
          }),
        );
        yield* audit(c.get('actor'), 'token.mint', id, { sub: body.sub, channels: body.channels });
        return c.json({ token }, 201);
      }),
    ),
  );

  admin.get('/stats', (c) =>
    run(
      c,
      Effect.gen(function* () {
        const rows = yield* q((db) =>
          db
            .select({
              id: applications.id,
              name: applications.name,
              environment: applications.environment,
              status: applications.status,
            })
            .from(applications),
        );
        const apps = yield* Effect.forEach(
          rows,
          (appRow) =>
            doCall('stats', () =>
              c.env.APP_DO.get(c.env.APP_DO.idFromName(appRow.id)).stats(),
            ).pipe(
              Effect.timeoutOption('2 seconds'),
              Effect.catch(() => Effect.succeed(Option.none())),
              Effect.map((live) => ({ ...appRow, live: Option.getOrElse(live, () => null) })),
            ),
          { concurrency: 'unbounded' },
        );
        const totals = apps.reduce(
          (acc, appRow) => ({
            bandwidthInTimeline: acc.bandwidthInTimeline.map(
              (v, i) => v + (appRow.live?.bandwidthInTimeline?.[i] ?? 0),
            ),
            bandwidthOutTimeline: acc.bandwidthOutTimeline.map(
              (v, i) => v + (appRow.live?.bandwidthOutTimeline?.[i] ?? 0),
            ),
            channels: acc.channels + (appRow.live?.channels ?? 0),
            connections: acc.connections + (appRow.live?.connections ?? 0),
            connectionsTimeline: acc.connectionsTimeline.map(
              (v, i) => v + (appRow.live?.connectionsTimeline?.[i] ?? 0),
            ),
            deliveredTimeline: acc.deliveredTimeline.map(
              (v, i) => v + (appRow.live?.deliveredTimeline?.[i] ?? 0),
            ),
            disconnectionsTimeline: acc.disconnectionsTimeline.map(
              (v, i) => v + (appRow.live?.disconnectionsTimeline?.[i] ?? 0),
            ),
            eventsPerMinute: acc.eventsPerMinute + (appRow.live?.eventsPerMinute ?? 0),
            eventsTimeline: acc.eventsTimeline.map(
              (v, i) => v + (appRow.live?.eventsTimeline?.[i] ?? 0),
            ),
            subscribers: acc.subscribers + (appRow.live?.subscribers ?? 0),
            subscriptionsTimeline: acc.subscriptionsTimeline.map(
              (v, i) => v + (appRow.live?.subscriptionsTimeline?.[i] ?? 0),
            ),
          }),
          {
            bandwidthInTimeline: zeroTimeline(),
            bandwidthOutTimeline: zeroTimeline(),
            channels: 0,
            connections: 0,
            connectionsTimeline: zeroTimeline(),
            deliveredTimeline: zeroTimeline(),
            disconnectionsTimeline: zeroTimeline(),
            eventsPerMinute: 0,
            eventsTimeline: zeroTimeline(),
            subscribers: 0,
            subscriptionsTimeline: zeroTimeline(),
          },
        );
        return c.json({ apps, at: new Date().toISOString(), totals });
      }),
    ),
  );

  admin.get('/connections', (c) =>
    run(
      c,
      Effect.gen(function* () {
        interface LiveConnection {
          channels: Array<string>;
          connId: string;
          connectedAt: number;
          host: string;
          mode: string;
          sub: string;
          userAgent: string;
        }
        const rows = yield* q((db) =>
          db
            .select({
              id: applications.id,
              name: applications.name,
              environment: applications.environment,
              status: applications.status,
            })
            .from(applications),
        );
        const perApp = yield* Effect.forEach(
          rows,
          (appRow) =>
            doCall('connections', () =>
              c.env.APP_DO.get(c.env.APP_DO.idFromName(appRow.id)).connections(),
            ).pipe(
              Effect.timeoutOption('2 seconds'),
              Effect.catch(() => Effect.succeed(Option.none())),
              Effect.map((list) =>
                Option.getOrElse(list, () => [] as Array<LiveConnection>).map((conn) => ({
                  ...conn,
                  appId: appRow.id,
                  appName: appRow.name,
                  environment: appRow.environment,
                })),
              ),
            ),
          { concurrency: 'unbounded' },
        );
        const connections = perApp.flat();
        connections.sort((a, b) => b.connectedAt - a.connectedAt);
        return c.json({ at: new Date().toISOString(), connections });
      }),
    ),
  );

  admin.get('/apps/:id/channels', (c) =>
    run(
      c,
      Effect.gen(function* () {
        const id = c.req.param('id');
        const rows = yield* q((db) =>
          db
            .select({ id: applications.id })
            .from(applications)
            .where(eq(applications.id, id))
            .limit(1),
        );
        if (!rows[0]) {
          return c.json({ error: { code: 'not_found', message: 'application not found' } }, 404);
        }
        const stub = c.env.APP_DO.get(c.env.APP_DO.idFromName(id));
        const channels = yield* doCall('channels', () => stub.channels()).pipe(
          Effect.catch(() => Effect.succeed([] as Array<{ name: string; subscribers: number }>)),
        );
        return c.json({ at: new Date().toISOString(), channels });
      }),
    ),
  );

  admin.post('/apps/:id/publish', (c) =>
    run(
      c,
      Effect.gen(function* () {
        const body = yield* parseBody(c, probePublishBody);
        const id = c.req.param('id');
        const rows = yield* q((db) =>
          db
            .select({ id: applications.id })
            .from(applications)
            .where(eq(applications.id, id))
            .limit(1),
        );
        if (!rows[0]) {
          return c.json({ error: { code: 'not_found', message: 'application not found' } }, 404);
        }
        const stub = c.env.APP_DO.get(c.env.APP_DO.idFromName(id));
        const result = yield* doCall('publishEvent', () =>
          stub.publishEvent(body.channel, body.event, body.data),
        );
        return c.json({
          ...result,
          frames: {
            pusher: pusherFrame(body.event, body.channel, body.data),
            rth: JSON.stringify({
              type: 'event',
              eventId: result.eventId,
              channel: body.channel,
              event: body.event,
              data: body.data,
            }),
          },
        });
      }),
    ),
  );

  admin.get('/audit', (c) =>
    run(
      c,
      Effect.gen(function* () {
        const appId = c.req.query('appId');
        const rows = yield* q((db) =>
          appId
            ? db
                .select()
                .from(auditLog)
                .where(eq(auditLog.applicationId, appId))
                .orderBy(desc(auditLog.timestamp))
                .limit(100)
            : db.select().from(auditLog).orderBy(desc(auditLog.timestamp)).limit(100),
        );
        return c.json({ entries: rows });
      }),
    ),
  );

  app.route('/admin', admin);
}
