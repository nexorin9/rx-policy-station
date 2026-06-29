/**
 * rx-policy-station · workflow/preflight 单测
 *
 * 覆盖：
 *   - detectConflicts: severity 冲突 / duplicate target / category mismatch
 *   - detectCoverageGaps: knowledge 缺失 / coverage_low
 *   - LLM stub：env=stub 返回 deterministic 建议
 *   - LLM 不可用降级：不抛错，返回确定性结果
 *   - preflightForVersionHash：从数据库加载 candidate + 同 category active
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { setPoolOverride, closePool, withClient, tx } from '../../src/modules/storage/db';
import { createVersion } from '../../src/modules/storage/versioning';
import {
  preflightHintsForRule,
  preflightForVersionHash,
  registerLlmProvider,
  type CandidateRuleSummary,
  type LlmProvider,
} from '../../src/modules/workflow/preflight';
import { transition } from '../../src/modules/workflow/state-machine';
import fs from 'node:fs';
import path from 'node:path';

let pg: PGlite;

beforeAll(async () => {
  pg = new PGlite();
  setPoolOverride(pg);
  const migrationsDir = path.resolve(__dirname, '../../migrations');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    await pg.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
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

// ----------------------------------------------------------------------------
// 辅助
// ----------------------------------------------------------------------------
async function seedActiveRule(args: {
  name: string;
  category: string;
  severity: string;
  target_codes: string[];
  knowledge_source?: string;
  knowledge_version?: string;
  params?: Record<string, unknown> | null;
}) {
  const rd = await pg.query<{ id: string }>(
    `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version)
     VALUES ($1, $2, $3, $4::jsonb, '[]'::jsonb, $5, $6) RETURNING id`,
    [args.name, args.category, args.severity, JSON.stringify(args.target_codes), args.knowledge_source ?? 'meikang', args.knowledge_version ?? 'v2026.06'],
  );
  const ruleId = rd.rows[0]!.id;
  const body: Record<string, unknown> = {
    name: args.name,
    category: args.category,
    severity: args.severity,
    target_codes: args.target_codes,
    target_departments: ['DEPT_GEN'],
    knowledge_source: args.knowledge_source ?? 'meikang',
    knowledge_version: args.knowledge_version ?? 'v2026.06',
  };
  if (args.params !== undefined) body.params = args.params;
  const v = await tx((c) =>
    createVersion(c, {
      rule_id: ruleId,
      body,
      author: 'seed-author',
      message: 'seed',
      state: 'active',
    }),
  );
  return { ruleId, vhash: v.version_hash };
}

function makeCandidate(over: Partial<CandidateRuleSummary>): CandidateRuleSummary {
  return {
    version_hash: 'cand-' + Math.random().toString(36).slice(2, 10),
    category: 'dose_limit',
    severity: 'warn',
    target_codes: ['A1'],
    target_departments: ['DEPT_GEN'],
    knowledge_source: 'meikang',
    knowledge_version: 'v2026.06',
    ...over,
  };
}

// ----------------------------------------------------------------------------
// Tests
// ----------------------------------------------------------------------------
describe('preflight: detectConflicts', () => {
  it('detects severity_conflict (block vs pass on same target_codes & category)', async () => {
    await seedActiveRule({ name: 'blocker', category: 'dose_limit', severity: 'block', target_codes: ['A1'] });
    const candidate = makeCandidate({ severity: 'pass', target_codes: ['A1'], category: 'dose_limit' });
    const hints = await preflightHintsForRule({
      candidate,
      existing: [
        {
          version_hash: 'existing-1',
          category: 'dose_limit',
          severity: 'block',
          target_codes: ['A1'],
        },
      ],
    });
    expect(hints.conflicts.some((c) => c.type === 'severity_conflict')).toBe(true);
    expect(hints.llm_provider).toBe('stub');
  });

  it('detects duplicate_target for fully identical codes', async () => {
    await seedActiveRule({ name: 'dup1', category: 'dose_limit', severity: 'warn', target_codes: ['X', 'Y'] });
    const candidate = makeCandidate({ severity: 'warn', target_codes: ['X', 'Y'], category: 'dose_limit' });
    const hints = await preflightHintsForRule({
      candidate,
      existing: [
        { version_hash: 'existing-dup', category: 'dose_limit', severity: 'warn', target_codes: ['X', 'Y'] },
      ],
    });
    expect(hints.conflicts.some((c) => c.type === 'duplicate_target')).toBe(true);
  });

  it('no severity_conflict when severities are compatible (warn vs warn); duplicate_target still triggers (different rule)', async () => {
    const candidate = makeCandidate({ severity: 'warn', target_codes: ['A1', 'A2'], category: 'dose_limit' });
    const hints = await preflightHintsForRule({
      candidate,
      existing: [
        { version_hash: 'e1', category: 'dose_limit', severity: 'warn', target_codes: ['B1', 'B2'] },
      ],
    });
    expect(hints.conflicts.length).toBe(0);
  });
});

describe('preflight: detectCoverageGaps', () => {
  it('detects knowledge_missing when candidate has no source', async () => {
    const candidate = makeCandidate({ knowledge_source: undefined, knowledge_version: undefined });
    const hints = await preflightHintsForRule({ candidate, existing: [] });
    expect(hints.coverage_gaps.some((g) => g.type === 'knowledge_missing')).toBe(true);
  });

  it('no knowledge_missing gap when source + version present', async () => {
    const candidate = makeCandidate({ knowledge_source: 'meikang', knowledge_version: 'v2026.06' });
    const hints = await preflightHintsForRule({ candidate, existing: [] });
    expect(hints.coverage_gaps.some((g) => g.type === 'knowledge_missing')).toBe(false);
  });
});

describe('preflight: LLM stub', () => {
  it('returns deterministic suggestions with provider=stub', async () => {
    const candidate = makeCandidate({ category: 'special_population', severity: 'block' });
    const hints = await preflightHintsForRule({ candidate, existing: [] });
    expect(hints.llm_provider).toBe('stub');
    expect(hints.llm_available).toBe(true);
    expect(hints.suggestions.length).toBeGreaterThan(0);
    expect(hints.suggestions.some((s) => s.source === 'deterministic')).toBe(true);
  });

  it('returns extra heuristic suggestion for block-level special_population rules', async () => {
    const candidate = makeCandidate({ category: 'special_population', severity: 'block' });
    const hints = await preflightHintsForRule({ candidate, existing: [] });
    expect(hints.suggestions.some((s) => s.message.includes('special_population'))).toBe(true);
  });

  it('falls back gracefully when LLM provider throws', async () => {
    const brokenProvider: LlmProvider = {
      name: 'broken',
      available: true,
      async generate() {
        throw new Error('LLM down');
      },
    };
    registerLlmProvider('broken-test', brokenProvider);
    const candidate = makeCandidate({});
    const hints = await preflightHintsForRule({ candidate, existing: [], llm_provider: 'broken-test' });
    // 不抛错，返回至少 deterministic 建议
    expect(hints.suggestions.length).toBeGreaterThan(0);
    expect(hints.suggestions[0]!.source).toBe('deterministic');
  });

  it('falls back to stub when LLM_PROVIDER env is unknown', async () => {
    process.env.LLM_PROVIDER = 'unknown-provider';
    const candidate = makeCandidate({});
    const hints = await preflightHintsForRule({ candidate, existing: [] });
    expect(hints.llm_provider).toBe('stub');
    delete process.env.LLM_PROVIDER;
  });
});

describe('preflight: preflightForVersionHash (DB-backed)', () => {
  it('returns hints when version exists with matching category actives', async () => {
    const { vhash } = await seedActiveRule({
      name: 'existing block',
      category: 'dose_limit',
      severity: 'block',
      target_codes: ['Z9'],
    });

    // 新建 candidate version
    const rd = await pg.query<{ id: string }>(
      `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version)
       VALUES ($1, $2, $3, $4::jsonb, '[]'::jsonb, $5, $6) RETURNING id`,
      ['new candidate', 'dose_limit', 'pass', JSON.stringify(['Z9']), 'datong', 'v2026.06'],
    );
    const cV = await tx((c) =>
      createVersion(c, {
        rule_id: rd.rows[0]!.id,
        body: {
          name: 'new candidate',
          category: 'dose_limit',
          severity: 'pass',
          target_codes: ['Z9'],
          target_departments: ['DEPT_GEN'],
        },
        author: 'cand-author',
        state: 'draft',
      }),
    );
    const candHash = cV.version_hash;

    const hints = await withClient((c) => preflightForVersionHash(c, candHash));
    expect(hints.conflicts.some((c2) => c2.type === 'severity_conflict')).toBe(true);
    expect(hints.llm_provider).toBe('stub');
    void vhash;
  });

  it('returns metadata_missing coverage_gap for unknown version_hash', async () => {
    const hints = await withClient((c) => preflightForVersionHash(c, 'nonexistent-hash-xyz'));
    expect(hints.coverage_gaps.some((g) => g.type === 'metadata_missing')).toBe(true);
    expect(hints.llm_available).toBe(false);
  });
});

// ----------------------------------------------------------------------------
// Task 23 · 跨规则一致性 + KB 覆盖率
// ----------------------------------------------------------------------------

describe('preflight: cross-rule dose_limit consistency (task 23)', () => {
  it('detects cross_rule_dose_inconsistency when same drug has different max_dose across rules', async () => {
    const candidate = makeCandidate({
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['D007'],
      knowledge_source: 'meikang',
      knowledge_version: 'v2026.06',
      params: { max_dose: 0.6, unit: 'g' },
    });
    const hints = await preflightHintsForRule({
      candidate,
      existing: [
        {
          version_hash: 'existing-different-dose',
          category: 'dose_limit',
          severity: 'warn',
          target_codes: ['D007'],
          knowledge_source: 'meikang',
          knowledge_version: 'v2026.06',
          params: { max_dose: 1.2, unit: 'g' }, // 2x → 100% delta → severity=high
        },
      ],
    });
    const doseConflict = hints.conflicts.find((c) => c.type === 'cross_rule_dose_inconsistency');
    expect(doseConflict).toBeDefined();
    expect(doseConflict!.severity).toBe('high');
    expect(doseConflict!.field_path).toBe('params.max_dose');
    expect(doseConflict!.divergent_values).toBeDefined();
    expect(doseConflict!.divergent_values!.length).toBe(2);
  });

  it('does NOT flag dose_inconsistency when same drug has identical max_dose across rules', async () => {
    const candidate = makeCandidate({
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['D007'],
      params: { max_dose: 0.6, unit: 'g' },
    });
    const hints = await preflightHintsForRule({
      candidate,
      existing: [
        {
          version_hash: 'existing-same-dose',
          category: 'dose_limit',
          severity: 'warn',
          target_codes: ['D007'],
          params: { max_dose: 0.6, unit: 'g' },
        },
      ],
    });
    expect(hints.conflicts.some((c) => c.type === 'cross_rule_dose_inconsistency')).toBe(false);
  });

  it('flags severity=medium when delta < 20%', async () => {
    const candidate = makeCandidate({
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['D016'],
      params: { max_dose: 500, unit: 'mg' },
    });
    const hints = await preflightHintsForRule({
      candidate,
      existing: [
        {
          version_hash: 'existing-close-dose',
          category: 'dose_limit',
          severity: 'warn',
          target_codes: ['D016'],
          params: { max_dose: 550, unit: 'mg' }, // delta = 9.5%
        },
      ],
    });
    const doseConflict = hints.conflicts.find((c) => c.type === 'cross_rule_dose_inconsistency');
    expect(doseConflict).toBeDefined();
    expect(doseConflict!.severity).toBe('medium');
  });

  it('does NOT flag when candidate has no params.max_dose', async () => {
    const candidate = makeCandidate({
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['D016'],
      params: null,
    });
    const hints = await preflightHintsForRule({
      candidate,
      existing: [
        {
          version_hash: 'existing-with-dose',
          category: 'dose_limit',
          severity: 'warn',
          target_codes: ['D016'],
          params: { max_dose: 500, unit: 'mg' },
        },
      ],
    });
    expect(hints.conflicts.some((c) => c.type === 'cross_rule_dose_inconsistency')).toBe(false);
  });
});

describe('preflight: cross-rule special_population consistency (task 23)', () => {
  it('detects cross_rule_population_inconsistency when populations differ', async () => {
    const candidate = makeCandidate({
      category: 'special_population',
      severity: 'block',
      target_codes: ['D001'],
      params: { populations: ['pregnancy', 'hepatic_c'] },
    });
    const hints = await preflightHintsForRule({
      candidate,
      existing: [
        {
          version_hash: 'existing-different-pop',
          category: 'special_population',
          severity: 'block',
          target_codes: ['D001'],
          params: { populations: ['renal_severe'] },
        },
      ],
    });
    const popConflict = hints.conflicts.find((c) => c.type === 'cross_rule_population_inconsistency');
    expect(popConflict).toBeDefined();
    expect(popConflict!.severity).toBe('high'); // disjoint → high
    expect(popConflict!.field_path).toBe('params.populations');
  });

  it('does NOT flag when populations are identical', async () => {
    const candidate = makeCandidate({
      category: 'special_population',
      severity: 'block',
      target_codes: ['D001'],
      params: { populations: ['pregnancy', 'hepatic_c'] },
    });
    const hints = await preflightHintsForRule({
      candidate,
      existing: [
        {
          version_hash: 'existing-same-pop',
          category: 'special_population',
          severity: 'block',
          target_codes: ['D001'],
          params: { populations: ['hepatic_c', 'pregnancy'] }, // 顺序不同但 sameSet=true
        },
      ],
    });
    expect(hints.conflicts.some((c) => c.type === 'cross_rule_population_inconsistency')).toBe(false);
  });
});

describe('preflight: KB-aware coverage gaps (task 23)', () => {
  it('flags kb_coverage_gap for dose_limit rule without knowledge_source', async () => {
    const candidate = makeCandidate({
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['D007'],
      knowledge_source: '',
      knowledge_version: '',
    });
    const hints = await preflightHintsForRule({ candidate, existing: [] });
    const gap = hints.coverage_gaps.find((g) => g.type === 'kb_coverage_gap');
    expect(gap).toBeDefined();
    expect(gap!.related_drug_codes).toContain('D007');
    expect(gap!.suggestion).toContain('meikang');
  });

  it('flags clinical_guideline_missing for special_population rule without knowledge_source', async () => {
    const candidate = makeCandidate({
      category: 'special_population',
      severity: 'block',
      target_codes: ['D001'],
      knowledge_source: '',
      knowledge_version: '',
    });
    const hints = await preflightHintsForRule({ candidate, existing: [] });
    const gap = hints.coverage_gaps.find((g) => g.type === 'clinical_guideline_missing');
    expect(gap).toBeDefined();
    expect(gap!.related_drug_codes).toContain('D001');
  });

  it('flags payer_restriction_missing for insurance_restriction rule without params.restriction_type', async () => {
    const candidate = makeCandidate({
      category: 'insurance_restriction',
      severity: 'warn',
      target_codes: ['D001'],
      knowledge_source: 'meikang',
      knowledge_version: 'v2026.06',
      params: {},
    });
    const hints = await preflightHintsForRule({ candidate, existing: [] });
    const gap = hints.coverage_gaps.find((g) => g.type === 'payer_restriction_missing');
    expect(gap).toBeDefined();
  });

  it('does NOT flag payer_restriction_missing when restriction_type is set', async () => {
    const candidate = makeCandidate({
      category: 'insurance_restriction',
      severity: 'warn',
      target_codes: ['D001'],
      params: { restriction_type: '限级' },
    });
    const hints = await preflightHintsForRule({ candidate, existing: [] });
    expect(hints.coverage_gaps.some((g) => g.type === 'payer_restriction_missing')).toBe(false);
  });

  it('flags empty_target_codes for dose_limit with no codes', async () => {
    const candidate = makeCandidate({
      category: 'dose_limit',
      severity: 'warn',
      target_codes: [],
    });
    const hints = await preflightHintsForRule({ candidate, existing: [] });
    expect(hints.coverage_gaps.some((g) => g.type === 'empty_target_codes')).toBe(true);
  });
});

describe('preflight: LLM stub suggests cross_rule_consistency_review (task 23)', () => {
  it('emits cross_rule_consistency_review suggestion when dose inconsistencies present', async () => {
    const candidate = makeCandidate({
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['D007'],
      params: { max_dose: 0.6, unit: 'g' },
    });
    const hints = await preflightHintsForRule({
      candidate,
      existing: [
        {
          version_hash: 'existing-diff',
          category: 'dose_limit',
          severity: 'warn',
          target_codes: ['D007'],
          params: { max_dose: 1.2, unit: 'g' },
        },
      ],
    });
    expect(hints.suggestions.some((s) => s.message.includes('跨规则一致性'))).toBe(true);
  });

  it('emits kb_coverage_attach suggestion when KB gaps present', async () => {
    const candidate = makeCandidate({
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['D007'],
      knowledge_source: '',
    });
    const hints = await preflightHintsForRule({ candidate, existing: [] });
    expect(hints.suggestions.some((s) => s.message.includes('知识库'))).toBe(true);
  });
});

describe('preflight: preflightForVersionHash loads body->params for cross-rule consistency (task 23)', () => {
  it('detects cross_rule_dose_inconsistency from DB-loaded candidate + existing', async () => {
    // seed existing rule with max_dose=0.6g for D007
    await seedActiveRule({
      name: 'existing dose D007',
      category: 'dose_limit',
      severity: 'warn',
      target_codes: ['D007'],
      params: { max_dose: 0.6, unit: 'g' },
    });
    // create candidate with max_dose=2g for same D007 → 233% delta → high
    const rd = await pg.query<{ id: string }>(
      `INSERT INTO rule_definition (name, category, severity, target_codes, target_departments, knowledge_source, knowledge_version)
       VALUES ($1, $2, $3, $4::jsonb, '[]'::jsonb, $5, $6) RETURNING id`,
      ['candidate dose D007', 'dose_limit', 'block', JSON.stringify(['D007']), 'meikang', 'v2026.06'],
    );
    const cV = await tx((c) =>
      createVersion(c, {
        rule_id: rd.rows[0]!.id,
        body: {
          name: 'candidate dose D007',
          category: 'dose_limit',
          severity: 'block',
          target_codes: ['D007'],
          target_departments: ['DEPT_GEN'],
          knowledge_source: 'meikang',
          knowledge_version: 'v2026.06',
          params: { max_dose: 2, unit: 'g' },
        },
        author: 'cand-author',
        state: 'draft',
      }),
    );
    const candHash = cV.version_hash;
    const hints = await withClient((c) => preflightForVersionHash(c, candHash));
    const doseConflict = hints.conflicts.find((c) => c.type === 'cross_rule_dose_inconsistency');
    expect(doseConflict).toBeDefined();
    expect(doseConflict!.severity).toBe('high');
  });
});
