import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Effect } from 'effect';
import { applications } from './db/schema';
import { q } from './db/service';
import { AuthError } from './errors';
import { hmacSha256, timingSafeEqual } from './auth';

// Pusher REST API signature verification.
// Canonical string: METHOD\n/apps/<id>/<path>\n<sorted query params excluding auth_signature>
export const verifyPusherSignature = Effect.fn('verifyPusherSignature')(function* (
  method: string,
  appId: string,
  url: URL,
  rawBody: string,
) {
  const params = new URLSearchParams(url.search);
  const signature = params.get('auth_signature');
  const key = params.get('auth_key');
  const timestamp = params.get('auth_timestamp');
  if (!signature || !key || !timestamp) {
    return yield* new AuthError({
      code: 'invalid_auth',
      message: 'missing pusher auth params',
      status: 401,
    });
  }
  if (key !== appId) {
    return yield* new AuthError({
      code: 'invalid_auth',
      message: 'auth_key does not match app id',
      status: 401,
    });
  }
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > 600) {
    return yield* new AuthError({ code: 'invalid_auth', message: 'stale timestamp', status: 401 });
  }

  if (method === 'POST' || method === 'PUT') {
    const bodyMd5 = params.get('body_md5');
    if (!bodyMd5 || createHash('md5').update(rawBody).digest('hex') !== bodyMd5) {
      return yield* new AuthError({
        code: 'invalid_auth',
        message: 'body_md5 mismatch',
        status: 401,
      });
    }
  }

  const app = yield* q((db) =>
    db
      .select({ tokenSecret: applications.tokenSecret, status: applications.status })
      .from(applications)
      .where(eq(applications.id, appId))
      .limit(1)
      .then((rows) => rows[0]),
  );
  if (!app) {
    return yield* new AuthError({
      code: 'not_found',
      message: 'application not found',
      status: 404,
    });
  }
  if (app.status !== 'active') {
    return yield* new AuthError({
      code: 'app_disabled',
      message: 'application disabled',
      status: 410,
    });
  }

  params.delete('auth_signature');
  const qs = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const expected = yield* Effect.promise(() =>
    hmacSha256(app.tokenSecret, `${method}\n${url.pathname}\n${qs}`),
  );
  if (!timingSafeEqual(signature.toLowerCase(), expected)) {
    return yield* new AuthError({
      code: 'invalid_auth',
      message: 'signature mismatch',
      status: 401,
    });
  }
});
