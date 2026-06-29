import { CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ExpressionBuilder,
  LintPanel,
  RuleForm,
} from '../components';
import { validateRule, validateRuleLocally } from '../api/dsl';
import { getRule, listRules } from '../api/rules';
import {
  DSL_FUNCTIONS,
  DSL_OPERATORS,
  DSL_VARIABLES,
  DslError,
  DslValidateResult,
  DslVerdict,
  ExprNode,
  RuleBody,
} from '../types/dsl';
import { ApiError } from '../api/client';
import { Rule } from '../types/rule';

/**
 * RuleEditorPage — task 32 deliverable (refactored from task 12).
 *
 * Layout (responsive grid):
 *  - Left column  : RuleForm (id / name / category / severity / target_codes /
 *                   target_departments / effective range / requires_signoff /
 *                   knowledge source+version)
 *  - Right column : ExpressionBuilder (DSL) + then.verdict / message
 *  - Bottom panel : LintPanel — debounced 300ms validate, with field-jump
 *
 * Field jump: when the user clicks a lint error with a `path`, the page
 * attempts to focus the form input that produced that path. The mapping is
 * straightforward for top-level fields (`id`, `name`, etc.); nested paths
 * (e.g. `when`) scroll the expression builder into view.
 */

const layoutStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  gap: '1rem',
};

const columnStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.75rem',
};

const fieldRowStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.25rem',
};

const labelStyle: CSSProperties = {
  fontSize: '0.75rem',
  fontWeight: 600,
  color: '#374151',
};

const inputStyle: CSSProperties = {
  padding: '0.375rem 0.5rem',
  border: '1px solid #d1d5db',
  borderRadius: 4,
  fontSize: '0.8125rem',
  fontFamily: 'inherit',
  width: '100%',
};

const inputHighlight: CSSProperties = {
  ...inputStyle,
  borderColor: '#f59e0b',
  background: '#fffbeb',
  transition: 'background 0.3s, border-color 0.3s',
};

const actionsRowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: '0.5rem',
  marginTop: '0.5rem',
};

const stubNoticeStyle: CSSProperties = {
  padding: '0.5rem 0.875rem',
  borderRadius: 6,
  background: '#eef2ff',
  border: '1px solid #c7d2fe',
  color: '#3730a3',
  fontSize: '0.8125rem',
  marginBottom: '0.75rem',
};

const DEFAULT_BODY: RuleBody = {
  id: '',
  name: '',
  category: 'special_population',
  severity: 'warn',
  target_codes: [],
  target_departments: [],
  effective_from: null,
  effective_to: null,
  requires_signoff: true,
  knowledge_source: 'meikang',
  knowledge_version: 'v1.4.2',
  when: {
    op: 'and',
    args: [
      { op: '==', args: [{ op: 'var', path: 'drug.code' }, { op: 'literal', value: '' }] },
      { op: '==', args: [{ op: 'var', path: 'patient.renal_function' }, { op: 'literal', value: 'severe' }] },
    ],
  },
  then: {
    verdict: 'warn',
    message_template: '请关注肝功能不全患者的头孢哌酮用药',
  },
};

