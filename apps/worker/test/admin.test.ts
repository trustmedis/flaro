import { describe, it, expect } from 'vitest';
import {
  adminFetch,
  createApp,
  decodeJwtPayload,
  mintToken,
  pusherConnect,
  rthConnect,
  waitsFor,
  BASE,
} from './helpers';

describe('admin lifecycle guards', () => {
  it('rejects credential mint and token-secret rotate on a disabled app (#3)', async () => {
    const app = await createApp();
    const dis = await adminFetch(`/admin/apps/${app.id}/disable`, { method: 'POST' });
    expect(dis.status).toBe(200);

    const cred = await adminFetch(`/admin/apps/${app.id}/credentials`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(cred.status).toBe(409);
    expect((await cred.json<{ error: { code: string } }>()).error.code).toBe('app_disabled');

    const rot = await adminFetch(`/admin/apps/${app.id}/token-secret`, { method: 'POST' });
    expect(rot.status).toBe(409);
  });

  it('rejects re-revoking an already-revoked credential (#7)', async () => {
    const app = await createApp();
    const credRes = await adminFetch(`/admin/apps/${app.id}/credentials`, {
      method: 'POST',
      body: JSON.stringify({ scopes: ['apps:read'] }),
    });
    const cred = await credRes.json<{ keyId: string }>();

    const r1 = await adminFetch(`/admin/apps/${app.id}/credentials/${cred.keyId}/revoke`, {
      method: 'POST',
    });
    expect(r1.status).toBe(200);
    const r2 = await adminFetch(`/admin/apps/${app.id}/credentials/${cred.keyId}/revoke`, {
      method: 'POST',
    });
    expect(r2.status).toBe(409);
    expect((await r2.json<{ error: { code: string } }>()).error.code).toBe('already_revoked');
  });

  it('namespaces secret-auth actors in the audit log (#8)', async () => {
    await adminFetch('/admin/apps', {
      method: 'POST',
      headers: { 'x-admin-actor': 'mallory' },
      body: JSON.stringify({ name: 'spoof', environment: 'dev' }),
    });
    const res = await adminFetch('/admin/audit');
    const { entries } = await res.json<{ entries: Array<{ actor: string }> }>();
    expect(entries.some((e) => e.actor === 'secret:mallory')).toBe(true);
  });
});

describe('application enable/disable', () => {
  it('closes live sockets on disable and re-admits connections on enable', async () => {
    const app = await createApp();
    const a = await pusherConnect(app.id);

    const dis = await adminFetch(`/admin/apps/${app.id}/disable`, { method: 'POST' });
    expect(dis.status).toBe(200);
    await waitsFor(() => a.ws.readyState === WebSocket.CLOSED, 'disconnectAll closes the socket');

    const refused = await fetch(`${BASE}/app/${app.id}`);
    expect(refused.status).toBe(410);

    const en = await adminFetch(`/admin/apps/${app.id}/enable`, { method: 'POST' });
    expect(en.status).toBe(200);
    const b = await pusherConnect(app.id);
    b.ws.close();
  });

  it('enable is idempotent and 404s unknown applications', async () => {
    const app = await createApp();
    const once = await adminFetch(`/admin/apps/${app.id}/enable`, { method: 'POST' });
    expect(once.status).toBe(200);
    expect((await once.json<{ status: string }>()).status).toBe('active');

    const missing = await adminFetch('/admin/apps/app_missing/enable', { method: 'POST' });
    expect(missing.status).toBe(404);
  });
});

describe('subscriber token minting', () => {
  it('mints a claims-bound token that opens a realtime connection', async () => {
    const app = await createApp();
    const r = await adminFetch(`/admin/apps/${app.id}/tokens`, {
      method: 'POST',
      body: JSON.stringify({ sub: 'u-1', channels: ['public:x'], ttl: 120 }),
    });
    expect(r.status).toBe(201);
    const { token } = await r.json<{ token: string }>();

    const claims = decodeJwtPayload(token);
    expect(claims).toMatchObject({
      appId: app.id,
      sub: 'u-1',
      channels: ['public:x'],
      iss: `${app.id}-backend`,
      aud: 'flaro',
    });
    expect(Number(claims.exp) - Number(claims.iat)).toBe(120);

    const conn = await rthConnect(token);
    expect(conn.ready.type).toBe('connection.ready');
    expect(conn.ready.protocol).toBe(1);
    conn.ws.close();
  });

  it('rejects a token whose appId claim was tampered', async () => {
    const app = await createApp();
    const other = await createApp();
    const token = await mintToken(app.id, { sub: 'u-1', channels: [] });

    const [h, _p, s] = token.split('.');
    const tamperedPayload = { ...decodeJwtPayload(token), appId: other.id };
    const b64 = Buffer.from(JSON.stringify(tamperedPayload)).toString('base64url');
    const forged = `${h}.${b64}.${s}`;

    const refused = await fetch(`${BASE}/v1/connect?token=${encodeURIComponent(forged)}`);
    expect(refused.status).toBe(401);
    expect((await refused.json<{ error: { code: string } }>()).error.code).toBe('invalid_token');
  });

  it('refuses to mint for a disabled app and caps ttl at 300s', async () => {
    const app = await createApp();
    await adminFetch(`/admin/apps/${app.id}/disable`, { method: 'POST' });
    const dis = await adminFetch(`/admin/apps/${app.id}/tokens`, {
      method: 'POST',
      body: JSON.stringify({ sub: 'u-1', channels: [] }),
    });
    expect(dis.status).toBe(409);

    const active = await createApp();
    const tooLong = await adminFetch(`/admin/apps/${active.id}/tokens`, {
      method: 'POST',
      body: JSON.stringify({ sub: 'u-1', channels: [], ttl: 9999 }),
    });
    expect(tooLong.status).toBe(400);
  });

  it('records token.mint in the audit log', async () => {
    const app = await createApp();
    await mintToken(app.id, { sub: 'audit-me', channels: ['public:y'] });
    const res = await adminFetch(`/admin/audit?appId=${app.id}`);
    const { entries } = await res.json<{ entries: Array<{ action: string }> }>();
    expect(entries.some((e) => e.action === 'token.mint')).toBe(true);
  });
});

describe('admin publish probe', () => {
  it('delivers the event to subscribed sockets and returns both wire frames', async () => {
    const app = await createApp();
    const token = await mintToken(app.id, { sub: 'u-1', channels: [] });
    const conn = await rthConnect(token);

    conn.send({ type: 'subscribe', requestId: 'r1', channel: 'public:probe' });
    expect((await conn.next()).type).toBe('subscription.succeeded');

    const r = await adminFetch(`/admin/apps/${app.id}/publish`, {
      method: 'POST',
      body: JSON.stringify({ channel: 'public:probe', event: 'evt.test', data: { n: 1 } }),
    });
    expect(r.status).toBe(200);
    const body = await r.json<{
      eventId: string;
      delivered: number;
      frames: { pusher: string; rth: string };
    }>();
    expect(body.eventId).toMatch(/^evt_/);
    expect(body.delivered).toBe(1);

    const pusher = JSON.parse(body.frames.pusher) as { event: string; channel: string };
    expect(pusher.event).toBe('evt.test');
    expect(pusher.channel).toBe('public:probe');
    const rth = JSON.parse(body.frames.rth) as { type: string; eventId: string };
    expect(rth.type).toBe('event');
    expect(rth.eventId).toBe(body.eventId);

    const got = await conn.next();
    expect(got).toMatchObject({ type: 'event', channel: 'public:probe', event: 'evt.test' });
    conn.ws.close();
  });
});

describe('SPA shell redirects', () => {
  it('redirects bare / and /admin navigations to /admin/ keeping the query string', async () => {
    const root = await fetch(`${BASE}/?__clerk_handshake=abc123`, {
      headers: { accept: 'text/html' },
      redirect: 'manual',
    });
    expect([301, 302, 307, 308]).toContain(root.status);
    const loc = root.headers.get('location') ?? '';
    expect(loc).toContain('/admin/');
    expect(loc).toContain('__clerk_handshake=abc123');

    const bare = await fetch(`${BASE}/admin?x=1`, {
      headers: { accept: 'text/html' },
      redirect: 'manual',
    });
    expect([301, 302, 307, 308]).toContain(bare.status);
    expect(bare.headers.get('location') ?? '').toContain('/admin/?x=1');
  });

  it('still answers API clients on / with a 404, not a redirect', async () => {
    const r = await fetch(`${BASE}/`, {
      headers: { accept: 'application/json' },
      redirect: 'manual',
    });
    expect(r.status).toBe(404);
    expect(r.headers.get('location')).toBeNull();
  });
});
