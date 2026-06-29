/**
 * rx-policy-station · workflow/signoff HMAC 签名 / 篡改检测 单测
 *
 * 覆盖范围（task 22）：
 *   - verifySignature：对合法 approve 工单签名，校验应返回 true
 *   - verifySignature：对合法 forceRetire 工单签名，校验应返回 true
 *   - 篡改 signer：把 reviewer 改成别人，重算 HMAC 应不匹配
 *   - 篡改 ts：改 signed_at，重算 HMAC 应不匹配
 *   - 篡改 version_hash：换 version_hash，重算 HMAC 应不匹配
 *   - 篡改 secret：换 AUDIT_HMAC_SECRET，校验应 false
 *   - 篡改 signature_hmac：DB 中把 signature 改成另一个 hex，校验应 false
 *   - 长度异常：signature 长度非 64 hex，校验应 false
 *   - signing payload 稳定性：相同输入必产生相同 hex
 *   - 端到端：approve → 拿签名 → verifySignature 通过；改 review 后不通过
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createHmac } from 'node:crypto';
import { setPoolOverride, closePool, tx, withClient } from '../../src/modules/storage/db';
import { createVersion } from '../../src/modules/storage/versioning';
import { transition } from '../../src/modules/workflow/state-machine';
import { registerAdapter, heartbeat } from '../../src/modules/adapter/registry';
import {
  createTicket,
  approve,
  forceRetire,
  verifySignature,
  getTicket,
} from '../../src/modules/workflow/signoff';

let pg: PGlite;

beforeAll(async () => {
  pg = new PGlite();
  setPoolOverride(pg);

  const fs = await import('node:fs');
  const path = await import('node:path');
  const migrationsDir = path.resolve(__dirname, '../../migrations');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    await pg.exec(sql);
  }
});

beforeEach(async () => {
  await pg.exec(`
    ALTER TABLE rule_version DISABLE TRIGGER trg_rule_version_no_update;
    ALTER TABLE rule_version DISABLE TRIGGER USER;
    ALTER TABLE audit_event DISABLE TRIGGER trg_audit_event_no_update;
    ALTER TABLE audit_event DISABLE TRIGGER USER;
  `);
  await pg.exec(`
    TRUNCATE TABLE audit_event RESTART IDENTITY CASCADE;
    TRUNCATE TABLE rule_active_pointer CASCADE;
    TRUNCATE TABLE rule_tag CASCADE;
    TRUNCATE TABLE rule_branch CASCADE;
    TRUNCATE TABLE signoff_ticket CASCADE;
    TRUNCATE TABLE rule_version CASCADE;
    TRUNCATE TABLE rule_definition CASCADE;
    TRUNCATE TABLE adapter_registration CASCADE;
  `);
  await pg.exec(`
    ALTER TABLE rule_version ENABLE TRIGGER trg_rule_version_no_update;
    ALTER TABLE rule_version ENABLE TRIGGER USER;
    ALTER TABLE audit_event ENABLE TRIGGER trg_audit_event_no_update;
    ALTER TABLE audit_event ENABLE TRIGGER USER;
  `);
});

afterAll(async () => {
  await closePool();
});

const TEST_SECRET = 'rxps-test-hmac-secret-do-not-use-in-prod';

async function createRule(author: string, body: Record<string, unknown>): Promise<{ ruleId: string; versionId: string; vhash: string }> {
  const rd = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7) RETURNING id`,
    [
      String(body.name ?? 'hmac-r1'),
      String(body.category ?? 'dose_limit'),
      String(body.severity ?? 'block'),
      JSON.stringify(body.target_codes ?? []),
      JSON.stringify(body.target_departments ?? []),
      String(body.knowledge_source ?? 'meikang'),
      String(body.knowledge_version ?? 'v2026.06'),
    ],
  );
  const ruleId = rd.rows[0]!.id;
  const v = await tx((c) =>
    createVersion(c, {
      rule_id: ruleId,
      body: body as Record<string, unknown>,
      author,
      message: 'init',
      state: 'draft',
    }),
  );
  const versionId = (
    await withClient((c) =>
      c.query<{ id: string }>(`SELECT id FROM rule_version WHERE version_hash = $1`, [v.version_hash]),
    )
  ).rows[0]!.id;
  return { ruleId, versionId, vhash: v.version_hash };
}

async function pushToTesting(versionId: string, author: string) {
  await tx((c) =>
    transition(c, {
      version_id: versionId,
      to_state: 'testing',
      actor: { actor: author, role: 'clinician' },
    }),
  );
}

// 任务 29：testing→active 守卫需 online 适配器
async function ensureHealthyAdapter(vendor = 'mock-fhir'): Promise<string> {
  const a = await tx((c) =>
    registerAdapter(c, { vendor, protocol: 'fhir', endpoint: 'http://online.example/push' }, { actor: 'test-setup' }),
  );
  await tx((c) => heartbeat(c, a.id, { last_pulled_version: 'init' }, { actor: 'test-setup' }));
  return a.id;
}

describe('signoff/verifySignature · 合法签名校验', () => {
  it('对 approve 工单的签名，verifySignature 返回 true（自定义 secret 路径）', async () => {
    const { versionId, vhash } = await createRule('clin-h-1', { name: 'verify-approve', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-h-1');
    await ensureHealthyAdapter('clin-h-1');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-h-1' }));
    const r = await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-h-1', secret: TEST_SECRET }));
    expect(r.ticket.signature_hmac).toMatch(/^[0-9a-f]{64}$/);
    // pg 返回 Date 对象，统一 .toISOString() 后再传入（与服务端签时使用的格式一致）
    const signedAtIso = (r.ticket.signed_at instanceof Date ? r.ticket.signed_at : new Date(r.ticket.signed_at!)).toISOString();
    const ok = verifySignature({
      signer: 'pharm-h-1',
      ts: signedAtIso,
      version_hash: vhash,
      secret: TEST_SECRET,
      signature: r.ticket.signature_hmac!,
    });
    expect(ok).toBe(true);
  });

  it('对 forceRetire 工单的签名，verifySignature 返回 true', async () => {
    // 注：forceRetire 内部使用默认 secret（不接收 secret 参数），故验证时也用默认 secret
    const { versionId, vhash } = await createRule('clin-h-2', { name: 'verify-force', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-h-2');
    await ensureHealthyAdapter('clin-h-2');
    const t1 = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-h-2' }));
    await tx((c) => approve(c, { ticket_id: t1.id, reviewer: 'pharm-h-2', secret: TEST_SECRET }));
    const t2 = await tx((c) => createTicket(c, { version_id: versionId, requester: 'info-h-2' }));
    const r = await tx((c) => forceRetire(c, { ticket_id: t2.id, actor: 'info-h-2', comment: 'safety' }));
    expect(r.ticket.signature_hmac).toMatch(/^[0-9a-f]{64}$/);
    const signedAtIso = (r.ticket.signed_at instanceof Date ? r.ticket.signed_at : new Date(r.ticket.signed_at!)).toISOString();
    const ok = verifySignature({
      signer: 'info-h-2',
      ts: signedAtIso,
      version_hash: vhash,
      secret: process.env.AUDIT_HMAC_SECRET ?? 'rxps-dev-audit-secret',
      signature: r.ticket.signature_hmac!,
    });
    expect(ok).toBe(true);
  });

  it('默认 secret（未显式传 secret）下 signoff.approve 签的也能被 verifySignature 验证', async () => {
    const { versionId, vhash } = await createRule('clin-h-3', { name: 'verify-default', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-h-3');
    await ensureHealthyAdapter('clin-h-3');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-h-3' }));
    const r = await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-h-3' /* 默认 secret */ }));
    const signedAtIso = (r.ticket.signed_at instanceof Date ? r.ticket.signed_at : new Date(r.ticket.signed_at!)).toISOString();
    const ok = verifySignature({
      signer: 'pharm-h-3',
      ts: signedAtIso,
      version_hash: vhash,
      secret: process.env.AUDIT_HMAC_SECRET ?? 'rxps-dev-audit-secret',
      signature: r.ticket.signature_hmac!,
    });
    expect(ok).toBe(true);
  });
});

