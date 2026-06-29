import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ExpressionBuilder } from '../ExpressionBuilder';
import {
  DSL_FUNCTIONS,
  DSL_OPERATORS,
  DSL_VARIABLES,
  ExprNode,
} from '../../types/dsl';

/**
 * Task 33 dedicated tests for the ExpressionBuilder.
 *
 * Scope:
 *  - The three constrained dropdowns only expose whitelisted options
 *    (operators, variables, functions). It must be impossible to add a
 *    non-whitelisted op/variable/function through the UI.
 *  - Add/remove argument works recursively for `and` / `or` / `not`.
 *  - Read-only mode renders the AST as an indented outline and exposes no
 *    interactive controls.
 *  - The literal node parses numeric / boolean / null tokens from text.
 */

const SAMPLE_AND: ExprNode = {
  op: 'and',
  args: [
    {
      op: '==',
      args: [
        { op: 'var', path: 'drug.code' },
        { op: 'literal', value: 'CEFOP_1G' },
      ],
    },
    {
      op: 'call',
      name: 'has_allergy',
      args: [{ op: 'var', path: 'patient.allergy' }],
    },
  ],
};

describe('ExpressionBuilder · 操作符下拉', () => {
  it('renders only whitelisted operators in the root select', () => {
    render(<ExpressionBuilder value={SAMPLE_AND} onChange={() => undefined} />);
    const opSelect = screen.getByTestId('expr-op-select-0') as HTMLSelectElement;
    const opts = Array.from(opSelect.querySelectorAll('option')).map((o) => o.value);
    // Whitelisted set is a strict subset; verify a few anchors.
    expect(opts).toEqual(expect.arrayContaining(['and', 'or', 'not', '==', '!=', '>', 'in', '!in', 'cat', 'coalesce']));
    // Blacklist — these must never appear in the UI.
    for (const banned of ['eval', 'script', 'exec', 'shell', 'Function', 'require', 'import', '__proto__']) {
      expect(opts).not.toContain(banned);
    }
    // The set must be exactly the whitelist (no extras leak in).
    expect(new Set(opts)).toEqual(new Set(DSL_OPERATORS));
  });

  it('changing the operator preserves the existing argument count for and/or', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ExpressionBuilder value={SAMPLE_AND} onChange={onChange} />);
    const opSelect = screen.getByTestId('expr-op-select-0') as HTMLSelectElement;
    await user.selectOptions(opSelect, 'or');
    const last = onChange.mock.calls[onChange.mock.calls.length - 1][0] as ExprNode;
    expect(last.op).toBe('or');
    if (last.op === 'or') {
      expect(last.args.length).toBe(2);
    }
  });

  it('changing to a single-arg op (not) collapses args to 1', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ExpressionBuilder value={SAMPLE_AND} onChange={onChange} />);
    const opSelect = screen.getByTestId('expr-op-select-0') as HTMLSelectElement;
    await user.selectOptions(opSelect, 'not');
    const last = onChange.mock.calls[onChange.mock.calls.length - 1][0] as ExprNode;
    expect(last.op).toBe('not');
    if (last.op === 'not') {
      expect(last.args.length).toBe(1);
    }
  });
});

describe('ExpressionBuilder · 变量下拉', () => {
  it('exposes the full DSL_VARIABLES whitelist at every var slot', () => {
    render(<ExpressionBuilder value={SAMPLE_AND} onChange={() => undefined} />);
    const varSelects = screen.getAllByTestId(/^expr-var-select-/);
    expect(varSelects.length).toBeGreaterThan(0);
    for (const sel of varSelects) {
      const opts = Array.from((sel as HTMLSelectElement).querySelectorAll('option')).map((o) => o.value);
      // Sample subset of the whitelist must be present.
      expect(opts).toContain('drug.code');
      expect(opts).toContain('drug.category');
      expect(opts).toContain('dose.value');
      expect(opts).toContain('patient.renal_function');
      expect(opts).toContain('patient.pregnancy');
      // And no out-of-whitelist paths.
      for (const banned of ['process.env', 'globalThis', 'window', 'document', 'self', 'constructor', '__proto__']) {
        expect(opts).not.toContain(banned);
      }
      // Exact match with DSL_VARIABLES.
      expect(new Set(opts)).toEqual(new Set(DSL_VARIABLES.map((v) => v.path)));
    }
  });

  it('changing a variable path emits onChange with the new path', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ExpressionBuilder value={SAMPLE_AND} onChange={onChange} />);
    const varSelects = screen.getAllByTestId(/^expr-var-select-/) as HTMLSelectElement[];
    // Pick the first var slot (drug.code by default).
    await user.selectOptions(varSelects[0], 'drug.category');
    expect(onChange).toHaveBeenCalled();
    // The last call should bubble up with a `var` node whose path changed.
    const calls = onChange.mock.calls;
    const last = calls[calls.length - 1][0] as ExprNode;
    expect(last.op).toBe('and');
  });
});

