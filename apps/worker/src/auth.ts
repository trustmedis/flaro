import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { Effect } from 'effect';
import { applications, credentials } from './db/schema';
import type { CredentialScope } from './db/schema';
import { q } from './db/service';
import { AuthError } from './errors';
import {
  subscriberTokenClaims,
  TOKEN_AUDIENCE,
  MAX_TOKEN_TTL_SECONDS,
} from '@internal/realtime-protocol';
import type { SubscriberTokenClaims } from '@internal/realtime-protocol';

const te = new TextEncoder();

export async function sha256Hex(data: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', te.encode(data));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hmacSha256(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    te.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, te.encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function b64urlDecode(s: string): string {
  const b64 = s.replaceAll('-', '+').replaceAll('_', '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return bin;
}

export function randomToken(bytes = 32): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return [...arr].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function mintApiKey() {
  const keyId = `key_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
  const secret = randomToken(24);
  return { keyId, secret, apiKey: `rth_${keyId}_${secret}` };
}

export interface ApiKeyAuth {
  applicationId: string;
  credentialId: string;
  scopes: Array<CredentialScope>;
}

export const verifyApiKey = Effect.fn('verifyApiKey')(function* (
  authorization: string | undefined,
  requiredScope: CredentialScope,
) {
  if (!authorization?.startsWith('Bearer ')) {
    return yield* new AuthError({
      code: 'missing_credentials',
      message: 'missing bearer token',
      status: 401,
    });
  }
  const token = authorization.slice(7).trim();
  const m = /^rth_(key_[A-Za-z0-9]+)_([A-Za-z0-9]+)$/.exec(token);
  if (!m) {
    return yield* new AuthError({
      code: 'invalid_credentials',
      message: 'malformed api key',
      status: 401,
    });
  }
  const [, keyId = '', secret = ''] = m;

  const row = yield* q((db) =>
    db
      .select({ cred: credentials, appStatus: applications.status })
      .from(credentials)
      .innerJoin(applications, eq(credentials.applicationId, applications.id))
      .where(eq(credentials.keyId, keyId))
      .limit(1)
      .then((rows) => rows[0]),
  );
  if (!row) {
    return yield* new AuthError({
      code: 'invalid_credentials',
      message: 'unknown api key',
      status: 401,
    });
  }
  const { cred, appStatus } = row;

  const hash = yield* Effect.promise(() => sha256Hex(secret));
  if (!timingSafeEqual(hash, cred.secretHash)) {
    return yield* new AuthError({
      code: 'invalid_credentials',
      message: 'bad api key secret',
      status: 401,
    });
  }
  if (cred.status !== 'active' || cred.revokedAt) {
    return yield* new AuthError({ code: 'key_revoked', message: 'api key revoked', status: 401 });
  }
  if (cred.expiresAt && cred.expiresAt.getTime() < Date.now()) {
    return yield* new AuthError({ code: 'key_expired', message: 'api key expired', status: 401 });
  }
  if (appStatus !== 'active') {
    return yield* new AuthError({
      code: 'app_disabled',
      message: 'application disabled',
      status: 401,
    });
  }
  const scopes = cred.scopes;
  if (!scopes.includes(requiredScope)) {
    return yield* new AuthError({
      code: 'insufficient_scope',
      message: `missing scope ${requiredScope}`,
      status: 403,
    });
  }
  return { applicationId: cred.applicationId, credentialId: cred.id, scopes };
});

export const verifySubscriberToken = Effect.fn('verifySubscriberToken')(function* (token: string) {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return yield* new AuthError({ code: 'invalid_token', message: 'malformed token', status: 401 });
  }
  const [h = '', p = '', s = ''] = parts;

  let header: { alg?: string };
  let rawClaims: unknown;
  try {
    header = z.object({ alg: z.string().optional() }).parse(JSON.parse(b64urlDecode(h)));
    rawClaims = JSON.parse(b64urlDecode(p));
  } catch {
    return yield* new AuthError({
      code: 'invalid_token',
      message: 'malformed token payload',
      status: 401,
    });
  }
  if (header.alg !== 'HS256') {
    return yield* new AuthError({ code: 'invalid_token', message: 'unsupported alg', status: 401 });
  }

  const parsed = subscriberTokenClaims.safeParse(rawClaims);
  if (!parsed.success) {
    return yield* new AuthError({
      code: 'invalid_token',
      message: 'invalid token claims',
      status: 401,
    });
  }
  const claims = parsed.data;
  if (claims.aud !== TOKEN_AUDIENCE) {
    return yield* new AuthError({ code: 'invalid_token', message: 'bad audience', status: 401 });
  }

  const app = yield* q((db) =>
    db
      .select()
      .from(applications)
      .where(eq(applications.id, claims.appId))
      .limit(1)
      .then((rows) => rows[0]),
  );
  if (!app) {
    return yield* new AuthError({
      code: 'invalid_token',
      message: 'unknown application',
      status: 401,
    });
  }
  if (app.status !== 'active') {
    return yield* new AuthError({
      code: 'app_disabled',
      message: 'application disabled',
      status: 403,
    });
  }

  const expected = yield* Effect.promise(() => hmacSha256(app.tokenSecret, `${h}.${p}`));
  const sigOk = b64urlToHexCompare(s, expected);
  if (!sigOk) {
    return yield* new AuthError({ code: 'invalid_token', message: 'bad signature', status: 401 });
  }

  const now = Math.floor(Date.now() / 1000);
  if (claims.exp <= now) {
    return yield* new AuthError({ code: 'token_expired', message: 'token expired', status: 401 });
  }
  if (claims.exp - claims.iat > MAX_TOKEN_TTL_SECONDS) {
    return yield* new AuthError({
      code: 'invalid_token',
      message: 'token ttl too long',
      status: 401,
    });
  }
  if (claims.iat > now + 60) {
    return yield* new AuthError({
      code: 'invalid_token',
      message: 'token issued in the future',
      status: 401,
    });
  }
  return claims;
});

function b64urlEncode(input: string | Uint8Array): string {
  const bin = typeof input === 'string' ? input : String.fromCharCode(...input);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export async function signSubscriberToken(
  appId: string,
  tokenSecret: string,
  opts: { sub: string; channels: Array<string>; iss?: string; ttlSeconds?: number },
): Promise<string> {
  const iat = Math.floor(Date.now() / 1000);
  const claims: SubscriberTokenClaims = {
    appId,
    sub: opts.sub,
    channels: opts.channels,
    iss: opts.iss ?? `${appId}-backend`,
    aud: TOKEN_AUDIENCE,
    iat,
    exp: iat + Math.min(opts.ttlSeconds ?? MAX_TOKEN_TTL_SECONDS, MAX_TOKEN_TTL_SECONDS),
  };
  const header = b64urlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64urlEncode(JSON.stringify(claims));
  const key = await crypto.subtle.importKey(
    'raw',
    te.encode(tokenSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, te.encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64urlEncode(new Uint8Array(sig))}`;
}

function b64urlToHexCompare(sig: string, expectedHex: string): boolean {
  const b64 = sig.replaceAll('-', '+').replaceAll('_', '/');
  let bin: string;
  try {
    bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  } catch {
    return false;
  }
  let hex = '';
  for (const c of bin) {
    hex += c.charCodeAt(0).toString(16).padStart(2, '0');
  }
  return timingSafeEqual(hex, expectedHex);
}
