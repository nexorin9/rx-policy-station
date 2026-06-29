/**
 * task 4 手动 smoke：1 条样例规则跑 createVersion → getVersion → 验证 content_address 与 audit 链
 * 性能 smoke：连续 createVersion 100 次 < 1s（除 vitest 内的单测外，再加一个独立 script 验证）
 */
import 'dotenv/config';
import { PGlite } from '@electric-sql/pglite';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import {
  createVersion,
  getVersion,
  listVersions,
  getActiveVersion,
} from '../src/modules/storage/versioning';
import { verifyChain } from '../src/modules/storage/audit';
import { contentAddress } from '@rxps/shared';

async function main() {
  console.log('=== task 4 manual smoke ===');
  const pg = new PGlite();
  const sqlPath = path.resolve(__dirname, '..', 'migrations', '001_init.sql');
  const sql = await fs.readFile(sqlPath, 'utf8');
  await pg.exec(sql);

  // 1) 创建 1 条 rule_definition
  const rule = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity, target_codes)
     VALUES ('肝功能不全+头孢哌酮→block', 'special_population', 'block', '["cefoperazone"]'::jsonb)
     RETURNING id`,
  );
  const ruleId = rule.rows[0]!.id;
  console.log(`[1] created rule_definition.id = ${ruleId}`);

  // 2) createVersion（draft 状态）
  const body = {
    name: '肝功能不全患者禁用头孢哌酮',
    when: {
      op: 'and',
      args: [
        { op: '==', args: [{ var: 'drug.code' }, 'cefoperazone'] },
        { op: '==', args: [{ var: 'patient.hepatic_function' }, 'B'] },
      ],
    },
    then: { verdict: 'block', reason: '肝功能 Child-Pugh B 级禁用头孢哌酮' },
    target_codes: ['cefoperazone'],
    target_departments: ['infectious_disease', 'icu'],
    effective_from: '2026-07-01',
    requires_signoff: true,
    knowledge_source: 'meikang',
    knowledge_version: '2026.06',
  };
  const t0 = performance.now();
  const v1 = await createVersion(pg as unknown as import('pg').PoolClient, {
    rule_id: ruleId,
    body,
    author: 'clin-007',
    message: '首版上线',
    state: 'draft',
  });
  console.log(`[2] createVersion done in ${(performance.now() - t0).toFixed(1)}ms`);
  console.log(`    version_hash    = ${v1.version_hash}`);
  console.log(`    content_address = ${v1.content_address}`);
  console.log(`    parent_hashes   = ${JSON.stringify(v1.parent_hashes)}`);
  console.log(`    state           = ${v1.state}`);
  console.log(`    idempotent_hit  = ${v1.idempotent_hit}`);
  console.log(`    audit_event_id  = ${v1.audit_event_id}`);
  console.log(`    contentAddress(body) == content_address? ${contentAddress(body) === v1.content_address}`);

  // 3) getVersion 取回
  const got = await getVersion(pg as unknown as import('pg').PoolClient, v1.version_hash);
  if (!got) throw new Error('getVersion returned null');
  console.log(`[3] getVersion round-trip ok · body_keys=${Object.keys(got.body).sort().join(',')}`);

  // 4) 验证 audit 链
  const chain = await verifyChain(pg as unknown as import('pg').PoolClient);
  console.log(`[4] verifyChain ok=${chain.ok} total=${chain.total}`);

  // 5) 列出所有版本
  const list = await listVersions(pg as unknown as import('pg').PoolClient, ruleId);
  console.log(`[5] listVersions returned ${list.length} version(s)`);

  // 6) getActiveVersion（draft 状态下应返回 null）
  const active = await getActiveVersion(pg as unknown as import('pg').PoolClient, ruleId);
  console.log(`[6] getActiveVersion = ${active ? active.version_hash : 'null'}`);

  // 7) 性能 smoke：100 次 createVersion < 1s
  // 为避免父链相互影响，用独立 rule + 显式空 parent
  const rule2 = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity) VALUES ('perf-rule', 'dose_limit', 'warn') RETURNING id`,
  );
  const rule2Id = rule2.rows[0]!.id;
  const perfT0 = performance.now();
  for (let i = 0; i < 100; i++) {
    await createVersion(pg as unknown as import('pg').PoolClient, {
      rule_id: rule2Id,
      body: { n: i, marker: 'perf' },
      author: 'perf-tester',
      message: `step ${i}`,
      state: 'draft',
      parent_hashes: [],
    });
  }
  const perfElapsed = performance.now() - perfT0;
  console.log(`[7] 100 createVersion took ${perfElapsed.toFixed(1)}ms (target < 1000ms)`);
  if (perfElapsed >= 1000) {
    throw new Error(`Performance budget exceeded: ${perfElapsed}ms >= 1000ms`);
  }

  await pg.close();
  console.log('=== task 4 manual smoke: ALL OK ===');
}

main().catch((err) => {
  console.error('SMOKE FAILED:', err);
  process.exit(1);
});
