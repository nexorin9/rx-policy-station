/**
 * rx-policy-station · PostgreSQL connection helper
 * 提供 query() / tx() 顶层工具，所有模块通过本文件获取 client / pool。
 */
import { Client, Pool, type ClientConfig, type PoolConfig } from 'pg';

let _pool: Pool | null = null;
/** 测试/嵌入式用：注入一个外部 client-like 对象（如 PGlite），绕过 DATABASE_URL 与 Pool.connect。 */
let _override: any = null;

export function getConnectionConfig(): ClientConfig {
  const url = process.env.DATABASE_URL;
  if (!url || url.trim() === '') {
    throw new Error('DATABASE_URL is not set');
  }
  return { connectionString: url };
}

export function getPool(): Pool {
  if (_override) return _override as Pool;
  if (_pool) return _pool;
  const cfg: PoolConfig = {
    ...getConnectionConfig(),
    max: Number(process.env.PG_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
  };
  _pool = new Pool(cfg);
  return _pool;
}

/**
 * 注入外部 client-like 对象（PGlite / 测试替身）。
 * 设为 null 恢复默认行为（按 DATABASE_URL 创建 pg Pool）。
 * 用于在无 docker / 无 DATABASE_URL 的环境下运行测试。
 */
export function setPoolOverride(client: any | null): void {
  _override = client;
  if (client === null && _pool) {
    // 不主动 close（避免影响其它并发测试），仅清空引用
    _pool = null;
  }
}

export async function closePool(): Promise<void> {
  if (_pool) {
    const p = _pool;
    _pool = null;
    await p.end();
  }
  _override = null;
}

/**
 * 在事务中执行回调；callback 抛错自动 ROLLBACK。
 * 兼容 PGlite：若 pool 是 PGlite（无 connect()），使用其 .transaction() API。
 */
export async function tx<T>(fn: (client: import('pg').PoolClient) => Promise<T>): Promise<T> {
  const pool: any = getPool();
  // PGlite 路径：用 .transaction()，callback 返回值即事务返回值
  if (typeof pool.transaction === 'function' && pool.constructor?.name !== 'Pool') {
    return pool.transaction(async (txClient: any) => fn(txClient));
  }
  // 真实 pg Pool 路径
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 非事务形态的 client 注入：适配 PGlite（WASM，自身就是 client）与真实 pg Pool。
 * - 真实 pg Pool：pool.connect() 取 client，调用后 release
 * - PGlite：直接把自己当 client 用（PGlite.query 与 PoolClient.query 接口一致）
 * 业务层函数统一签名为 (client: PoolClient) => Promise<T>，便于在两种环境切换。
 */
export async function withClient<T>(fn: (client: import('pg').PoolClient) => Promise<T>): Promise<T> {
  const pool: any = getPool();
  if (typeof pool.connect === 'function' && typeof pool.release === 'function' && typeof pool.query === 'function' && pool.constructor?.name === 'Pool') {
    // 真实 pg Pool
    const client = await pool.connect();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  }
  // PGlite / 其他 client-like（已持有 .query）
  return fn(pool);
}
