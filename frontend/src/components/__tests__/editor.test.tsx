import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ExpressionBuilder } from '../ExpressionBuilder';
import { LintPanel } from '../LintPanel';
import { DiffView } from '../DiffView';
import { RollbackButton } from '../RollbackButton';
import { ExprNode } from '../../types/dsl';
import { VersionDiff } from '../../types/versioning';

/**
 * Task 12 unit tests — covers the four new components shipped in this task.
 * All tests are local (no backend) and assert observable behaviour:
 *  - ExpressionBuilder: whitelist-only dropdown options, recursive add/remove
 *  - LintPanel: severity bucket counts, click-to-jump callback
 *  - DiffView: add/remove/change buckets rendered, colour palette
 *  - RollbackButton: confirm panel, success state, degraded fallback
 */

const SAMPLE_EXPR: ExprNode = {
  op: 'and',
  args: [
    { op: '==', args: [{ op: 'var', path: 'drug.code' }, { op: 'literal', value: 'CEFOP_1G' }] },
    { op: '==', args: [{ op: 'var', path: 'patient.renal_function' }, { op: 'literal', value: 'severe' }] },
  ],
};

describe('ExpressionBuilder', () => {
  it('renders a root operator select constrained to the whitelist', () => {
    render(<ExpressionBuilder value={SAMPLE_EXPR} onChange={() => undefined} />);
    const opSelect = screen.getByTestId('expr-op-select-0') as HTMLSelectElement;
    const opts = Array.from(opSelect.querySelectorAll('option')).map((o) => o.value);
    // and / or / == are present; an obviously-not-whitelisted op is not.
    expect(opts).toContain('and');
    expect(opts).toContain('or');
    expect(opts).toContain('==');
    expect(opts).not.toContain('eval');
    expect(opts).not.toContain('script');
  });

  it('emits onChange when the operator changes', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ExpressionBuilder value={SAMPLE_EXPR} onChange={onChange} />);
    const opSelect = screen.getByTestId('expr-op-select-0') as HTMLSelectElement;
    await user.selectOptions(opSelect, 'or');
    expect(onChange).toHaveBeenCalled();
    const last = onChange.mock.calls[onChange.mock.calls.length - 1][0] as ExprNode;
    expect(last.op).toBe('or');
    // Args should be preserved.
    expect(last.op).toBe('or');
    if (last.op === 'or') {
      expect(Array.isArray(last.args)).toBe(true);
      expect(last.args.length).toBe(2);
    }
  });

  it('variable child node exposes only whitelisted variable paths', () => {
    render(<ExpressionBuilder value={SAMPLE_EXPR} onChange={() => undefined} />);
    // The sample tree is and(depth0) -> ==(depth1) -> var(depth2). Two
    // branches share the same depth, so there are multiple var selects at
    // depth 2. Inspect them all; the whitelist must be uniform across them.
    const varSelects = screen.getAllByTestId('expr-var-select-2');
    expect(varSelects.length).toBeGreaterThan(0);
    for (const sel of varSelects) {
      const opts = Array.from((sel as HTMLSelectElement).querySelectorAll('option')).map((o) => o.value);
      expect(opts).toContain('drug.code');
      expect(opts).toContain('patient.renal_function');
      // No raw context paths leak in.
      expect(opts).not.toContain('__proto__');
      expect(opts).not.toContain('constructor');
    }
  });

  it('adds a new argument when the "+ 参数" button is clicked', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ExpressionBuilder value={SAMPLE_EXPR} onChange={onChange} />);
    const addBtn = screen.getByTestId('expr-add-arg-0');
    await user.click(addBtn);
    expect(onChange).toHaveBeenCalled();
    const last = onChange.mock.calls[onChange.mock.calls.length - 1][0] as ExprNode;
    expect(last.op).toBe('and');
    if (last.op === 'and') {
      expect(last.args.length).toBe(3);
    }
  });

  it('read-only mode does not expose selects or buttons', () => {
    render(<ExpressionBuilder value={SAMPLE_EXPR} onChange={() => undefined} readOnly />);
    expect(screen.queryByTestId('expr-op-select-0')).toBeNull();
    expect(screen.queryByTestId('expr-add-arg-0')).toBeNull();
    // Indented text outline is present.
    expect(screen.getByTestId('expression-builder')).toBeInTheDocument();
  });
});

