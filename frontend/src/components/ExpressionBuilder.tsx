import { CSSProperties, useCallback } from 'react';
import { Button } from './Button';
import {
  DSL_FUNCTIONS,
  DSL_OPERATORS,
  DSL_VARIABLES,
  ExprNode,
  isBranchable,
  isCall,
  isLiteral,
  isVar,
} from '../types/dsl';

/**
 * Structured expression builder for the rule DSL.
 *
 * Renders a recursive tree of operators / variables / function calls. Each
 * node is editable via three constrained dropdowns:
 *  - Operator dropdown (whitelist: DSL_OPERATORS + and/or/not)
 *  - Variable dropdown (whitelist: DSL_VARIABLES paths)
 *  - Function dropdown (whitelist: DSL_FUNCTIONS names)
 *
 * Dropdowns only show whitelisted options — there is no free-text escape
 * hatch, so a user cannot construct an out-of-whitelist expression through
 * the UI (only by hand-editing JSON, which is intentional and lintable).
 *
 * On read-only mode (`readOnly`), the builder renders the AST as an indented
 * outline for inspection.
 */

export interface ExpressionBuilderProps {
  value: ExprNode;
  onChange: (next: ExprNode) => void;
  readOnly?: boolean;
}

const wrapStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.5rem',
  fontSize: '0.8125rem',
};

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '0.5rem',
  flexWrap: 'wrap',
  padding: '0.5rem 0.625rem',
  background: '#f9fafb',
  border: '1px solid #e5e7eb',
  borderRadius: 6,
};

const childrenStyle: CSSProperties = {
  marginLeft: '1.25rem',
  paddingLeft: '0.75rem',
  borderLeft: '2px dashed #e5e7eb',
  display: 'flex',
  flexDirection: 'column',
  gap: '0.375rem',
};

const selectStyle: CSSProperties = {
  padding: '0.25rem 0.5rem',
  borderRadius: 4,
  border: '1px solid #d1d5db',
  background: '#ffffff',
  fontSize: '0.8125rem',
  minWidth: 120,
};

const labelStyle: CSSProperties = {
  fontSize: '0.75rem',
  color: '#6b7280',
  fontWeight: 600,
};

const readonlyStyle: CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: '0.8125rem',
  background: '#f9fafb',
  padding: '0.5rem 0.75rem',
  borderRadius: 4,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-all',
};

function newLiteral(_value: ExprNode): ExprNode {
  return { op: 'literal', value: '' };
}

/**
 * Returns the set of dropdown modes valid for the current node's op.
 *  - literal → no dropdown, free text
 *  - var → variable dropdown
 *  - call → function dropdown + args
 *  - and/or/not → operator dropdown
 *  - <other> → operator dropdown
 */
function modeOf(node: ExprNode): 'literal' | 'var' | 'call' | 'op' {
  if (node.op === 'literal') return 'literal';
  if (node.op === 'var') return 'var';
  if (node.op === 'call') return 'call';
  return 'op';
}

