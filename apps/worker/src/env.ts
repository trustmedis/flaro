import type { ApplicationDO } from './do/application-do';

export interface Env {
  DB: D1Database;
  APP_DO: DurableObjectNamespace<ApplicationDO>;
  ASSETS?: Fetcher;
  ADMIN_SECRET?: string;
  ADMIN_CLERK_SUBS?: string;
  CLERK_ISSUER?: string;
}

export interface AppVariables {
  actor: string;
}
export type AppEnv = { Bindings: Env; Variables: AppVariables };