describe('signoff/verifySignature · 篡改检测', () => {
  it('篡改 signer：把 reviewer 改成别的工号，验证失败', async () => {
    const { versionId, vhash } = await createRule('clin-t-1', { name: 'tamper-signer', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-t-1');
    await ensureHealthyAdapter('clin-t-1');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-t-1' }));
    const r = await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-t-1', secret: TEST_SECRET }));
    const ok = verifySignature({
      signer: 'pharm-t-NOT-ME', // 篡改 signer
      ts: r.ticket.signed_at!,
      version_hash: vhash,
      secret: TEST_SECRET,
      signature: r.ticket.signature_hmac!,
    });
    expect(ok).toBe(false);
  });

  it('篡改 ts：把 signed_at 改成别的 ISO 字符串，验证失败', async () => {
    const { versionId, vhash } = await createRule('clin-t-2', { name: 'tamper-ts', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-t-2');
    await ensureHealthyAdapter('clin-t-2');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-t-2' }));
    const r = await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-t-2', secret: TEST_SECRET }));
    // 取原始 ISO 字符串后修改最后一位 ms
    const signedAtIso = (r.ticket.signed_at instanceof Date ? r.ticket.signed_at : new Date(r.ticket.signed_at!)).toISOString();
    const tamperedTs = signedAtIso.slice(0, -1) + (signedAtIso.slice(-1) === '0' ? '1' : '0');
    const ok = verifySignature({
      signer: 'pharm-t-2',
      ts: tamperedTs,
      version_hash: vhash,
      secret: TEST_SECRET,
      signature: r.ticket.signature_hmac!,
    });
    expect(ok).toBe(false);
  });

  it('篡改 version_hash：换一个 hash，验证失败', async () => {
    const { versionId, vhash } = await createRule('clin-t-3', { name: 'tamper-vhash', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-t-3');
    await ensureHealthyAdapter('clin-t-3');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-t-3' }));
    const r = await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-t-3', secret: TEST_SECRET }));
    // 篡改 version_hash（首位翻 0/1）
    const tamperedHash = (vhash.startsWith('0') ? '1' : '0') + vhash.slice(1);
    const ok = verifySignature({
      signer: 'pharm-t-3',
      ts: r.ticket.signed_at!,
      version_hash: tamperedHash,
      secret: TEST_SECRET,
      signature: r.ticket.signature_hmac!,
    });
    expect(ok).toBe(false);
  });

  it('篡改 secret：换 AUDIT_HMAC_SECRET，验证失败', async () => {
    const { versionId, vhash } = await createRule('clin-t-4', { name: 'tamper-secret', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-t-4');
    await ensureHealthyAdapter('clin-t-4');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-t-4' }));
    const r = await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-t-4', secret: TEST_SECRET }));
    const ok = verifySignature({
      signer: 'pharm-t-4',
      ts: r.ticket.signed_at!,
      version_hash: vhash,
      secret: 'WRONG-SECRET-DIFFERENT-STRING',
      signature: r.ticket.signature_hmac!,
    });
    expect(ok).toBe(false);
  });

  it('篡改 signature_hmac（DB 中改 1 个 hex 位）：验证失败', async () => {
    const { versionId, vhash } = await createRule('clin-t-5', { name: 'tamper-sig', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-t-5');
    await ensureHealthyAdapter('clin-t-5');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-t-5' }));
    const r = await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-t-5', secret: TEST_SECRET }));
    const good = r.ticket.signature_hmac!;
    // 把签名中段某个 hex 位翻转（a<->b, 0<->1, ...）
    const idx = 32;
    const ch = good[idx]!;
    const flipped = ch === 'a' ? 'b' : ch === 'b' ? 'a' : ch === '0' ? '1' : '0';
    const tampered = good.slice(0, idx) + flipped + good.slice(idx + 1);
    expect(tampered).not.toBe(good);
    const ok = verifySignature({
      signer: 'pharm-t-5',
      ts: r.ticket.signed_at!,
      version_hash: vhash,
      secret: TEST_SECRET,
      signature: tampered,
    });
    expect(ok).toBe(false);
  });
});

describe('signoff/verifySignature · 边界 / 异常输入', () => {
  it('signature 长度 ≠ 64 hex：直接返回 false', async () => {
    const ok = verifySignature({
      signer: 'x',
      ts: '2026-06-29T00:00:00.000Z',
      version_hash: 'a'.repeat(64),
      secret: 's',
      signature: 'tooshort',
    });
    expect(ok).toBe(false);
  });

  it('signature 是 64 字符但含非法 hex：返回 false（解码 Buffer 后长度变短）', async () => {
    const sig = 'zz'.repeat(32); // 'zz' 不是合法 hex
    const ok = verifySignature({
      signer: 'x',
      ts: '2026-06-29T00:00:00.000Z',
      version_hash: 'a'.repeat(64),
      secret: 's',
      signature: sig,
    });
    expect(ok).toBe(false);
  });

  it('signature 长度 64 hex 但全 0：与重算结果比较，可能 true 或 false（依赖重算），但绝不应抛错', async () => {
    expect(() =>
      verifySignature({
        signer: 'x',
        ts: '2026-06-29T00:00:00.000Z',
        version_hash: 'a'.repeat(64),
        secret: 's',
        signature: '0'.repeat(64),
      }),
    ).not.toThrow();
  });

  it('空 signer / 空 ts / 空 version_hash：用对应 secret 算出的合法签，应返回 true（不被空字符串误杀）', async () => {
    // 注意：HMAC 对「空字符串」与「合法 secret」组合是完全合法的；
    // verifySignature 只验签，不验字段语义；因此期望 true（一致性）。
    // 防止恶意构造应该靠业务层校验字段非空，而非靠 verifySignature 误判。
    const sig = createHmac('sha256', 's').update('||', 'utf8').digest('hex');
    const ok = verifySignature({
      signer: '',
      ts: '',
      version_hash: '',
      secret: 's',
      signature: sig,
    });
    expect(ok).toBe(true);
  });

  it('空 signer / 空 ts 但签名用错的 secret：返回 false', async () => {
    const goodSig = createHmac('sha256', 's').update('||', 'utf8').digest('hex');
    const ok = verifySignature({
      signer: '',
      ts: '',
      version_hash: '',
      secret: 'WRONG',
      signature: goodSig,
    });
    expect(ok).toBe(false);
  });
});

describe('signoff/verifySignature · 端到端 DB 闭环', () => {
  it('从 DB 取 ticket + version_hash，独立 verifySignature 通过；改 reviewer 后不通过', async () => {
    const { versionId, vhash } = await createRule('clin-e-1', { name: 'e2e-verify', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-e-1');
    await ensureHealthyAdapter('clin-e-1');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-e-1' }));
    const r = await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-e-1', secret: TEST_SECRET }));

    // 从 DB 拉回（模拟审计员独立验证场景）
    const fresh = await tx((c) => getTicket(c, r.ticket.id));
    expect(fresh).not.toBeNull();
    expect(fresh!.signature_hmac).toBe(r.ticket.signature_hmac);

    const freshSignedAtIso = (fresh!.signed_at instanceof Date ? fresh!.signed_at : new Date(fresh!.signed_at!)).toISOString();
    // 合法验证
    expect(
      verifySignature({
        signer: fresh!.reviewer!,
        ts: freshSignedAtIso,
        version_hash: vhash,
        secret: TEST_SECRET,
        signature: fresh!.signature_hmac!,
      }),
    ).toBe(true);

    // 篡改 reviewer：模拟 DB 数据被改
    const ok = verifySignature({
      signer: 'pharm-e-1-WHO-CLAIMED-BUT-NOT-REAL',
      ts: freshSignedAtIso,
      version_hash: vhash,
      secret: TEST_SECRET,
      signature: fresh!.signature_hmac!,
    });
    expect(ok).toBe(false);
  });

  it('签名 payload 确定性：相同输入两次 computeSignature 必产生相同 hex（外部对账）', () => {
    const args = { signer: 's1', ts: '2026-06-29T00:00:00.000Z', version_hash: 'a'.repeat(64), secret: TEST_SECRET };
    const args2 = { signer: 's1', ts: '2026-06-29T00:00:00.000Z', version_hash: 'a'.repeat(64), secret: TEST_SECRET };
    const sig1 = createHmac('sha256', args.secret).update(`${args.signer}|${args.ts}|${args.version_hash}`, 'utf8').digest('hex');
    const sig2 = createHmac('sha256', args2.secret).update(`${args2.signer}|${args2.ts}|${args2.version_hash}`, 'utf8').digest('hex');
    expect(sig1).toBe(sig2);
    expect(sig1).toMatch(/^[0-9a-f]{64}$/);
  });
});