import { Context, Effect, Layer } from 'effect';
import { drizzle } from 'drizzle-orm/d1';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { DbError } from '../errors';
import {
  adminUsers,
  applications,
  applicationsRelations,
  auditLog,
  credentials,
  credentialsRelations,
} from './schema';

const schema = {
  adminUsers,
  applications,
  applicationsRelations,
  auditLog,
  credentials,
  credentialsRelations,
};

// Per-request Drizzle client over the D1 binding. D1 has no pool — `drizzle()`
// is a thin wrapper — so the win here is DI + typed errors, not lifecycle.
export class Db extends Context.Service<Db, DrizzleD1Database<typeof schema>>()('flaro/Db') {}

export const dbLive = (d1: D1Database) => Layer.succeed(Db)(drizzle(d1, { schema }));

// Run one Drizzle call inside the Db service, mapping rejections to DbError.
export const q = <A>(run: (db: DrizzleD1Database<typeof schema>) => Promise<A>) =>
  Effect.flatMap(Db, (db) =>
    Effect.tryPromise({ try: () => run(db), catch: (cause) => new DbError({ cause }) }),
  );
