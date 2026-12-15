import { spawn, execFileSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.PUSHER_TEST_PORT ?? 8791);
const BASE = `http://127.0.0.1:${PORT}`;
const FALLBACK_SECRET = 'pusher-compat-admin-secret';

export default async function setup() {
  const workerDir = path.resolve(import.meta.dirname, '..');
  const persistDir = path.join(workerDir, '.wrangler', 'pusher-compat-state');
  // A crashed prior run can orphan a wrangler on the test port — the health
  // probe below would then pass against stale code. Free the port first.
  try {
    const pids = execFileSync('sh', ['-c', `lsof -tiTCP:${PORT} -sTCP:LISTEN 2>/dev/null`], {
      encoding: 'utf8',
    }).trim();
    if (pids) {
      execFileSync('kill', ['-9', ...pids.split('\n')]);
    }
  } catch {
    /* no listener, or lsof unavailable */
  }
  // wrangler validates assets.directory at boot; CI has no built admin SPA and
  // no test reads real assets — a stub index.html keeps /admin/ SPA-shaped.
  // It must sit at dist/admin/index.html like the real build output: a root
  // dist/index.html makes GET / match an asset (200) instead of reaching the
  // Worker's redirect to /admin/, so remove any stray copy an earlier run left.
  const adminDist = path.resolve(workerDir, '..', 'admin', 'dist');
  rmSync(path.join(adminDist, 'index.html'), { force: true });
  const stubIndex = path.join(adminDist, 'admin', 'index.html');
  mkdirSync(path.dirname(stubIndex), { recursive: true });
  if (!existsSync(stubIndex)) {
    writeFileSync(stubIndex, '<!doctype html><html><body><div id="root"></div></body></html>\n');
  }
  rmSync(persistDir, { recursive: true, force: true });
  mkdirSync(persistDir, { recursive: true });
  const devVarsPath = path.join(workerDir, '.dev.vars');
  const devVars = existsSync(devVarsPath) ? readFileSync(devVarsPath, 'utf8') : '';
  const existing = devVars.match(/^ADMIN_SECRET=(.+)$/m)?.[1]?.trim();
  // Use the .dev.vars secret when one is already configured — helpers.ts does
  // the same — otherwise fall back and persist the fallback so the worker
  // under test shares it.
  const ADMIN_SECRET = existing ?? process.env.PUSHER_TEST_ADMIN_SECRET ?? FALLBACK_SECRET;
  if (!existing) {
    writeFileSync(
      devVarsPath,
      `${devVars.replace(/\s*$/, '')}${devVars.trim() ? '\n' : ''}ADMIN_SECRET=${ADMIN_SECRET}\n`,
    );
  }

  execFileSync(
    'pnpm',
    [
      'exec',
      'wrangler',
      'd1',
      'migrations',
      'apply',
      'realtime-hub',
      '--local',
      '--persist-to',
      persistDir,
    ],
    { cwd: workerDir, stdio: 'inherit' },
  );

  const proc: ChildProcess = spawn(
    'pnpm',
    ['exec', 'wrangler', 'dev', '--port', String(PORT), '--persist-to', persistDir],
    { cwd: workerDir, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  proc.stdout?.resume(); // drain stdout so a full pipe can't stall wrangler mid-boot

  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) {
        break;
      }
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) {
      proc.kill('SIGINT');
      throw new Error('wrangler dev did not become healthy within 60s');
    }
    await new Promise((r) => {
      setTimeout(r, 300);
    });
  }

  const res = await fetch(`${BASE}/admin/apps`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ADMIN_SECRET}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'pusher-compat', environment: 'test' }),
  });
  if (!res.ok) {
    throw new Error(`create app failed: ${res.status} ${await res.text()}`);
  }
  const app = await res.json<{ id: string; tokenSecret: string }>();

  writeFileSync(
    path.join(workerDir, 'test', '.test-app.json'),
    JSON.stringify({ appId: app.id, secret: app.tokenSecret, port: PORT }),
  );

  return async () => {
    proc.kill('SIGINT');
    rmSync(path.join(workerDir, 'test', '.test-app.json'), { force: true });
  };
}
