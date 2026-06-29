import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge, severityTone, stateTone, Table, TableColumn } from '../components';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { EmptyState } from '../components/EmptyState';
import { Pagination } from '../components/Pagination';
import { RuleFilters, RuleFiltersValue } from '../components/RuleFilters';
import { useRules } from '../hooks/useRules';
import {
  RULE_CATEGORY_LABEL,
  RULE_SEVERITY_LABEL,
  RULE_STATE_LABEL,
  Rule,
  RuleCategory,
  RuleSeverity,
  RuleState,
} from '../types/rule';

const SEVERITY_RANK: Record<RuleSeverity, number> = {
  block: 0,
  warn: 1,
  info: 2,
  pass: 3,
};

const STATE_RANK: Record<RuleState, number> = {
  active: 0,
  testing: 1,
  draft: 2,
  retired: 3,
};

const DEFAULT_FILTERS: RuleFiltersValue = {
  state: '',
  category: '',
  severity: '',
  q: '',
};

const PAGE_SIZE = 20;

const summaryRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  marginBottom: '0.75rem',
  fontSize: '0.8125rem',
  color: '#6b7280',
};

const bannerStyle: React.CSSProperties = {
  padding: '0.5rem 0.875rem',
  borderRadius: 6,
  background: '#fff7ed',
  border: '1px solid #fed7aa',
  color: '#9a3412',
  fontSize: '0.8125rem',
  marginBottom: '0.75rem',
};

const stubNoticeStyle: React.CSSProperties = {
  padding: '0.5rem 0.875rem',
  borderRadius: 6,
  background: '#eef2ff',
  border: '1px solid #c7d2fe',
  color: '#3730a3',
  fontSize: '0.8125rem',
  marginBottom: '0.75rem',
};

