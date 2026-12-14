import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { JWTPayload } from 'jose';
import { Effect } from 'effect';
import { AuthError } from './errors';
import type { Env } from './env';

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export const verifyClerkAdminToken = Effect.fn('verifyClerkAdminToken')(
  function* (env: Env, token: string) {
    const issuer = env.CLERK_ISSUER;
    if (!issuer) {
      return yield* new AuthError({ code: 'clerk_not_configured', message: 'CLERK_ISSUER is not set', status: 500 });
    }
    let jwks = jwksCache.get(issuer);
    if (!jwks) {
      jwks = createRemoteJWKSet(new URL(`${issuer.replace(/\/+$/, '')}/.well-known/jwks.json`));
      jwksCache.set(issuer, jwks);
    }
    const { payload } = yield* Effect.tryPromise({
      try: () => jwtVerify(token, jwks, { issuer, algorithms: ['RS256', 'ES256', 'EdDSA'] }),
      catch: () => new AuthError({ code: 'invalid_token', message: 'clerk token verification failed', status: 401 }),
    });
    return payload;
  });
