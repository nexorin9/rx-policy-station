/**
 * 端到端冒烟脚本：起 backend（含 PGlite override）→ curl /v1/adapters + /v1/rules/active
 * 不依赖 docker / 真实 Postgres；CI 或本地自检可用。
 */
import 'dotenv/config';
import Fastify from 'fastify';
import { setPoolOverride, closePool } from '../src/modules/storage/db';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

async function main() {
  const pg = new PGlite();
  setPoolOverride(pg);
  const migDir = join(__dirname, '..', 'migrations');
  const files = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    await pg.exec(readFileSync(join(migDir, f), 'utf8'));
  }
  console.log('migrations applied');

  const { buildServer } = await import('../src/server');
  const app = await buildServer();
  await app.listen({ port: 4019, host: '127.0.0.1' });
  console.log('backend listening on http://127.0.0.1:4019');

  const checks: Array<[string, () => Promise<unknown>]> = [
    ['GET /health', async () => (await fetch('http://127.0.0.1:4019/health')).json()],
    [
      'POST /v1/adapters',
      async () =>
        (
          await fetch('http://127.0.0.1:4019/v1/adapters', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              vendor: 'curl-test',
              protocol: 'fhir',
              endpoint: 'http://his.local/fhir',
              credentials_ref: '/vault/x.json',
              actor: 'curl-actor',
            }),
          })
        ).json(),
    ],
    [
      'GET /v1/adapters',
      async () => (await fetch('http://127.0.0.1:4019/v1/adapters')).json(),
    ],
    [
      'GET /v1/rules/active',
      async () => (await fetch('http://127.0.0.1:4019/v1/rules/active')).json(),
    ],
    [
      'GET /v1/adapters/status',
      async () => (await fetch('http://127.0.0.1:4019/v1/adapters/status')).json(),
    ],
  ];

  for (const [name, fn] of checks) {
    try {
      const out = await fn();
      console.log(`✓ ${name}:`, JSON.stringify(out).slice(0, 240));
    } catch (e) {
      console.log(`✗ ${name}:`, (e as Error).message);
    }
  }

  await app.close();
  await closePool();
}

main().catch((e) => {
  console.error('SMOKE_FAIL', e);
  process.exit(1);
});