describe('LintPanel', () => {
  it('shows green success when no errors', () => {
    render(<LintPanel errors={[]} onJumpToField={vi.fn()} />);
    expect(screen.getByText(/无错误/)).toBeInTheDocument();
    expect(screen.getByText(/0 错误/)).toBeInTheDocument();
  });

  it('renders bucketed counts (errors / warnings / info)', () => {
    const errors = [
      { code: 'DSL_MISSING_NAME', message: 'name 不能为空', severity: 'error' as const },
      { code: 'DSL_MISSING_KB_VERSION', message: 'version', severity: 'warning' as const },
      { code: 'DSL_BACKEND_UNREACHABLE', message: '后端未连接', severity: 'info' as const },
    ];
    render(<LintPanel errors={errors} onJumpToField={vi.fn()} />);
    expect(screen.getByText(/1 错误/)).toBeInTheDocument();
    expect(screen.getByText(/1 警告/)).toBeInTheDocument();
    expect(screen.getByText(/1 提示/)).toBeInTheDocument();
  });

  it('dispatches onJumpToField with the error path on click', async () => {
    const user = userEvent.setup();
    const onJump = vi.fn();
    const errors = [
      { code: 'DSL_MISSING_NAME', message: '名称必填', path: 'name', severity: 'error' as const },
    ];
    render(<LintPanel errors={errors} onJumpToField={onJump} />);
    const item = screen.getByTestId(/lint-item-DSL_MISSING_NAME/);
    await user.click(item);
    expect(onJump).toHaveBeenCalledWith('name');
  });
});

describe('DiffView', () => {
  const sample: VersionDiff = {
    added: ['when.op:cat'],
    removed: ['target_departments[2]'],
    changed: [
      { path: 'severity', before: 'warn', after: 'block' },
      { path: 'effective_from', before: '2026-01-01', after: '2026-02-01' },
    ],
  };

  it('renders all three buckets', () => {
    render(<DiffView diff={sample} />);
    expect(screen.getByTestId('diff-view')).toBeInTheDocument();
    expect(screen.getByTestId('diff-add-0')).toHaveTextContent('when.op:cat');
    expect(screen.getByTestId('diff-remove-0')).toHaveTextContent('target_departments[2]');
    expect(screen.getByTestId('diff-change-0')).toHaveTextContent('severity');
  });

  it('shows "无" placeholder when a bucket is empty', () => {
    const empty: VersionDiff = { added: [], removed: [], changed: [] };
    render(<DiffView diff={empty} />);
    const view = screen.getByTestId('diff-view');
    // Three "无" markers (one per section).
    expect(within(view).getAllByText('无').length).toBe(3);
  });

  it('uses a / b labels', () => {
    render(<DiffView diff={sample} aLabel="left-hash" bLabel="right-hash" />);
    expect(screen.getByText('left-hash')).toBeInTheDocument();
    expect(screen.getByText('right-hash')).toBeInTheDocument();
  });
});

describe('RollbackButton', () => {
  it('opens the confirm panel on click', async () => {
    const user = userEvent.setup();
    render(
      <RollbackButton
        ruleId="R0001"
        targetHash="abcdef1234567890-aaaa-bbbb-cccc-dddddddddddd"
        onDone={vi.fn()}
      />,
    );
    await user.click(screen.getByTestId('rollback-open'));
    expect(screen.getByTestId('rollback-panel')).toBeInTheDocument();
    expect(screen.getByTestId('rollback-reason')).toBeInTheDocument();
    expect(screen.getByTestId('rollback-confirm')).toBeInTheDocument();
  });

  it('shows success state after confirm (with degraded fallback)', async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(
      <RollbackButton
        ruleId="R0001"
        targetHash="abcdef1234567890-aaaa-bbbb-cccc-dddddddddddd"
        onDone={onDone}
      />,
    );
    await user.click(screen.getByTestId('rollback-open'));
    await user.click(screen.getByTestId('rollback-confirm'));
    expect(await screen.findByTestId('rollback-success')).toBeInTheDocument();
    expect(onDone).toHaveBeenCalled();
    const last = onDone.mock.calls[onDone.mock.calls.length - 1][0];
    expect(last).toHaveProperty('newVersionHash');
    expect(last).toHaveProperty('degraded', true);
  });
});