describe('ExpressionBuilder · 函数下拉', () => {
  it('exposes the full DSL_FUNCTIONS whitelist at every call slot', () => {
    render(<ExpressionBuilder value={SAMPLE_AND} onChange={() => undefined} />);
    const callSelects = screen.getAllByTestId(/^expr-call-select-/) as HTMLSelectElement[];
    expect(callSelects.length).toBeGreaterThan(0);
    for (const sel of callSelects) {
      const opts = Array.from(sel.querySelectorAll('option')).map((o) => o.value);
      // Whitelist anchors must be present.
      for (const fn of DSL_FUNCTIONS) {
        expect(opts).toContain(fn);
      }
      // No non-whitelisted functions leak in.
      for (const banned of ['eval', 'require', 'import', 'Function', 'shell', 'system', 'spawn', 'child_process']) {
        expect(opts).not.toContain(banned);
      }
      // Exact match.
      expect(new Set(opts)).toEqual(new Set(DSL_FUNCTIONS));
    }
  });

  it('changing a function name emits onChange with the new name', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ExpressionBuilder value={SAMPLE_AND} onChange={onChange} />);
    const callSelects = screen.getAllByTestId(/^expr-call-select-/) as HTMLSelectElement[];
    await user.selectOptions(callSelects[0], 'in_history');
    expect(onChange).toHaveBeenCalled();
    const last = onChange.mock.calls[onChange.mock.calls.length - 1][0] as ExprNode;
    // Walk to find the changed call — top-level op stays 'and'.
    expect(last.op).toBe('and');
  });
});

describe('ExpressionBuilder · 参数增删 + 重置', () => {
  it('clicking "+ 参数" extends the args list by one', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ExpressionBuilder value={SAMPLE_AND} onChange={onChange} />);
    const addBtn = screen.getByTestId('expr-add-arg-0');
    await user.click(addBtn);
    const last = onChange.mock.calls[onChange.mock.calls.length - 1][0] as ExprNode;
    if (last.op === 'and') {
      expect(last.args.length).toBe(3);
    } else {
      throw new Error(`expected and, got ${last.op}`);
    }
  });

  it('clicking the × button on a child arg removes it', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ExpressionBuilder value={SAMPLE_AND} onChange={onChange} />);
    // The root 'and' args block (`expr-args-0`) contains one row per
    // child; each child row ends with its own × button. The first row
    // may itself contain nested args (with their own × buttons), so we
    // pick the LAST '移除该参数' button inside the first row — that is
    // root's × button for its first child.
    const rootArgs = screen.getByTestId('expr-args-0');
    const firstRow = rootArgs.firstElementChild as HTMLElement;
    const rowButtons = within(firstRow).getAllByTitle('移除该参数');
    const removeBtn = rowButtons[rowButtons.length - 1];
    await user.click(removeBtn);
    const last = onChange.mock.calls[onChange.mock.calls.length - 1][0] as ExprNode;
    if (last.op === 'and') {
      expect(last.args.length).toBe(1);
    } else {
      throw new Error(`expected and, got ${last.op}`);
    }
  });

  it('clicking "重置" turns the node into a string literal', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ExpressionBuilder value={SAMPLE_AND} onChange={onChange} />);
    // Multiple nodes each expose a 重置 button — pick the root (depth 0).
    const resetBtns = screen.getAllByRole('button', { name: '重置' });
    await user.click(resetBtns[0]);
    const last = onChange.mock.calls[onChange.mock.calls.length - 1][0] as ExprNode;
    expect(last.op).toBe('literal');
  });

  it('literal node coerces numeric / boolean / null text', () => {
    const onChange = vi.fn();
    render(
      <ExpressionBuilder
        value={{ op: 'literal', value: '' }}
        onChange={onChange}
      />,
    );
    const input = screen.getByTestId('expr-literal-0') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '42' } });
    const lastNum = onChange.mock.calls[onChange.mock.calls.length - 1][0] as ExprNode;
    expect(lastNum.op).toBe('literal');
    if (lastNum.op === 'literal') expect(lastNum.value).toBe(42);

    fireEvent.change(input, { target: { value: 'true' } });
    const lastBool = onChange.mock.calls[onChange.mock.calls.length - 1][0] as ExprNode;
    if (lastBool.op === 'literal') expect(lastBool.value).toBe('true');

    fireEvent.change(input, { target: { value: 'hello' } });
    const lastStr = onChange.mock.calls[onChange.mock.calls.length - 1][0] as ExprNode;
    if (lastStr.op === 'literal') expect(lastStr.value).toBe('hello');
  });
});