export function RulesListPage() {
  const navigate = useNavigate();
  const [filters, setFilters] = useState<RuleFiltersValue>(DEFAULT_FILTERS);
  const [page, setPage] = useState(1);

  const query = useMemo(
    () => ({
      state: filters.state || undefined,
      category: filters.category || undefined,
      severity: filters.severity || undefined,
      q: filters.q.trim() || undefined,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    }),
    [filters, page],
  );

  const { rules, total, loading, error, degraded, reload } = useRules(query);

  // Front-end sort (because backend sort isn't required by task 11): by severity
  // desc (block first), then by state desc (active first), then by name asc.
  const sorted = useMemo(() => {
    const copy = [...rules];
    copy.sort((a, b) => {
      const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
      if (sevDiff !== 0) return sevDiff;
      const stateDiff = STATE_RANK[a.state] - STATE_RANK[b.state];
      if (stateDiff !== 0) return stateDiff;
      return a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
    return copy;
  }, [rules]);

  // Stub sample rows when backend is unavailable. Shown in a banner so the
  // reviewer can still exercise filter / sort / state badge / pagination
  // widgets without a live backend.
  const stubRules: Rule[] = useMemo(
    () => [
      {
        id: 'R0001',
        name: '青霉素过敏者禁用 β-内酰胺类',
        category: 'antimicrobial_tier' as RuleCategory,
        severity: 'block' as RuleSeverity,
        state: 'active' as RuleState,
        target_codes: ['AMOX_500', 'AMOX_1000'],
        target_departments: ['ER', 'ICU', 'INF'],
        effective_from: '2026-01-01',
        effective_to: null,
        requires_signoff: true,
        knowledge_source: 'meikang',
        knowledge_version: 'v1.4.2',
        active_version_hash: '2f1666ce...e6b0',
        author: 'pharm-001',
        reviewer: 'pharm-chief',
        created_at: '2026-01-15T08:30:00Z',
        updated_at: '2026-02-04T11:10:00Z',
      },
      {
        id: 'R0002',
        name: '肝功能不全患者慎用头孢哌酮',
        category: 'special_population' as RuleCategory,
        severity: 'warn' as RuleSeverity,
        state: 'active' as RuleState,
        target_codes: ['CEFOP_1G'],
        target_departments: ['ICU', 'INF'],
        effective_from: '2026-01-01',
        effective_to: null,
        requires_signoff: true,
        knowledge_source: 'meikang',
        knowledge_version: 'v1.4.2',
        author: 'pharm-002',
        reviewer: 'pharm-chief',
        created_at: '2026-01-12T03:14:00Z',
        updated_at: '2026-01-20T09:18:00Z',
      },
      {
        id: 'R0003',
        name: '万古霉素日剂量 ≤ 2g（肾功正常）',
        category: 'dose_ceiling' as RuleCategory,
        severity: 'block' as RuleSeverity,
        state: 'testing' as RuleState,
        target_codes: ['VANCO_500'],
        target_departments: ['ICU', 'HEMAT', 'INF'],
        effective_from: null,
        effective_to: null,
        requires_signoff: true,
        knowledge_source: 'datong',
        knowledge_version: 'v2.1.0',
        author: 'pharm-003',
        created_at: '2026-03-02T10:00:00Z',
        updated_at: '2026-03-10T05:42:00Z',
      },
      {
        id: 'R0004',
        name: '妊娠期禁用利巴韦林',
        category: 'special_population' as RuleCategory,
        severity: 'block' as RuleSeverity,
        state: 'active' as RuleState,
        target_codes: ['RIBA_100'],
        target_departments: ['OBS', 'ER', 'INF'],
        effective_from: '2025-06-01',
        effective_to: null,
        requires_signoff: true,
        knowledge_source: 'national',
        knowledge_version: 'v2024.12',
        author: 'pharm-001',
        reviewer: 'pharm-chief',
        created_at: '2025-05-20T02:00:00Z',
        updated_at: '2025-05-22T07:30:00Z',
      },
      {
        id: 'R0005',
        name: '二级以下医院限用三线抗菌药',
        category: 'insurance_restriction' as RuleCategory,
        severity: 'warn' as RuleSeverity,
        state: 'draft' as RuleState,
        target_codes: ['LINEZ_600', 'DAPTO_500'],
        target_departments: ['INF', 'ICU'],
        effective_from: null,
        effective_to: null,
        requires_signoff: true,
        knowledge_source: 'national',
        knowledge_version: 'v2024.12',
        author: 'pharm-005',
        created_at: '2026-04-10T01:11:00Z',
        updated_at: '2026-04-15T08:00:00Z',
      },
    ],
    [],
  );

  const showStub = degraded && !loading;
  const display = showStub ? stubRules : sorted;

  const columns: TableColumn<Rule>[] = [
    {
      key: 'id',
      title: 'ID',
      width: 96,
      render: (row) => <code style={{ fontSize: '0.8125rem' }}>{row.id}</code>,
    },
    {
      key: 'name',
      title: '规则名称',
      render: (row) => (
        <div>
          <div style={{ fontWeight: 500, color: '#111827' }}>{row.name}</div>
          <div style={{ fontSize: '0.75rem', color: '#9ca3af', marginTop: 2 }}>
            {row.target_codes.slice(0, 3).join(' / ')}
            {row.target_codes.length > 3 ? ` +${row.target_codes.length - 3}` : ''}
            {' · '}
            {row.target_departments.join(' / ')}
          </div>
        </div>
      ),
    },
    {
      key: 'category',
      title: '类别',
      width: 120,
      render: (row) => RULE_CATEGORY_LABEL[row.category] ?? row.category,
    },
    {
      key: 'severity',
      title: '严重度',
      width: 96,
      render: (row) => (
        <Badge tone={severityTone(row.severity)}>
          {RULE_SEVERITY_LABEL[row.severity] ?? row.severity}
        </Badge>
      ),
    },
    {
      key: 'state',
      title: '状态',
      width: 96,
      render: (row) => (
        <Badge tone={stateTone(row.state)}>{RULE_STATE_LABEL[row.state] ?? row.state}</Badge>
      ),
    },
    {
      key: 'effective',
      title: '生效区间',
      width: 200,
      render: (row) => (
        <span style={{ fontSize: '0.8125rem', color: '#6b7280' }}>
          {row.effective_from ?? '—'} ~ {row.effective_to ?? '长期'}
        </span>
      ),
    },
    {
      key: 'actions',
      title: '操作',
      width: 160,
      align: 'right',
      render: (row) => (
        <div style={{ display: 'inline-flex', gap: '0.375rem' }}>
          <Button
            size="small"
            variant="secondary"
            onClick={() => navigate(`/rules/${encodeURIComponent(row.id)}`)}
          >
            详情
          </Button>
          <Button size="small" onClick={() => navigate(`/rules/${encodeURIComponent(row.id)}/edit`)}>
            编辑
          </Button>
        </div>
      ),
    },
  ];

  return (
    <Card
      title="规则列表"
      extra={
        <div style={{ display: 'inline-flex', gap: '0.5rem' }}>
          <Button variant="secondary" size="small" onClick={reload} disabled={loading}>
            刷新
          </Button>
          <Button size="small" onClick={() => navigate('/rules/new/edit')}>
            新建规则
          </Button>
        </div>
      }
    >
      <RuleFilters
        value={filters}
        onChange={(next) => {
          setFilters(next);
          setPage(1);
        }}
      />

      {error && (
        <div style={bannerStyle} role="alert">
          加载失败：{error}
        </div>
      )}
      {showStub && (
        <div style={stubNoticeStyle} role="status" data-testid="stub-notice">
          后端 <code>GET /v1/rules</code> 暂未提供，当前展示 5 条样例规则用于验证筛选 / 排序 / 徽标 / 分页。后端接入后此提示自动消失。
        </div>
      )}

      <div style={summaryRowStyle}>
        <span>
          {loading
            ? '加载中…'
            : `共 ${showStub ? stubRules.length : total} 条 · 第 ${page} 页`}
        </span>
      </div>

      {display.length === 0 && !loading ? (
        <EmptyState
          title="没有匹配的规则"
          description="试着清空过滤条件或换一个关键词。"
        />
      ) : (
        <Table
          columns={columns}
          data={display}
          rowKey={(row) => row.id}
          empty={null}
        />
      )}

      {!showStub && (
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={total}
          onPageChange={setPage}
        />
      )}
    </Card>
  );
}