function renderNode(
  node: ExprNode,
  depth: number,
  readOnly: boolean,
  onChange: (next: ExprNode) => void,
): JSX.Element {
  const mode = modeOf(node);

  const setOp = (op: string) => {
    if (mode === 'var') {
      onChange({ op: 'var', path: op });
      return;
    }
    if (mode === 'call') {
      onChange({ op: 'call', name: op, args: isCall(node) ? node.args : [] });
      return;
    }
    if (mode === 'literal') {
      onChange({ op: 'literal', value: isLiteral(node) && typeof node.value === 'string' ? node.value : '' });
      return;
    }
    // 'op' mode — keep current args if same shape, else reset.
    const prevArgs = isBranchable(node) ? node.args : [];
    if (op === 'and' || op === 'or') {
      onChange({ op, args: prevArgs.length >= 2 ? prevArgs : [{ op: 'literal', value: true }, { op: 'literal', value: true }] });
      return;
    }
    if (op === 'not') {
      onChange({ op: 'not', args: prevArgs.length >= 1 ? [prevArgs[0]] : [{ op: 'literal', value: true }] });
      return;
    }
    // comparison/arithmetic — assume 2 args
    onChange({ op, args: prevArgs.length >= 2 ? prevArgs : [{ op: 'literal', value: 0 }, { op: 'literal', value: 0 }] });
  };

  const setLiteralValue = (v: string) => {
    if (!isLiteral(node)) return;
    onChange({ op: 'literal', value: v });
  };

  const literalValue: string = isLiteral(node) && typeof node.value === 'string'
    ? node.value
    : isLiteral(node)
      ? JSON.stringify(node.value)
      : '';

  const setVarPath = (p: string) => {
    onChange({ op: 'var', path: p });
  };

  const setCallName = (name: string) => {
    if (!isCall(node)) return;
    onChange({ op: 'call', name, args: node.args });
  };

  const addArg = () => {
    if (!isBranchable(node)) return;
    onChange({ op: node.op, args: [...node.args, { op: 'literal', value: '' }] });
  };

  const removeArg = (idx: number) => {
    if (!isBranchable(node)) return;
    const next = node.args.filter((_, i) => i !== idx);
    onChange({ op: node.op, args: next });
  };

  const setArg = (idx: number, next: ExprNode) => {
    if (!isBranchable(node)) return;
    const args = [...node.args];
    args[idx] = next;
    onChange({ op: node.op, args });
  };

  if (readOnly) {
    let text = '';
    if (mode === 'literal') {
      text = JSON.stringify((node as { value: unknown }).value);
    } else if (mode === 'var') {
      text = `var ${(node as { path: string }).path}`;
    } else if (mode === 'call') {
      const n = node as { name: string; args: ExprNode[] };
      text = `${n.name}(…)`;
    } else {
      text = `${node.op}(…)`;
    }
    return (
      <div style={{ ...readonlyStyle, marginLeft: depth * 12 }}>
        {text}
        {isBranchable(node) &&
          node.args.map((child, i) => (
            <div key={i} style={{ marginLeft: 12 }}>
              {renderNode(child, depth + 1, readOnly, () => undefined)}
            </div>
          ))}
      </div>
    );
  }

  return (
    <div style={{ ...rowStyle, marginLeft: depth * 12 }}>
      {mode === 'literal' ? (
        <>
          <span style={labelStyle}>常量</span>
          <input
            type="text"
            value={literalValue}
            onChange={(e) => {
              const v = e.target.value;
              // Try to coerce to number/bool if the value parses cleanly.
              if (v === 'true') return setLiteralValue('true');
              if (v === 'false') return setLiteralValue('false');
              if (v === 'null') return setLiteralValue('null');
              const n = Number(v);
              if (v !== '' && !Number.isNaN(n) && /^-?\d+(\.\d+)?$/.test(v)) {
                onChange({ op: 'literal', value: n });
                return;
              }
              setLiteralValue(v);
            }}
            style={{ ...selectStyle, minWidth: 180 }}
            placeholder="字面值"
            aria-label="字面值"
            data-testid={`expr-literal-${depth}`}
          />
        </>
      ) : null}

      {mode === 'var' && isVar(node) ? (
        <>
          <span style={labelStyle}>变量</span>
          <select
            value={node.path}
            onChange={(e) => setVarPath(e.target.value)}
            style={selectStyle}
            aria-label="变量路径"
            data-testid={`expr-var-select-${depth}`}
          >
            {DSL_VARIABLES.map((v) => (
              <option key={v.path} value={v.path}>
                {v.label}
              </option>
            ))}
          </select>
        </>
      ) : null}

      {mode === 'call' && isCall(node) ? (
        <>
          <span style={labelStyle}>函数</span>
          <select
            value={node.name}
            onChange={(e) => setCallName(e.target.value)}
            style={selectStyle}
            aria-label="白名单函数"
            data-testid={`expr-call-select-${depth}`}
          >
            {DSL_FUNCTIONS.map((fn) => (
              <option key={fn} value={fn}>
                {fn}
              </option>
            ))}
          </select>
        </>
      ) : null}

      {mode === 'op' ? (
        <>
          <span style={labelStyle}>操作符</span>
          <select
            value={node.op}
            onChange={(e) => setOp(e.target.value)}
            style={selectStyle}
            aria-label="白名单操作符"
            data-testid={`expr-op-select-${depth}`}
          >
            {DSL_OPERATORS.map((op) => (
              <option key={op} value={op}>
                {op}
              </option>
            ))}
          </select>
        </>
      ) : null}

      <Button
        size="small"
        variant="ghost"
        onClick={() => onChange(newLiteral(node))}
        title="重置为常量"
      >
        重置
      </Button>

      {isBranchable(node) && (
        <Button
          size="small"
          variant="secondary"
          onClick={addArg}
          title="新增参数"
          data-testid={`expr-add-arg-${depth}`}
        >
          + 参数
        </Button>
      )}

      {isBranchable(node) && node.args.length > 0 && (
        <div style={childrenStyle} data-testid={`expr-args-${depth}`}>
          {node.args.map((child: ExprNode, idx: number) => (
            <div key={idx} style={{ display: 'flex', alignItems: 'flex-start', gap: 4 }}>
              <span
                style={{
                  fontSize: '0.6875rem',
                  color: '#9ca3af',
                  fontWeight: 600,
                  marginTop: 8,
                  minWidth: 24,
                }}
              >
                #{idx + 1}
              </span>
              <div style={{ flex: 1 }}>
                {renderNode(child, depth + 1, false, (next) => setArg(idx, next))}
              </div>
              <Button
                size="small"
                variant="ghost"
                onClick={() => removeArg(idx)}
                title="移除该参数"
                aria-label={`移除参数 ${idx + 1}`}
              >
                ×
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ExpressionBuilder({
  value,
  onChange,
  readOnly = false,
}: ExpressionBuilderProps) {
  const handleChange = useCallback(
    (next: ExprNode) => onChange(next),
    [onChange],
  );
  return (
    <div style={wrapStyle} data-testid="expression-builder">
      {renderNode(value, 0, readOnly, handleChange)}
    </div>
  );
}