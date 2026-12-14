import { z } from 'zod';

export interface AdminApp {
  id: string;
  name: string;
  environment: string;
  status: string;
  createdAt: string;
  updatedAt?: string;
}
export interface Credential {
  keyId: string;
  scopes: Array<string>;
  status: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
}
export interface AuditEntry {
  id: number;
  actor: string;
  action: string;
  applicationId: string;
  metadata: string;
  timestamp: string;
}
export interface AppLiveStats {
  bandwidthInTimeline: Array<number>;
  bandwidthOutTimeline: Array<number>;
  channels: number;
  connections: number;
  connectionsTimeline: Array<number>;
  deliveredTimeline: Array<number>;
  disconnectionsTimeline: Array<number>;
  eventsPerMinute: number;
  eventsTimeline: Array<number>;
  presenceMembers: number;
  subscribers: number;
  subscriptionsTimeline: Array<number>;
}
export interface LiveApp {
  id: string;
  name: string;
  environment: string;
  status: string;
  live: AppLiveStats | null;
}
export interface LiveConnection {
  appId: string;
  appName: string;
  environment: string;
  channels: Array<string>;
  connId: string;
  connectedAt: number;
  host: string;
  mode: string;
  sub: string;
  userAgent: string;
}
export interface ConnectionsResponse {
  at: string;
  connections: Array<LiveConnection>;
}

export interface AppChannel {
  name: string;
  subscribers: number;
}
export interface AppChannelsResponse {
  at: string;
  channels: Array<AppChannel>;
}

export interface ProbeResult {
  delivered: number;
  eventId: string;
  frames: { pusher: string; rth: string };
}

export interface LiveStatsResponse {
  apps: Array<LiveApp>;
  at: string;
  totals: {
    bandwidthInTimeline: Array<number>;
    bandwidthOutTimeline: Array<number>;
    channels: number;
    connections: number;
    connectionsTimeline: Array<number>;
    deliveredTimeline: Array<number>;
    disconnectionsTimeline: Array<number>;
    eventsPerMinute: number;
    eventsTimeline: Array<number>;
    subscribers: number;
    subscriptionsTimeline: Array<number>;
  };
}

const apiErrorBody = z
  .object({
    error: z.object({ code: z.string(), message: z.string() }).partial(),
  })
  .partial();

type TokenGetter = () => Promise<string | null>;
let tokenGetter: TokenGetter | null = null;
export const setTokenGetter = (g: TokenGetter | null) => {
  tokenGetter = g;
};

let authFailureHandler: (() => void) | null = null;
export const setAuthFailureHandler = (h: (() => void) | null) => {
  authFailureHandler = h;
};

// The first requests on page load race ahead of Clerk: child effects run
// before the App effect that registers the getter, and the session token
// itself takes a moment to issue. Wait briefly so requests never leave
// with an empty bearer.
async function waitForToken(): Promise<string | null> {
  for (let i = 0; i < 15; i++) {
    const token = tokenGetter ? await tokenGetter() : null;
    if (token) {
      return token;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
  }
  return null;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await waitForToken();
  const headers = new Headers({
    authorization: `Bearer ${token ?? ''}`,
    'content-type': 'application/json',
  });
  new Headers(init?.headers).forEach((v, k) => {
    headers.set(k, v);
  });
  const res = await fetch(`/admin${path}`, { ...init, headers });
  const data: unknown = res.ok ? await res.json() : await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      authFailureHandler?.();
    }
    const parsed = apiErrorBody.safeParse(data);
    const err = parsed.success ? parsed.data.error : undefined;
    throw new Error(err?.code ? `${err.code}: ${err.message}` : `HTTP ${res.status}`);
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- api<T> trusts the response shape; callers declare T
  return data as T;
}
