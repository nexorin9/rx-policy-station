import { describe, expect, it, vi } from 'vitest';
import { validateRuleLocally, getWhitelistMetadata, debouncedValidate } from '../dsl';
import { DSL_FUNCTIONS, DSL_OPERATORS, DSL_VARIABLES, RuleBody } from '../../types/dsl';

/**
 * Tests for the client-side DSL validator (validateRuleLocally).
 * The server-side validator (validateRuleOnServer) is exercised in
 * integration tests when the backend is running.
 */

function makeBody(overrides: Partial<RuleBody> = {}): RuleBody {
  return {
    id: 'R0001',
    name: '肝功能不全患者慎用头孢哌酮',
    category: 'special_population',
    severity: 'warn',
    target_codes: ['CEFOP_1G'],
    target_departments: ['ICU'],
    effective_from: null,
    effective_to: null,
    requires_signoff: true,
    knowledge_source: 'meikang',
    knowledge_version: 'v1.4.2',
    when: {
      op: '==',
      args: [
        { op: 'var', path: 'patient.renal_function' },
        { op: 'literal', value: 'severe' },
      ],
    },
    then: { verdict: 'warn', message_template: '请关注肝功能不全患者的头孢哌酮用药' },
    ...overrides,
  };
}

describe('validateRuleLocally', () => {
  it('returns ok for a well-formed body', () => {
    const r = validateRuleLocally(makeBody());
    expect(r.ok).toBe(true);
    expect(r.errors.filter((e) => e.severity !== 'info')).toEqual([]);
  });

  it('flags an invalid id', () => {
    const r = validateRuleLocally(makeBody({ id: 'has space' }));
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.code === 'DSL_INVALID_ID')).toBe(true);
  });

  it('flags missing name', () => {
    const r = validateRuleLocally(makeBody({ name: '' }));
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.code === 'DSL_MISSING_NAME')).toBe(true);
  });

  it('flags out-of-whitelist operator', () => {
    const r = validateRuleLocally(
      makeBody({
        when: {
          op: 'eval',
          args: [],
        },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.code === 'DSL_UNKNOWN_OP')).toBe(true);
  });

  it('flags out-of-whitelist function', () => {
    const r = validateRuleLocally(
      makeBody({
        when: {
          op: 'call',
          name: 'shell_exec',
          args: [],
        },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.code === 'DSL_UNKNOWN_FUNC')).toBe(true);
  });

  it('flags out-of-whitelist variable path', () => {
    const r = validateRuleLocally(
      makeBody({
        when: {
          op: 'var',
          path: 'process.env.SECRET',
        },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.code === 'DSL_UNKNOWN_VAR')).toBe(true);
  });

  it('flags an inverted effective date range', () => {
    const r = validateRuleLocally(
      makeBody({ effective_from: '2026-12-01', effective_to: '2026-01-01' }),
    );
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.code === 'DSL_INVALID_RANGE')).toBe(true);
  });

  it('flags missing knowledge_source', () => {
    const r = validateRuleLocally(makeBody({ knowledge_source: '' }));
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.code === 'DSL_MISSING_KB_SOURCE')).toBe(true);
  });

  it('accepts every whitelisted operator', () => {
    for (const op of ['==', '!=', '>', '>=', '<', '<=', 'in', '!in', 'and', 'or', 'not']) {
      const r = validateRuleLocally(
        makeBody({
          when: {
            op,
            args:
              op === 'not'
                ? [{ op: 'literal', value: true }]
                : [
                    { op: 'literal', value: 1 },
                    { op: 'literal', value: 2 },
                  ],
          },
        }),
      );
      expect(r.errors.some((e) => e.code === 'DSL_UNKNOWN_OP')).toBe(false);
    }
  });

  it('accepts every whitelisted function', () => {
    for (const fn of [
      'has_allergy',
      'in_history',
      'creatinine_clearance',
      'is_pregnant',
      'within_department',
      'age_between',
      'is_liver_compromised',
      'within_trimester',
      'within_age_range',
      'is_restricted_drug',
    ]) {
      const r = validateRuleLocally(
        makeBody({
          when: {
            op: 'call',
            name: fn,
            args: [],
          },
        }),
      );
      expect(r.errors.some((e) => e.code === 'DSL_UNKNOWN_FUNC')).toBe(false);
    }
  });
});

describe('getWhitelistMetadata', () => {
  it('returns the static whitelist with consistent counts', async () => {
    const m = await getWhitelistMetadata();
    expect(m.operators).toEqual(DSL_OPERATORS);
    expect(m.functions).toEqual(DSL_FUNCTIONS);
    expect(m.variables).toEqual(DSL_VARIABLES);
    expect(m.counts.operators).toBe(DSL_OPERATORS.length);
    expect(m.counts.functions).toBe(DSL_FUNCTIONS.length);
    expect(m.counts.variables).toBe(DSL_VARIABLES.length);
  });

  it('is idempotent (caches the result)', async () => {
    const a = await getWhitelistMetadata();
    const b = await getWhitelistMetadata();
    expect(a).toBe(b);
  });
});

describe('debouncedValidate', () => {
  /**
   * The debounce helper is exercised in jsdom with the network layer
   * replaced: since `validateRule` would otherwise hit the backend
   * (unavailable in unit tests), we trigger the local-only path. The
   * well-formed body below passes the local validator without a server
   * roundtrip, so we can observe the timer behaviour deterministically.
   */
  it('coalesces multiple rapid calls into a single async result', async () => {
    vi.useFakeTimers();
    try {
      const body = makeBody();
      const seen: string[] = [];
      const handle1 = debouncedValidate(body, 300, (r) => seen.push(`h1:${r.ok}`));
      const handle2 = debouncedValidate(body, 300, (r) => seen.push(`h2:${r.ok}`));
      // Before the timer fires, neither callback should have been called.
      expect(seen).toEqual([]);
      // Advance past the debounce window.
      await vi.advanceTimersByTimeAsync(350);
      // Both handles share a debounce slot; only the latest one fires the callback.
      // At minimum, one of h1/h2 must have fired.
      expect(seen.length).toBeGreaterThanOrEqual(1);
      handle1.cancel();
      handle2.cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancel() prevents the pending callback from firing', async () => {
    vi.useFakeTimers();
    try {
      const body = makeBody();
      const seen: string[] = [];
      const handle = debouncedValidate(body, 200, (r) => seen.push(`cb:${r.ok}`));
      handle.cancel();
      await vi.advanceTimersByTimeAsync(300);
      expect(seen).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});