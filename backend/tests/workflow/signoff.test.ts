/**
 * rx-policy-station · workflow/signoff 单测（PGlite）
 *
 * 覆盖范围（task 22）：
 *   - createTicket：新建 pending / 拒绝重复 pending / 拒绝 retired version
 *   - approve：仅 pending 可 approve / 触发 testing→active / 已 approved 抛 INVALID_TICKET_STATE
 *   - reject：仅 pending 可 reject / 写 comment / 不联动状态机
 *   - forceRetire：仅 pending 可 forceRetire / 联动 active→retired / 已签核 ticket 抛错
 *   - listTicketsForVersion / getTicket / listTicketsByState
 *   - 重签：reject 后允许 author 重新 createTicket（version_id 上挂多张历史工单）
 *   - 与状态机任务 21 联动：approve 触发 testing→active 状态机转换
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { setPoolOverride, closePool, withClient, tx } from '../../src/modules/storage/db';
import { createVersion } from '../../src/modules/storage/versioning';
import { transition, getVersionById } from '../../src/modules/workflow/state-machine';
import {
  createTicket,
  approve,
  reject,
  forceRetire,
  listTicketsForVersion,
  getTicket,
  listTicketsByState,
  WorkflowError,
} from '../../src/modules/workflow/signoff';
import { registerAdapter, heartbeat } from '../../src/modules/adapter/registry';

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

/** 创建一个 rule_definition + draft version */
async function createRule(author: string, body: Record<string, unknown>): Promise<{ ruleId: string; versionId: string; vhash: string }> {
  const rd = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7) RETURNING id`,
    [
      String(body.name ?? 'r1'),
      String(body.category ?? 'dose_limit'),
      String(body.severity ?? 'warn'),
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

/** 直接把 version 推到 testing（无 expr 守卫自动通过） */
async function pushToTesting(versionId: string, author: string) {
  await tx((c) =>
    transition(c, {
      version_id: versionId,
      to_state: 'testing',
      actor: { actor: author, role: 'clinician' },
    }),
  );
}

// 任务 29：testing→active 守卫需 online 适配器；这里集中 helper
async function ensureHealthyAdapter(vendor = 'mock-fhir'): Promise<string> {
  const a = await tx((c) =>
    registerAdapter(c, { vendor, protocol: 'fhir', endpoint: 'http://online.example/push' }, { actor: 'test-setup' }),
  );
  await tx((c) => heartbeat(c, a.id, { last_pulled_version: 'init' }, { actor: 'test-setup' }));
  return a.id;
}

describe('signoff/createTicket', () => {
  it('新建工单后 state=pending，requester / version_id / comment 正确', async () => {
    const { versionId } = await createRule('clin-001', { name: 'create1', category: 'dose_limit', severity: 'warn' });
    await pushToTesting(versionId, 'clin-001');
    const t = await tx((c) =>
      createTicket(c, { version_id: versionId, requester: 'clin-001', comment: 'first sign' }),
    );
    expect(t.state).toBe('pending');
    expect(t.requester).toBe('clin-001');
    expect(t.version_id).toBe(versionId);
    expect(t.comment).toBe('first sign');
    expect(t.reviewer).toBeNull();
    expect(t.signed_at).toBeNull();
    expect(t.signature_hmac).toBeNull();
    expect(t.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('同 version_id 已存在 pending 时再 createTicket 抛 TICKET_PENDING_CONFLICT（DB 部分唯一索引兜底）', async () => {
    const { versionId } = await createRule('clin-002', { name: 'dup1', category: 'dose_limit', severity: 'warn' });
    await pushToTesting(versionId, 'clin-002');
    await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-002' }));
    await expect(
      tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-002' })),
    ).rejects.toMatchObject({ code: 'TICKET_PENDING_CONFLICT' });
  });

  it('rejected 后允许重新 createTicket（version_id 上挂多张历史工单）', async () => {
    const { versionId } = await createRule('clin-003', { name: 'resign', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-003');
    const t1 = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-003' }));
    const r1 = await tx((c) => reject(c, { ticket_id: t1.id, reviewer: 'pharm-003', comment: 'fix please' }));
    expect(r1.state).toBe('rejected');
    // 再次 createTicket（DB 唯一索引 WHERE state='pending'，rejected 不占位）
    const t2 = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-003' }));
    expect(t2.state).toBe('pending');
    expect(t2.id).not.toBe(t1.id);
    // 历史工单列表能查回 t1（rejected）+ t2（pending）
    const all = await tx((c) => listTicketsForVersion(c, versionId));
    expect(all.length).toBe(2);
    const states = all.map((t) => t.state).sort();
    expect(states).toEqual(['pending', 'rejected']);
  });

  it('对 retired version 调用 createTicket 抛 INVALID_TICKET_STATE', async () => {
    const { versionId } = await createRule('clin-004', { name: 'retired-ticket', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-004');
    await ensureHealthyAdapter('clin-004');
    const t1 = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-004' }));
    await tx((c) => approve(c, { ticket_id: t1.id, reviewer: 'pharm-004' }));
    // 走到 active；再强制下线到 retired
    await tx((c) =>
      transition(c, {
        version_id: versionId,
        to_state: 'retired',
        actor: { actor: 'info-004', role: 'info' },
      }),
    );
    // 现在 retired，再建 ticket 应拒绝
    await expect(
      tx((c) => createTicket(c, { version_id: versionId, requester: 'info-004' })),
    ).rejects.toMatchObject({ code: 'INVALID_TICKET_STATE' });
  });

  it('未知 version_id 抛 VERSION_NOT_FOUND', async () => {
    await expect(
      tx((c) =>
        createTicket(c, { version_id: '00000000-0000-0000-0000-000000000000', requester: 'noone' }),
      ),
    ).rejects.toMatchObject({ code: 'VERSION_NOT_FOUND' });
  });

  it('draft 状态版本允许 createTicket（兼容起草期也可签核的特殊场景）', async () => {
    const { versionId } = await createRule('clin-005', { name: 'draft-ticket', category: 'dose_limit', severity: 'warn' });
    // 不 pushToTesting；仍在 draft
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-005' }));
    expect(t.state).toBe('pending');
  });
});

describe('signoff/approve', () => {
  it('approve 后 state=approved，写入 reviewer + signed_at + signature_hmac', async () => {
    const { versionId } = await createRule('clin-100', { name: 'approve1', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-100');
    await ensureHealthyAdapter('clin-100');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-100' }));
    const r = await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-100' }));
    expect(r.ticket.state).toBe('approved');
    expect(r.ticket.reviewer).toBe('pharm-100');
    expect(r.ticket.signed_at).toBeTruthy();
    expect(r.ticket.signature_hmac).toMatch(/^[0-9a-f]{64}$/);
  });

  it('approve 触发 testing→active 状态机转换（与状态机任务 21 联动）', async () => {
    const { versionId } = await createRule('clin-101', { name: 'approve-active', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-101');
    await ensureHealthyAdapter('clin-101');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-101' }));
    const r = await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-101' }));
    expect(r.transition).not.toBeNull();
    expect(r.transition?.from_state).toBe('testing');
    expect(r.transition?.to_state).toBe('active');
    const v = await tx((c) => getVersionById(c, versionId));
    expect(v?.state).toBe('active');
  });

  it('approve 已 approved 工单抛 INVALID_TICKET_STATE', async () => {
    const { versionId } = await createRule('clin-102', { name: 'double-approve', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-102');
    await ensureHealthyAdapter('clin-102');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-102' }));
    await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-102' }));
    await expect(
      tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-102' })),
    ).rejects.toMatchObject({ code: 'INVALID_TICKET_STATE' });
  });

  it('approve rejected 工单抛 INVALID_TICKET_STATE', async () => {
    const { versionId } = await createRule('clin-103', { name: 'approve-rejected', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-103');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-103' }));
    await tx((c) => reject(c, { ticket_id: t.id, reviewer: 'pharm-103', comment: 'no' }));
    await expect(
      tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-103' })),
    ).rejects.toMatchObject({ code: 'INVALID_TICKET_STATE' });
  });

  it('未知 ticket_id 抛 TICKET_NOT_FOUND', async () => {
    await expect(
      tx((c) =>
        approve(c, { ticket_id: '00000000-0000-0000-0000-000000000000', reviewer: 'pharm' }),
      ),
    ).rejects.toMatchObject({ code: 'TICKET_NOT_FOUND' });
  });

  it('approve 在 draft 状态时不动状态机（无 testing→active 副作用）', async () => {
    const { versionId } = await createRule('clin-104', { name: 'approve-draft', category: 'dose_limit', severity: 'warn' });
    // 不 pushToTesting；直接对 draft 建 ticket + approve
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-104' }));
    const r = await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-104' }));
    expect(r.ticket.state).toBe('approved');
    // transition 应当为 null（不发起 draft→active；矩阵上 draft→active 不合法）
    expect(r.transition).toBeNull();
  });
});

describe('signoff/reject', () => {
  it('reject 后 state=rejected，写入 reviewer + signed_at + comment', async () => {
    const { versionId } = await createRule('clin-200', { name: 'reject1', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-200');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-200' }));
    const r = await tx((c) =>
      reject(c, { ticket_id: t.id, reviewer: 'pharm-200', comment: 'rule too aggressive' }),
    );
    expect(r.state).toBe('rejected');
    expect(r.reviewer).toBe('pharm-200');
    expect(r.signed_at).toBeTruthy();
    expect(r.comment).toBe('rule too aggressive');
  });

  it('reject 不联动状态机（version 仍在 testing）', async () => {
    const { versionId } = await createRule('clin-201', { name: 'reject-noop', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-201');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-201' }));
    await tx((c) => reject(c, { ticket_id: t.id, reviewer: 'pharm-201', comment: 'no' }));
    const v = await tx((c) => getVersionById(c, versionId));
    expect(v?.state).toBe('testing');
  });

  it('reject 已 rejected 工单抛 INVALID_TICKET_STATE', async () => {
    const { versionId } = await createRule('clin-202', { name: 'double-reject', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-202');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-202' }));
    await tx((c) => reject(c, { ticket_id: t.id, reviewer: 'pharm-202', comment: 'no' }));
    await expect(
      tx((c) => reject(c, { ticket_id: t.id, reviewer: 'pharm-202', comment: 'still no' })),
    ).rejects.toMatchObject({ code: 'INVALID_TICKET_STATE' });
  });
});

describe('signoff/forceRetire', () => {
  it('forceRetire 后 state=forced_retired，联动 active→retired 状态机', async () => {
    const { versionId } = await createRule('clin-300', { name: 'force-retire1', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-300');
    await ensureHealthyAdapter('clin-300');
    const t1 = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-300' }));
    await tx((c) => approve(c, { ticket_id: t1.id, reviewer: 'pharm-300' }));
    // active；信息科发起强制下线工单 + forceRetire
    const t2 = await tx((c) => createTicket(c, { version_id: versionId, requester: 'info-300' }));
    const r = await tx((c) => forceRetire(c, { ticket_id: t2.id, actor: 'info-300', comment: 'clinical alert' }));
    expect(r.ticket.state).toBe('forced_retired');
    expect(r.ticket.signature_hmac).toMatch(/^[0-9a-f]{64}$/);
    expect(r.transition?.from_state).toBe('active');
    expect(r.transition?.to_state).toBe('retired');
    const v = await tx((c) => getVersionById(c, versionId));
    expect(v?.state).toBe('retired');
  });

  it('forceRetire 对已 approved 工单抛 INVALID_TICKET_STATE', async () => {
    const { versionId } = await createRule('clin-301', { name: 'force-approved', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-301');
    await ensureHealthyAdapter('clin-301');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-301' }));
    await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-301' }));
    await expect(
      tx((c) => forceRetire(c, { ticket_id: t.id, actor: 'info-301' })),
    ).rejects.toMatchObject({ code: 'INVALID_TICKET_STATE' });
  });

  it('forceRetire 对 draft 状态不动状态机（无 active→retired 副作用）', async () => {
    const { versionId } = await createRule('clin-302', { name: 'force-draft', category: 'dose_limit', severity: 'warn' });
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'info-302' }));
    const r = await tx((c) => forceRetire(c, { ticket_id: t.id, actor: 'info-302' }));
    expect(r.ticket.state).toBe('forced_retired');
    // 矩阵上 draft→retired 不合法；transition 应为 null
    expect(r.transition).toBeNull();
  });
});

describe('signoff/queries', () => {
  it('listTicketsForVersion 按 created_at 倒序', async () => {
    const { versionId } = await createRule('clin-400', { name: 'list-multi', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-400');
    const t1 = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-400' }));
    await tx((c) => reject(c, { ticket_id: t1.id, reviewer: 'pharm-400', comment: 'no' }));
    const t2 = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-400' }));
    const all = await tx((c) => listTicketsForVersion(c, versionId));
    expect(all.length).toBe(2);
    expect(all[0]?.id).toBe(t2.id);
    expect(all[1]?.id).toBe(t1.id);
  });

  it('getTicket 找不到时返回 null', async () => {
    const r = await tx((c) => getTicket(c, '00000000-0000-0000-0000-000000000000'));
    expect(r).toBeNull();
  });

  it('listTicketsByState 按状态过滤', async () => {
    const { versionId } = await createRule('clin-401', { name: 'list-by-state', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-401');
    const t1 = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-401' }));
    await tx((c) => reject(c, { ticket_id: t1.id, reviewer: 'pharm-401', comment: 'no' }));
    const t2 = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-401' }));
    void t2;
    const pending = await tx((c) => listTicketsByState(c, 'pending'));
    const rejected = await tx((c) => listTicketsByState(c, 'rejected'));
    expect(pending.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect(pending[0]?.version_id).toBe(versionId);
    expect(rejected[0]?.version_id).toBe(versionId);
  });
});

describe('signoff: 与状态机任务 21 联动', () => {
  it('signoff.approve 触发 testing→active 转换审计（state.transition 审计事件）', async () => {
    const { versionId } = await createRule('clin-500', { name: 'signoff-audit', category: 'dose_limit', severity: 'block' });
    await pushToTesting(versionId, 'clin-500');
    await ensureHealthyAdapter('clin-500');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-500' }));
    await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-500' }));
    // 查最近若干条 audit_event，应包含 signoff.created / signoff.approved / state.transition / rule.version.active
    const r = await withClient((c) =>
      c.query<{ action: string; payload: any }>(
        `SELECT action, payload FROM audit_event ORDER BY id ASC`,
      ),
    );
    const actions = r.rows.map((row) => row.action);
    expect(actions).toContain('signoff.created');
    expect(actions).toContain('signoff.approved');
    expect(actions).toContain('rule.version.active');
    // state.transition 仅在 from != to 时写出
    expect(actions).toContain('state.transition');
  });
});