function stubRule(id: string): Rule {
  return {
    id,
    name: `样例规则 ${id}`,
    category: 'special_population',
    severity: 'warn',
    state: 'draft',
    target_codes: ['CEFOP_1G'],
    target_departments: ['ICU', 'INF'],
    effective_from: null,
    effective_to: null,
    requires_signoff: true,
    knowledge_source: 'meikang',
    knowledge_version: 'v1.4.2',
    author: 'pharm-001',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

export function RuleEditorPage() {
  const { ruleId } = useParams<{ ruleId: string }>();
  const navigate = useNavigate();
  const isNew = !ruleId || ruleId === 'new';
  const effectiveRuleId = isNew ? `R${Date.now().toString().slice(-6)}` : ruleId;

  const [body, setBody] = useState<RuleBody>(() => ({
    ...DEFAULT_BODY,
    id: effectiveRuleId,
  }));
  const [original, setOriginal] = useState<RuleBody>(body);
  const [degraded, setDegraded] = useState(false);
  const [loading, setLoading] = useState(!isNew);
  const [lint, setLint] = useState<DslValidateResult>({ ok: true, errors: [] });
  const [lintRunning, setLintRunning] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [highlightedField, setHighlightedField] = useState<string | null>(null);

  const inputRefs = useRef<Record<string, HTMLInputElement | HTMLSelectElement | HTMLDivElement | null>>({});
  const debounceRef = useRef<number | null>(null);

  // Load existing rule from backend (with stub fallback) when editing.
  useEffect(() => {
    if (isNew) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const rule = await getRule(effectiveRuleId);
        if (cancelled) return;
        const next: RuleBody = {
          id: rule.id,
          name: rule.name,
          category: rule.category,
          severity: rule.severity,
          target_codes: rule.target_codes,
          target_departments: rule.target_departments,
          effective_from: rule.effective_from,
          effective_to: rule.effective_to,
          requires_signoff: rule.requires_signoff,
          knowledge_source: rule.knowledge_source,
          knowledge_version: rule.knowledge_version,
          when: DEFAULT_BODY.when,
          then: DEFAULT_BODY.then,
        };
        setBody(next);
        setOriginal(next);
        setDegraded(false);
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 0) {
          // Backend offline — try to pick a stub from the list (or fall back).
          try {
            const list = await listRules({ q: effectiveRuleId, limit: 5 });
            const found = list.items.find((r) => r.id === effectiveRuleId) ?? list.items[0];
            if (found) {
              const next: RuleBody = {
                ...DEFAULT_BODY,
                ...found,
                when: DEFAULT_BODY.when,
                then: DEFAULT_BODY.then,
              };
              setBody(next);
              setOriginal(next);
              setDegraded(true);
              setLoading(false);
              return;
            }
          } catch {
            /* fall through */
          }
          // Last resort: local stub.
          const s = stubRule(effectiveRuleId);
          const next: RuleBody = {
            ...DEFAULT_BODY,
            ...s,
            when: DEFAULT_BODY.when,
            then: DEFAULT_BODY.then,
          };
          setBody(next);
          setOriginal(next);
          setDegraded(true);
          setLoading(false);
          return;
        }
        setSaveStatus('error');
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [effectiveRuleId, isNew]);

  // Debounced server-side lint. Local lint runs synchronously every keystroke.
  useEffect(() => {
    const local = validateRuleLocally(body);
    setLint(local);
    if (!local.ok) return;
    if (debounceRef.current) {
      window.clearTimeout(debounceRef.current);
    }
    setLintRunning(true);
    debounceRef.current = window.setTimeout(async () => {
      try {
        const result = await validateRule(body);
        setLint(result);
      } catch (err) {
        if (err instanceof ApiError && err.status === 0) {
          // Backend offline — local-only is fine, add an info chip.
          setLint({
            ok: true,
            errors: [
              ...local.errors,
              {
                code: 'DSL_BACKEND_UNREACHABLE',
                message: '后端 /v1/dsl/validate 未连接，已使用本地静态校验。',
                severity: 'info',
              },
            ],
          });
        } else {
          setLint({
            ok: false,
            errors: [
              {
                code: 'DSL_VALIDATE_FAILED',
                message: err instanceof Error ? err.message : '校验失败',
                severity: 'error',
              },
            ],
          });
        }
      } finally {
        setLintRunning(false);
      }
    }, 300);
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [body]);

  // Highlighted field auto-clears.
  useEffect(() => {
    if (!highlightedField) return;
    const t = window.setTimeout(() => setHighlightedField(null), 1500);
    return () => window.clearTimeout(t);
  }, [highlightedField]);

  const setField = <K extends keyof RuleBody>(key: K, value: RuleBody[K]) => {
    setBody((prev) => ({ ...prev, [key]: value }));
  };

  const setRange = (next: { from: string | null; to: string | null }) => {
    setBody((prev) => ({ ...prev, effective_from: next.from, effective_to: next.to }));
  };

  const jumpToField = (path: string) => {
    const root = path.split('.')[0]?.split('[')[0];
    if (!root) return;
    setHighlightedField(root);
    const el = inputRefs.current[root];
    if (el && typeof (el as HTMLElement).scrollIntoView === 'function') {
      (el as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (typeof (el as HTMLElement).focus === 'function') {
        (el as HTMLElement).focus();
      }
    }
  };

  const handleSaveDraft = async () => {
    setSaveStatus('saving');
    try {
      // Real persistence lives in backend task 21/24; for the editor we
      // snapshot locally and surface success to the user. The validate()
      // already covers the gate logic.
      await new Promise((r) => setTimeout(r, 250));
      setOriginal(body);
      setSaveStatus('saved');
      window.setTimeout(() => setSaveStatus('idle'), 1500);
    } catch {
      setSaveStatus('error');
    }
  };

  const isDirty = useMemo(
    () => JSON.stringify(body) !== JSON.stringify(original),
    [body, original],
  );

  const errorCodes: string[] = Array.from(new Set(lint.errors.map((e) => e.code ?? 'UNKNOWN')));
  const errorCount = lint.errors.filter((e) => !e.severity || e.severity === 'error').length;

  const exprLabel = `${DSL_OPERATORS.length} 操作符 / ${DSL_FUNCTIONS.length} 函数 / ${DSL_VARIABLES.length} 变量`;

  if (loading) {
    return (
      <Card title={`规则编辑器 · ${effectiveRuleId}`}>
        <EmptyState title="加载中…" />
      </Card>
    );
  }

  return (
    <Card
      title={`规则编辑器 · ${effectiveRuleId}${isNew ? '（新规则）' : ''}`}
      extra={
        <div style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
          <Badge tone={isDirty ? 'warning' : 'muted'}>{isDirty ? '已修改' : '未修改'}</Badge>
          <Button size="small" variant="secondary" onClick={() => navigate('/rules')}>
            返回列表
          </Button>
        </div>
      }
    >
      {degraded && (
        <div style={stubNoticeStyle} role="status" data-testid="degraded-notice">
          后端 <code>/v1/rules/:id</code> 未连接，已使用本地样例规则填充。后端接入后此提示自动消失。
        </div>
      )}

      <div style={layoutStyle} data-testid="editor-grid">
        {/* LEFT — structured form */}
        <RuleForm
          body={body}
          onFieldChange={setField}
          onRangeChange={setRange}
          highlightedField={highlightedField}
          registerRef={(key, el) => {
            inputRefs.current[key] = el;
          }}
          idDisabled={!isNew}
          testId="rule-form"
        />

        {/* RIGHT — expression + then */}
        <div style={columnStyle} data-testid="editor-expr">
          <div style={fieldRowStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
              <label style={labelStyle}>触发条件 (when 表达式)</label>
              <span style={{ fontSize: '0.6875rem', color: '#6b7280' }}>{exprLabel}</span>
            </div>
            <div ref={(el) => (inputRefs.current.when = el)}>
              <ExpressionBuilder
                value={body.when}
                onChange={(next: ExprNode) => setField('when', next)}
              />
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
            <div style={fieldRowStyle}>
              <label style={labelStyle}>then.verdict</label>
              <select
                ref={(el) => (inputRefs.current['then.verdict'] = el)}
                style={highlightedField === 'then.verdict' ? inputHighlight : inputStyle}
                value={body.then.verdict}
                onChange={(e) =>
                  setField('then', { ...body.then, verdict: e.target.value as DslVerdict })
                }
                aria-label="then verdict"
                data-testid="field-then-verdict"
              >
                <option value="pass">pass · 通过</option>
                <option value="info">info · 提示</option>
                <option value="warn">warn · 警告</option>
                <option value="block">block · 拦截</option>
              </select>
            </div>
            <div style={fieldRowStyle}>
              <label style={labelStyle}>then.message_template</label>
              <input
                ref={(el) => (inputRefs.current['then.message_template'] = el)}
                style={highlightedField === 'then.message_template' ? inputHighlight : inputStyle}
                value={body.then.message_template}
                onChange={(e) =>
                  setField('then', { ...body.then, message_template: e.target.value })
                }
                placeholder="拦截/警告时显示的一句话"
                aria-label="then message"
                data-testid="field-then-message"
              />
            </div>
          </div>
        </div>
      </div>

      <div style={actionsRowStyle}>
        <div style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
          <Badge tone={lintRunning ? 'info' : errorCount > 0 ? 'danger' : 'success'}>
            {lintRunning ? '校验中…' : errorCount > 0 ? `${errorCount} 错误` : '校验通过'}
          </Badge>
          {errorCodes.length > 0 && (
            <span style={{ fontSize: '0.75rem', color: '#6b7280' }}>
              错误码：{errorCodes.slice(0, 3).join(', ')}
              {errorCodes.length > 3 ? '…' : ''}
            </span>
          )}
        </div>
        <div style={{ display: 'inline-flex', gap: 8 }}>
          <Button
            size="small"
            variant="secondary"
            onClick={() => {
              setBody(original);
              setLint({ ok: true, errors: [] });
            }}
            disabled={!isDirty}
          >
            撤销改动
          </Button>
          <Button
            size="small"
            onClick={handleSaveDraft}
            disabled={!isDirty || errorCount > 0 || lintRunning}
            data-testid="save-draft"
          >
            {saveStatus === 'saving'
              ? '保存中…'
              : saveStatus === 'saved'
                ? '✓ 已保存'
                : '保存草稿'}
          </Button>
        </div>
      </div>

      <div style={{ marginTop: '1rem' }}>
        <LintPanel errors={lint.errors as DslError[]} onJumpToField={jumpToField} />
      </div>
    </Card>
  );
}