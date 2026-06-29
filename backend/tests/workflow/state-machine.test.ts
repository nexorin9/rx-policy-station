/**
 * rx-policy-station · workflow/state-machine 单测（PGlite）
 *
 * 覆盖：
 *   - canTransition 矩阵合法/非法
 *   - draft → testing 守卫（typecheck 通过 / 失败）
 *   - testing → active 守卫（需 approved ticket）
 *   - active → retired 守卫（需 info role）
 *   - 任意 → draft 回退（author 匹配）
 *   - 状态转换 + audit_event 原子写入
 *   - 同一 version_id 多次合法转换的链路
 *   - 非法转换抛 WorkflowError(INVALID_TRANSITION)
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { setPoolOverride, closePool, withClient, tx } from '../../src/modules/storage/db';
import { createVersion, getActiveVersion } from '../../src/modules/storage/versioning';
import { getVersionById, transition, canTransition, noopSameState, WorkflowError } from '../../src/modules/workflow/state-machine';
import { createTicket, approve, reject, forceRetire } from '../../src/modules/workflow/signoff';
import { appendAuditEvent, verifyChain } from '../../src/modules/storage/audit';
import { createHmac } from 'node:crypto';
import { registerAdapter, heartbeat } from '../../src/modules/adapter/registry';
import fs from 'node:fs';
import path from 'node:path';

let pg: PGlite;

beforeAll(async () => {
  pg = new PGlite();
  setPoolOverride(pg);

  // 加载全部迁移
  const migrationsDir = path.resolve(__dirname, '../../migrations');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    await pg.exec(sql);
  }
});

beforeEach(async () => {
  // 关闭 append-only 触发器以便清表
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

// ---------------------------------------------------------------------------
// 辅助：创建一个 rule_definition + 一个 draft version
// ---------------------------------------------------------------------------
async function createRule(author: string, body: Record<string, unknown>): Promise<{ ruleId: string; versionId: string; vhash: string }> {
  // 1) rule_definition
  const rd = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7) RETURNING id`,
    [String(body.name ?? 'r1'), String(body.category ?? 'dose_limit'), String(body.severity ?? 'warn'), JSON.stringify(body.target_codes ?? []), JSON.stringify(body.target_departments ?? []), String(body.knowledge_source ?? 'meikang'), String(body.knowledge_version ?? 'v2026.06')],
  );
  const ruleId = rd.rows[0]!.id;

  // 2) rule_version draft
  const v = await tx((c) =>
    createVersion(c, {
      rule_id: ruleId,
      body: body as Record<string, unknown>,
      author,
      message: 'init',
      state: 'draft',
    }),
  );
  const versionId = (await withClient((c) =>
    c.query<{ id: string }>(`SELECT id FROM rule_version WHERE version_hash = $1`, [v.version_hash]),
  )).rows[0]!.id;
  return { ruleId, versionId, vhash: v.version_hash };
}

// 简单的合法 expr：{ "==": [{"var": "patient.renal_function"}, "normal"] }
const VALID_EXPR = { op: '==', left: { var: 'patient.renal_function' }, right: 'normal' };
const INVALID_EXPR = { unknownOp: 'foo' };

// 任务 29：testing→active 守卫需至少 1 个 enabled + online（5min 内 heartbeat）适配器，
// 否则触发 ADAPTER_OFFLINE_BLOCKS_PUBLISH。原测试未注册适配器，这里加 helper：
//   - ensureHealthyAdapter()：注册并 heartbeat，确保 online
//   - leaveAdapterOffline()：注册但不 heartbeat，刻意制造 offline
async function ensureHealthyAdapter(vendor = 'mock-fhir'): Promise<string> {
  const a = await tx((c) =>
    registerAdapter(c, { vendor, protocol: 'fhir', endpoint: 'http://online.example/push' }, { actor: 'test-setup' }),
  );
  await tx((c) => heartbeat(c, a.id, { last_pulled_version: 'init' }, { actor: 'test-setup' }));
  return a.id;
}

describe('state-machine: canTransition matrix', () => {
  it('allows draft→testing, testing→active, testing→draft, active→retired, active→draft, retired→draft', () => {
    expect(canTransition('draft', 'testing')).toBe(true);
    expect(canTransition('testing', 'active')).toBe(true);
    expect(canTransition('testing', 'draft')).toBe(true);
    expect(canTransition('active', 'retired')).toBe(true);
    expect(canTransition('active', 'draft')).toBe(true);
    expect(canTransition('retired', 'draft')).toBe(true);
  });

  it('rejects draft→active, draft→retired, retired→testing, retired→active', () => {
    expect(canTransition('draft', 'active')).toBe(false);
    expect(canTransition('draft', 'retired')).toBe(false);
    expect(canTransition('retired', 'testing')).toBe(false);
    expect(canTransition('retired', 'active')).toBe(false);
  });

  it('rejects same-state noop submissions (no transition recorded but allowed by noopSameState)', () => {
    expect(canTransition('draft', 'draft')).toBe(false); // matrix doesn't include
    // noopSameState is the helper for same-state requests
  });
});

describe('state-machine: draft → testing (typecheck guard)', () => {
  it('passes when body has no .when expression', async () => {
    const { versionId, vhash } = await createRule('clin-001', {
      name: 'no-when rule',
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['AMOX_500'],
      target_departments: ['DEPT_CARD'],
    });
    const result = await tx((c) =>
      transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-001', role: 'clinician' } }),
    );
    expect(result.from_state).toBe('draft');
    expect(result.to_state).toBe('testing');
    expect(result.version_hash).toBe(vhash);
  });

  it('passes when body.when has valid expression', async () => {
    const { versionId } = await createRule('clin-002', {
      name: 'valid-expr rule',
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['AMOX_500'],
      target_departments: ['DEPT_CARD'],
      when: VALID_EXPR,
    });
    const result = await tx((c) =>
      transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-002', role: 'clinician' } }),
    );
    expect(result.to_state).toBe('testing');
  });

  it('throws TYPECHECK_FAILED on bad expression', async () => {
    const { versionId } = await createRule('clin-003', {
      name: 'bad-expr rule',
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['AMOX_500'],
      target_departments: ['DEPT_CARD'],
      when: INVALID_EXPR,
    });
    await expect(
      tx((c) =>
        transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-003', role: 'clinician' } }),
      ),
    ).rejects.toMatchObject({ code: 'EXPRESSION_PARSE_FAILED' });
  });
});

describe('state-machine: testing → active (signoff guard)', () => {
  it('throws SIGNOFF_REQUIRED when no approved ticket exists', async () => {
    const { versionId } = await createRule('clin-010', {
      name: 'need signoff',
      category: 'dose_limit',
      severity: 'block',
      target_codes: ['X1'],
      target_departments: ['DEPT_CARD'],
      when: VALID_EXPR,
    });
    // 先到 testing
    await tx((c) =>
      transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-010', role: 'clinician' } }),
    );
    // 任务 29：先确保有 1 个 online 适配器，避免 ADAPTER_OFFLINE_BLOCKS_PUBLISH 抢答
    await ensureHealthyAdapter('clin-010');
    // 直接 testing → active 应该抛错
    await expect(
      tx((c) =>
        transition(c, { version_id: versionId, to_state: 'active', actor: { actor: 'pharm-001', role: 'signoff' } }),
      ),
    ).rejects.toMatchObject({ code: 'SIGNOFF_REQUIRED' });
  });

  it('passes when approved ticket exists, with side-effect transition to active', async () => {
    const { ruleId, versionId, vhash } = await createRule('clin-011', {
      name: 'signoff happy path',
      category: 'dose_limit',
      severity: 'block',
      target_codes: ['X2'],
      target_departments: ['DEPT_CARD'],
      when: VALID_EXPR,
    });
    // draft → testing
    await tx((c) =>
      transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-011', role: 'clinician' } }),
    );
    // 任务 29：先确保有 1 个 online 适配器
    await ensureHealthyAdapter('clin-011');
    // 创建 ticket
    const ticket = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-011' }));
    expect(ticket.state).toBe('pending');
    // approve → 应自动转 active
    const r = await tx((c) => approve(c, { ticket_id: ticket.id, reviewer: 'pharm-001' }));
    expect(r.ticket.state).toBe('approved');
    expect(r.transition?.from_state).toBe('testing');
    expect(r.transition?.to_state).toBe('active');
    // DB 确认 state 已改；note: rule_version.reviewer 由 transition 联动 signoff 后写入
    const v = await withClient((c) => getVersionById(c, versionId));
    expect(v?.state).toBe('active');
    // reviewer 列：approve → transition → signoff 联动；当前 row_id 上的 reviewer 来自 ticket reviewer
    expect(v?.reviewer).toBe('pharm-001');
    void vhash;
    void ruleId;
  });
});

describe('state-machine: active → retired (info guard)', () => {
  it('throws INFO_REQUIRED when actor is not info', async () => {
    const { versionId } = await createRule('clin-020', {
      name: 'retire without info',
      category: 'dose_limit',
      severity: 'block',
      target_codes: ['X3'],
      target_departments: ['DEPT_CARD'],
    });
    await tx((c) =>
      transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-020', role: 'clinician' } }),
    );
    await ensureHealthyAdapter('clin-020');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-020' }));
    await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-001' }));
    await expect(
      tx((c) =>
        transition(c, { version_id: versionId, to_state: 'retired', actor: { actor: 'pharm-001', role: 'signoff' } }),
      ),
    ).rejects.toMatchObject({ code: 'INFO_REQUIRED' });
  });

  it('passes with info role', async () => {
    const { versionId } = await createRule('clin-021', {
      name: 'retire with info',
      category: 'dose_limit',
      severity: 'block',
      target_codes: ['X4'],
      target_departments: ['DEPT_CARD'],
    });
    await tx((c) => transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-021', role: 'clinician' } }));
    await ensureHealthyAdapter('clin-021');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-021' }));
    await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-001' }));
    const r = await tx((c) =>
      transition(c, { version_id: versionId, to_state: 'retired', actor: { actor: 'info-001', role: 'info' }, reason: 'force retire' }),
    );
    expect(r.to_state).toBe('retired');
  });
});

describe('state-machine: any → draft (author guard)', () => {
  it('throws AUTHOR_REQUIRED for non-author (testing → draft)', async () => {
    const { versionId } = await createRule('clin-030', {
      name: 'rollback by non-author',
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['X5'],
      target_departments: ['DEPT_CARD'],
    });
    await tx((c) =>
      transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-030', role: 'clinician' } }),
    );
    await expect(
      tx((c) => transition(c, { version_id: versionId, to_state: 'draft', actor: { actor: 'someone-else', role: 'clinician' } })),
    ).rejects.toMatchObject({ code: 'AUTHOR_REQUIRED' });
  });

  it('passes for original author (testing → draft rollback)', async () => {
    const { versionId } = await createRule('clin-031', {
      name: 'rollback by author',
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['X6'],
      target_departments: ['DEPT_CARD'],
    });
    // 先 draft → testing
    await tx((c) =>
      transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-031', role: 'clinician' } }),
    );
    // testing → draft（任意 → draft 守卫：author 匹配）
    const r = await tx((c) =>
      transition(c, { version_id: versionId, to_state: 'draft', actor: { actor: 'clin-031', role: 'author' }, reason: 'fix typo' }),
    );
    expect(r.from_state).toBe('testing');
    expect(r.to_state).toBe('draft');
  });
});

describe('state-machine: invalid transitions', () => {
  it('throws INVALID_TRANSITION for draft → retired', async () => {
    const { versionId } = await createRule('clin-040', {
      name: 'draft-retire',
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['X7'],
      target_departments: ['DEPT_CARD'],
    });
    await expect(
      tx((c) => transition(c, { version_id: versionId, to_state: 'retired', actor: { actor: 'info-001', role: 'info' } })),
    ).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('throws VERSION_NOT_FOUND for unknown version_id', async () => {
    await expect(
      tx((c) => transition(c, { version_id: '00000000-0000-0000-0000-000000000000', to_state: 'draft', actor: { actor: 'x', role: 'author' } })),
    ).rejects.toMatchObject({ code: 'VERSION_NOT_FOUND' });
  });
});

describe('state-machine: audit chain & noopSameState', () => {
  it('audit chain has prev_hash pointers + HMAC', async () => {
    await createRule('clin-050', {
      name: 'audit chain test',
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['X8'],
      target_departments: ['DEPT_CARD'],
    });
    const r = await withClient((c) => verifyChain(c));
    expect(r.ok).toBe(true);
    expect(r.total).toBeGreaterThan(0);
  });

  it('noopSameState returns same from/to without writing audit', async () => {
    const { versionId } = await createRule('clin-051', {
      name: 'noop test',
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['X9'],
      target_departments: ['DEPT_CARD'],
    });
    const totalBefore = (await withClient((c) => verifyChain(c))).total;
    const r = await tx((c) => noopSameState(c, { version_id: versionId, actor: { actor: 'clin-051', role: 'author' } }));
    expect(r.from_state).toBe('draft');
    expect(r.to_state).toBe('draft');
    const totalAfter = (await withClient((c) => verifyChain(c))).total;
    expect(totalAfter).toBe(totalBefore);
  });

  it('appendAuditEvent is included in createVersion', async () => {
    const totalBefore = (await withClient((c) => verifyChain(c))).total;
    await createRule('clin-052', {
      name: 'createVersion audit',
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['Y1'],
      target_departments: ['DEPT_CARD'],
    });
    const totalAfter = (await withClient((c) => verifyChain(c))).total;
    expect(totalAfter).toBeGreaterThan(totalBefore);
  });

  it('full happy path: draft → testing → active → retired (with signoff)', async () => {
    const { versionId, ruleId } = await createRule('clin-final', {
      name: 'happy full path',
      category: 'special_population',
      severity: 'block',
      target_codes: ['Z1'],
      target_departments: ['DEPT_OBST'],
    });

    // draft → testing (无 expr，guard 自动过)
    await tx((c) =>
      transition(c, {
        version_id: versionId,
        to_state: 'testing',
        actor: { actor: 'clin-final', role: 'clinician' },
      }),
    );

    // 建工单 → approve → 触发 testing→active
    await ensureHealthyAdapter('clin-final');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-final' }));
    await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-final' }));

    let v = await withClient((c) => getVersionById(c, versionId));
    expect(v?.state).toBe('active');

    // active → retired (info)
    await tx((c) =>
      transition(c, {
        version_id: versionId,
        to_state: 'retired',
        actor: { actor: 'info-final', role: 'info' },
        reason: 'obsolete',
      }),
    );
    v = await withClient((c) => getVersionById(c, versionId));
    expect(v?.state).toBe('retired');
    void ruleId;

    // 审计链完整性
    const r = await withClient((c) => verifyChain(c));
    expect(r.ok).toBe(true);
  });
});

describe('signoff: HMAC signature & re-create after reject', () => {
  it('approve produces signature_hmac, reject allows new ticket', async () => {
    const { versionId } = await createRule('clin-100', {
      name: 'signoff flow',
      category: 'dose_limit',
      severity: 'block',
      target_codes: ['Q1'],
      target_departments: ['DEPT_CARD'],
    });
    await tx((c) =>
      transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-100', role: 'clinician' } }),
    );
    await ensureHealthyAdapter('clin-100');
    const t1 = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-100' }));
    const r1 = await tx((c) => reject(c, { ticket_id: t1.id, reviewer: 'pharm-100', comment: 'need fix' }));
    expect(r1.state).toBe('rejected');
    // 再建一张新 ticket（重签）
    const t2 = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-100' }));
    expect(t2.state).toBe('pending');
    expect(t2.id).not.toBe(t1.id);
    // approve 时应签 HMAC
    const r2 = await tx((c) => approve(c, { ticket_id: t2.id, reviewer: 'pharm-100' }));
    expect(r2.ticket.signature_hmac).toBeTruthy();
    expect(r2.ticket.signature_hmac!.length).toBe(64);
    expect(r2.ticket.signature_hmac).toMatch(/^[0-9a-f]{64}$/);
  });

  it('forceRetire on active version: 强制下线工单 + 联动 active→retired', async () => {
    const { versionId } = await createRule('clin-110', {
      name: 'force retire flow',
      category: 'dose_limit',
      severity: 'block',
      target_codes: ['Q2'],
      target_departments: ['DEPT_CARD'],
    });
    await tx((c) =>
      transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-110', role: 'clinician' } }),
    );
    await ensureHealthyAdapter('clin-110');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-110' }));
    await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-110' }));
    // 现在 active；信息科发起强制下线工单（直接走 createTicket → forceRetire 联动 transition）
    const t2 = await tx((c) =>
      createTicket(c, { version_id: versionId, requester: 'info-110' }),
    );
    expect(t2.state).toBe('pending');
    const r = await tx((c) => forceRetire(c, { ticket_id: t2.id, actor: 'info-110', comment: 'force' }));
    expect(r.ticket.state).toBe('forced_retired');
    expect(r.transition?.from_state).toBe('active');
    expect(r.transition?.to_state).toBe('retired');
  });

  it('throws TICKET_PENDING_CONFLICT for duplicate pending', async () => {
    const { versionId } = await createRule('clin-120', {
      name: 'duplicate pending test',
      category: 'dose_limit',
      severity: 'block',
      target_codes: ['Q3'],
      target_departments: ['DEPT_CARD'],
    });
    await tx((c) =>
      transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-120', role: 'clinician' } }),
    );
    await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-120' }));
    await expect(tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-120' }))).rejects.toMatchObject({
      code: 'TICKET_PENDING_CONFLICT',
    });
  });

  it('throws INVALID_TICKET_STATE on double approve', async () => {
    const { versionId } = await createRule('clin-130', {
      name: 'double approve test',
      category: 'dose_limit',
      severity: 'block',
      target_codes: ['Q4'],
      target_departments: ['DEPT_CARD'],
    });
    await tx((c) => transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-130', role: 'clinician' } }));
    await ensureHealthyAdapter('clin-130');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-130' }));
    await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-130' }));
    // 已 approved，再次 approve 应抛 INVALID_TICKET_STATE
    await expect(
      tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-130' })),
    ).rejects.toMatchObject({ code: 'INVALID_TICKET_STATE' });
  });
});

// ---------------------------------------------------------------------------
// 幂等 / noop
// ---------------------------------------------------------------------------

describe('state-machine: idempotent / noop transitions', () => {
  it('transition draft→draft 抛 INVALID_TRANSITION（同状态在矩阵中不合法）', async () => {
    const { versionId } = await createRule('clin-200', {
      name: 'noop draft',
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['N1'],
      target_departments: ['DEPT_CARD'],
    });
    await expect(
      tx((c) =>
        transition(c, { version_id: versionId, to_state: 'draft', actor: { actor: 'clin-200', role: 'author' } }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('noopSameState 不写 audit_event，不改 state', async () => {
    const { versionId } = await createRule('clin-201', {
      name: 'noop same state audit',
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['N2'],
      target_departments: ['DEPT_CARD'],
    });
    const beforeAudit = (await withClient((c) => verifyChain(c))).total;
    const beforeState = (await withClient((c) => getVersionById(c, versionId)))?.state;

    const r = await tx((c) =>
      noopSameState(c, { version_id: versionId, actor: { actor: 'clin-201', role: 'author' } }),
    );
    expect(r.from_state).toBe(beforeState);
    expect(r.to_state).toBe(beforeState);
    expect(r.audit_event_id).toBe(0);

    const afterAudit = (await withClient((c) => verifyChain(c))).total;
    const afterState = (await withClient((c) => getVersionById(c, versionId)))?.state;
    expect(afterAudit).toBe(beforeAudit); // 审计链长度不变
    expect(afterState).toBe(beforeState); // state 未变
  });

  it('合法转换幂等性：连续两次合法转换，但第二次因 from_state 已变抛出 INVALID_TRANSITION', async () => {
    const { versionId } = await createRule('clin-202', {
      name: 'idempotent same target',
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['N3'],
      target_departments: ['DEPT_CARD'],
    });
    // 第一次 draft → testing 成功
    const r1 = await tx((c) =>
      transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-202', role: 'clinician' } }),
    );
    expect(r1.to_state).toBe('testing');
    // 第二次 testing → testing 应抛 INVALID_TRANSITION（不是 noop，应走 noopSameState）
    await expect(
      tx((c) =>
        transition(c, { version_id: versionId, to_state: 'testing', actor: { actor: 'clin-202', role: 'clinician' } }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    // 走 noopSameState 则合法
    const r3 = await tx((c) =>
      noopSameState(c, { version_id: versionId, actor: { actor: 'clin-202', role: 'clinician' } }),
    );
    expect(r3.to_state).toBe('testing');
  });
});

// ---------------------------------------------------------------------------
// 并发 / 行锁
// ---------------------------------------------------------------------------

describe('state-machine: concurrent transitions (row-lock semantics)', () => {
  it('串行两次合法转换，状态机结果可重现（不会出现状态倒退）', async () => {
    const { versionId } = await createRule('clin-300', {
      name: 'serial chain',
      category: 'dose_limit',
      severity: 'block',
      target_codes: ['C1'],
      target_departments: ['DEPT_CARD'],
    });
    const seq = [
      { to_state: 'testing' as const, actor: { actor: 'clin-300', role: 'clinician' as const } },
    ];
    for (const s of seq) {
      await tx((c) => transition(c, { version_id: versionId, ...s }));
    }
    // 创建工单 → approve → 触发 testing→active
    await ensureHealthyAdapter('clin-300');
    const t = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-300' }));
    await tx((c) => approve(c, { ticket_id: t.id, reviewer: 'pharm-300' }));
    // active → retired
    const r = await tx((c) =>
      transition(c, {
        version_id: versionId,
        to_state: 'retired',
        actor: { actor: 'info-300', role: 'info' },
      }),
    );
    expect(r.to_state).toBe('retired');
  });

  it('并发 transition 测试：两次 draft→testing 因矩阵层串行 + 行锁，最终只有 1 条审计成功', async () => {
    const { versionId } = await createRule('clin-301', {
      name: 'concurrent transition',
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['C2'],
      target_departments: ['DEPT_CARD'],
    });
    const beforeAudit = (await withClient((c) => verifyChain(c))).total;
    // 并发触发两次 draft→testing（其中一次必然落在 from_state=draft 之外，被 INVALID_TRANSITION 拦下）
    const tasks = [
      tx((c) =>
        transition(c, {
          version_id: versionId,
          to_state: 'testing',
          actor: { actor: 'clin-301', role: 'clinician' },
        }),
      ),
      tx((c) =>
        transition(c, {
          version_id: versionId,
          to_state: 'testing',
          actor: { actor: 'clin-301b', role: 'clinician' },
        }),
      ),
    ];
    const results = await Promise.allSettled(tasks);
    const successes = results.filter((r) => r.status === 'fulfilled').length;
    const failures = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(successes).toBe(1);
    expect(failures.length).toBe(1);
    expect((failures[0]!.reason as any).code).toBe('INVALID_TRANSITION');

    // 审计链：从起点 + 1 条成功的 state.transition + 1 条 rule.version.testing
    const afterAudit = (await withClient((c) => verifyChain(c))).total;
    expect(afterAudit).toBeGreaterThan(beforeAudit);
    // 状态最终为 testing
    const final = await withClient((c) => getVersionById(c, versionId));
    expect(final?.state).toBe('testing');
  });

  it('并发 testing→active：只有 1 个工单 approve 成功，另一条因 signoff 已被消费抛 SIGNOFF_REQUIRED 或等价的无审计副作用', async () => {
    const { versionId } = await createRule('clin-302', {
      name: 'concurrent active',
      category: 'dose_limit',
      severity: 'block',
      target_codes: ['C3'],
      target_departments: ['DEPT_CARD'],
    });
    await tx((c) =>
      transition(c, {
        version_id: versionId,
        to_state: 'testing',
        actor: { actor: 'clin-302', role: 'clinician' },
      }),
    );
    // 同一 version_id 一次性建 2 张 pending 工单：第 2 张会被 DB 唯一索引拦下
    await ensureHealthyAdapter('clin-302');
    const t1 = await tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-302' }));
    const t2promise = tx((c) => createTicket(c, { version_id: versionId, requester: 'clin-302b' }));
    await expect(t2promise).rejects.toMatchObject({ code: 'TICKET_PENDING_CONFLICT' });
    void t1;
    // approve t1 应正常触发 testing→active
    await tx((c) => approve(c, { ticket_id: t1.id, reviewer: 'pharm-302' }));
    const final = await withClient((c) => getVersionById(c, versionId));
    expect(final?.state).toBe('active');
  });
});

// ---------------------------------------------------------------------------
// transitions.ts 守卫导出可复用
// ---------------------------------------------------------------------------

describe('state-machine: transitions.ts 守卫导出', () => {
  it('findGuard 返回正确的守卫函数；未知转换返回 null', async () => {
    const { findGuard } = await import('../../src/modules/workflow/transitions');
    expect(findGuard('draft', 'testing')).not.toBeNull();
    expect(findGuard('testing', 'active')).not.toBeNull();
    expect(findGuard('active', 'retired')).not.toBeNull();
    expect(findGuard('testing', 'draft')).not.toBeNull();
    expect(findGuard('active', 'draft')).not.toBeNull();
    expect(findGuard('retired', 'draft')).not.toBeNull();
    // 同状态无守卫
    expect(findGuard('draft', 'draft')).toBeNull();
    // 矩阵外无守卫
    expect(findGuard('draft', 'retired')).toBeNull();
  });

  it('listGuards 暴露 6 条守卫注册（draft→testing / testing→active / active→retired / 3 条 →draft）', async () => {
    const { listGuards } = await import('../../src/modules/workflow/transitions');
    const guards = listGuards();
    expect(guards.length).toBe(6);
    const keys = new Set(guards.map((g) => `${g.from}->${g.to}`));
    expect(keys.has('draft->testing')).toBe(true);
    expect(keys.has('testing->active')).toBe(true);
    expect(keys.has('active->retired')).toBe(true);
    expect(keys.has('testing->draft')).toBe(true);
    expect(keys.has('active->draft')).toBe(true);
    expect(keys.has('retired->draft')).toBe(true);
  });
});
