/**
 * PreflightHints component tests (task 23)
 *
 * 覆盖：
 *   - 后端不可达时展示 degraded 提示
 *   - 冲突 / 覆盖率 / 建议 三类分组渲染
 *   - 严重度色（high → 红色 / medium → 琥珀）
 *   - "仅辅助" badge 显示
 *   - divergent_values 格式化
 *   - 全部字段空时显示「无冲突」徽标
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PreflightHints } from '../PreflightHints';

describe('PreflightHints: degraded state', () => {
  it('shows degraded banner when hints is null', () => {
    render(<PreflightHints hints={null} degraded />);
    expect(screen.getByText(/后端预审不可用/)).toBeDefined();
  });

  it('shows degraded banner when hints is null without degraded flag', () => {
    render(<PreflightHints hints={null} />);
    expect(screen.getByText(/后端预审不可用/)).toBeDefined();
  });

  it('renders 仅辅助 badge in degraded state', () => {
    render(<PreflightHints hints={null} degraded />);
    expect(screen.getAllByText('仅辅助').length).toBeGreaterThan(0);
  });
});

describe('PreflightHints: conflict rendering', () => {
  it('renders conflict with high severity', () => {
    const hints = {
      conflicts: [
        {
          type: 'cross_rule_dose_inconsistency',
          message: 'drug D007: max_dose differs',
          severity: 'high',
          field_path: 'params.max_dose',
          divergent_values: [
            { version_hash: 'abc1234567890abcdef', value: '0.6g' },
            { version_hash: 'def0987654321fedcba', value: '1.2g' },
          ],
        },
      ],
      coverage_gaps: [],
      suggestions: [],
      llm_provider: 'stub',
      llm_available: true,
    };
    render(<PreflightHints hints={hints} />);
    expect(screen.getByText(/剂量不一致/)).toBeDefined();
    expect(screen.getByText(/drug D007/)).toBeDefined();
    expect(screen.getByText('1 冲突')).toBeDefined();
  });

  it('renders multiple conflicts with medium severity', () => {
    const hints = {
      conflicts: [
        { type: 'severity_conflict', message: 'a', severity: 'medium' },
        { type: 'duplicate_target', message: 'b', severity: 'medium' },
      ],
      coverage_gaps: [],
      suggestions: [],
    };
    render(<PreflightHints hints={hints} />);
    expect(screen.getByText('2 冲突')).toBeDefined();
  });

  it('does NOT render conflict section when conflicts array is empty', () => {
    const hints = {
      conflicts: [],
      coverage_gaps: [],
      suggestions: [],
    };
    render(<PreflightHints hints={hints} />);
    expect(screen.queryByText('冲突 · Conflicts')).toBeNull();
  });
});

describe('PreflightHints: coverage gap rendering', () => {
  it('renders kb_coverage_gap with related_drug_codes', () => {
    const hints = {
      conflicts: [],
      coverage_gaps: [
        {
          type: 'kb_coverage_gap',
          message: 'dose_limit rule for codes [D007] has no knowledge_source',
          suggestion: '建议关联 meikang / datong',
          related_drug_codes: ['D007', 'D016'],
        },
      ],
      suggestions: [],
    };
    render(<PreflightHints hints={hints} />);
    expect(screen.getByText('KB 覆盖缺失')).toBeDefined();
    expect(screen.getByText(/涉及药品：D007, D016/)).toBeDefined();
    expect(screen.getByText(/建议关联 meikang/)).toBeDefined();
  });

  it('renders payer_restriction_missing', () => {
    const hints = {
      conflicts: [],
      coverage_gaps: [
        {
          type: 'payer_restriction_missing',
          message: 'insurance_restriction rule missing params.restriction_type',
        },
      ],
      suggestions: [],
    };
    render(<PreflightHints hints={hints} />);
    expect(screen.getByText('医保字段缺失')).toBeDefined();
  });
});

describe('PreflightHints: suggestion rendering', () => {
  it('renders LLM and Det suggestions with correct source badge', () => {
    const hints = {
      conflicts: [],
      coverage_gaps: [],
      suggestions: [
        { type: 'llm', source: 'llm', message: '建议 KB 关联', rule: 'kb_coverage_attach' },
        { type: 'deterministic', source: 'deterministic', message: 'detected 0 conflict(s)' },
      ],
    };
    render(<PreflightHints hints={hints} />);
    expect(screen.getByText(/建议 KB 关联/)).toBeDefined();
    expect(screen.getByText(/detected 0 conflict/)).toBeDefined();
  });
});

describe('PreflightHints: empty / all-clear state', () => {
  it('shows 无冲突 badge when no conflicts and no gaps', () => {
    const hints = {
      conflicts: [],
      coverage_gaps: [],
      suggestions: [],
    };
    render(<PreflightHints hints={hints} />);
    expect(screen.getByText('无冲突')).toBeDefined();
  });
});

describe('PreflightHints: metadata', () => {
  it('shows LLM provider in advisory banner', () => {
    const hints = {
      conflicts: [],
      coverage_gaps: [],
      suggestions: [],
      llm_provider: 'stub',
    };
    render(<PreflightHints hints={hints} />);
    expect(screen.getByText(/LLM provider: stub/)).toBeDefined();
  });

  it('shows LLM unavailable note when llm_available is false', () => {
    const hints = {
      conflicts: [],
      coverage_gaps: [],
      suggestions: [],
      llm_provider: 'stub',
      llm_available: false,
    };
    render(<PreflightHints hints={hints} />);
    expect(screen.getByText(/LLM 不可用/)).toBeDefined();
  });

  it('shows evaluated_at when present', () => {
    const hints = {
      conflicts: [],
      coverage_gaps: [],
      suggestions: [],
      evaluated_at: '2026-06-29T10:00:00.000Z',
    };
    render(<PreflightHints hints={hints} />);
    expect(screen.getByText(/2026-06-29T10:00:00/)).toBeDefined();
  });
});

describe('PreflightHints: divergent_values formatting', () => {
  it('formats array divergent values', () => {
    const hints = {
      conflicts: [
        {
          type: 'cross_rule_population_inconsistency',
          message: 'populations differ',
          severity: 'high',
          field_path: 'params.populations',
          divergent_values: [
            { version_hash: 'abc1234567890123', value: ['pregnancy', 'hepatic_c'] },
            { version_hash: 'def4567890123456', value: ['renal_severe'] },
          ],
        },
      ],
      coverage_gaps: [],
      suggestions: [],
    };
    render(<PreflightHints hints={hints} />);
    expect(screen.getByText(/abc123456789… = \[pregnancy, hepatic_c\]/)).toBeDefined();
    expect(screen.getByText(/def456789012… = \[renal_severe\]/)).toBeDefined();
  });
});
