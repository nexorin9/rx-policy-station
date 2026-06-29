/**
 * rx-policy-station · migrate runner
 * 顺序执行 backend/migrations/*.sql，跳过已应用的；写入 schema_migrations。
 *
 * 用法：
 *   DATABASE_URL=postgresql://user:pass@host:port/db npm run migrate
 *
 * 退出码：
 *   0  成功
 *   1  迁移失败
 *   2  环境变量缺失
 */
import 'dotenv/config';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { Client, type PoolClient } from 'pg';

const MIGRATIONS_DIR = path.resolve(__dirname, '..', 'migrations');

/** 我们实际只用到的最小 client 接口：兼容 PoolClient / Client / PGlite 等 */
type QueryClient = Pick<PoolClient, 'query'>;

function checksum(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

async function ensureMigrationsTable(client: QueryClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename    TEXT PRIMARY KEY,
      applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      checksum    TEXT
    )
  `);
}

async function appliedMigrations(client: QueryClient): Promise<Set<string>> {
  const res = await client.query<{ filename: string }>(
    'SELECT filename FROM schema_migrations ORDER BY filename ASC',
  );
  return new Set(res.rows.map((r) => r.filename));
}

export interface MigrateResult {
  applied: string[];
  skipped: string[];
}

export interface MigrateOptions {
  databaseUrl?: string;
  migrationsDir?: string;
  client?: PoolClient;
}

export async function runMigrations(opts: MigrateOptions = {}): Promise<MigrateResult> {
  const databaseUrl = opts.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run migrations');
  }
  const dir = opts.migrationsDir ?? MIGRATIONS_DIR;

  // 若调用方传入 client 则复用，否则自建连接
  let ownsConnection = false;
  let client: QueryClient;
  let selfClient: Client | null = null;
  if (opts.client) {
    client = opts.client;
  } else {
    const c = new Client({ connectionString: databaseUrl });
    await c.connect();
    selfClient = c;
    client = c;
    ownsConnection = true;
  }

  try {
    await ensureMigrationsTable(client);
    const done = await appliedMigrations(client);

    const entries = await fs.readdir(dir);
    const sqlFiles = entries.filter((f) => f.endsWith('.sql')).sort();
    const applied: string[] = [];
    const skipped: string[] = [];

    for (const file of sqlFiles) {
      if (done.has(file)) {
        skipped.push(file);
        continue;
      }
      const fullPath = path.join(dir, file);
      const sql = await fs.readFile(fullPath, 'utf8');
      const sha = checksum(sql);
      // 在一个事务内执行迁移
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2) ON CONFLICT (filename) DO NOTHING',
          [file, sha],
        );
        await client.query('COMMIT');
        applied.push(file);
        // eslint-disable-next-line no-console
        console.log(`[migrate] applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        // eslint-disable-next-line no-console
        console.error(`[migrate] FAILED ${file}:`, (err as Error).message);
        throw err;
      }
    }

    return { applied, skipped };
  } finally {
    if (ownsConnection && selfClient) {
      await selfClient.end();
    }
  }
}

// 仅在直接执行时运行
if (require.main === module) {
  if (!process.env.DATABASE_URL) {
    // eslint-disable-next-line no-console
    console.error('Missing required env var: DATABASE_URL');
    process.exit(2);
  }
  runMigrations()
    .then(({ applied, skipped }) => {
      // eslint-disable-next-line no-console
      console.log(`[migrate] done · applied=${applied.length} skipped=${skipped.length}`);
      process.exit(0);
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error('[migrate] error:', err);
      process.exit(1);
    });
}