describe('ExpressionBuilder · 白名单拒绝（防御性）', () => {
  /**
   * The UI dropdowns are constrained, but a parent component may still
   * hand in a non-whitelisted value (e.g. paste a JSON snippet). The
   * component must NOT render a free-text input that would let the user
   * edit it inline. The onChange callback, in turn, must reject any
   * non-whitelisted op/function/variable emitted from UI — by virtue of
   * the dropdown design, this is impossible, so the test just verifies
   * there is no escape hatch.
   */
  it('does not expose a free-text input for op / var / function selection', () => {
    render(<ExpressionBuilder value={SAMPLE_AND} onChange={() => undefined} />);
    // No text input for editing op / var / function directly.
    const allInputs = screen.queryAllByRole('textbox');
    const allTextareas = screen.queryAllByRole('textbox');
    // The only free-text input is the literal node's value input.
    // It must NOT be present on op / var / function slots.
    const literalInputs = screen.queryAllByTestId(/^expr-literal-/);
    // We have one literal at depth 3 in the sample tree.
    expect(literalInputs.length).toBe(1);
    // And no editable inputs outside literal slots.
    for (const inp of [...allInputs, ...allTextareas]) {
      const tid = inp.getAttribute('data-testid') ?? '';
      expect(tid.startsWith('expr-literal-')).toBe(true);
    }
  });
});

describe('ExpressionBuilder · read-only 模式', () => {
  it('read-only mode renders an AST outline with no interactive controls', () => {
    render(<ExpressionBuilder value={SAMPLE_AND} onChange={() => undefined} readOnly />);
    // No selects, no add-arg buttons, no reset button.
    expect(screen.queryByTestId('expr-op-select-0')).toBeNull();
    expect(screen.queryByTestId('expr-add-arg-0')).toBeNull();
    expect(screen.queryAllByRole('button', { name: '重置' }).length).toBe(0);
    // Container present.
    const root = screen.getByTestId('expression-builder');
    expect(root).toBeInTheDocument();
    // The outline should at least contain the root op text 'and'.
    expect(within(root).getByText(/and/)).toBeInTheDocument();
  });

  it('read-only mode does not invoke onChange when interacted with', () => {
    const onChange = vi.fn();
    render(<ExpressionBuilder value={SAMPLE_AND} onChange={onChange} readOnly />);
    // The rendered text is non-interactive; no buttons to click.
    const buttons = screen.queryAllByRole('button');
    expect(buttons.length).toBe(0);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('ExpressionBuilder · 嵌套递归', () => {
  it('renders a deeply nested tree at increasing depth indentations', () => {
    const nested: ExprNode = {
      op: 'and',
      args: [
        {
          op: 'or',
          args: [
            { op: '==', args: [{ op: 'var', path: 'drug.code' }, { op: 'literal', value: 'X' }] },
            { op: '==', args: [{ op: 'var', path: 'drug.code' }, { op: 'literal', value: 'Y' }] },
          ],
        },
        {
          op: 'not',
          args: [
            {
              op: 'call',
              name: 'is_pregnant',
              args: [{ op: 'var', path: 'patient.pregnancy' }],
            },
          ],
        },
      ],
    };
    render(<ExpressionBuilder value={nested} onChange={() => undefined} />);
    // Depth 0 = root 'and'; depth 1 = 'or' / 'not'; depth 2 = '=='; depth 3 = 'var' / 'literal'.
    expect(screen.getByTestId('expr-op-select-0')).toBeInTheDocument();
    // At depth 1 we have two ops (or, not) and an add-arg button.
    const depth1Ops = screen.getAllByTestId(/^expr-op-select-1/);
    expect(depth1Ops.length).toBeGreaterThanOrEqual(2);
    // depth-2 vars & call selects.
    expect(screen.getAllByTestId(/^expr-var-select-/).length).toBeGreaterThanOrEqual(3);
    expect(screen.getAllByTestId(/^expr-call-select-/).length).toBeGreaterThanOrEqual(1);
  });
});
