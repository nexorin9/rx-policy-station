import { CSSProperties, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Badge, Button, Card, DiffView, EmptyState, isMergeVersion, MergeBadge, RollbackButton, stateTone } from '../components';
import { safeDiff, safeListVersions } from '../api/versioning';
import { RuleVersion, VersionDiff } from '../types/versioning';
import { RULE_STATE_LABEL } from '../types/rule';

/**
 * VersionTreePage — recursive parent-pointer linked-list visualization of
 * a rule's version history, plus diff and rollback interactions.
 *
 * Tree layout: depth-first traversal of `parent_hashes` references; each
 * node rendered with a short hash, state badge, author, and created_at.
 * Selecting a pair of nodes enables the "diff" panel; clicking the
 * currently-active version exposes a rollback button to *any* ancestor.
 */

const treeWrapStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.375rem',
  fontSize: '0.8125rem',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
};

const nodeStyle = (selected: boolean): CSSProperties => ({
  display: 'flex',
  alignItems: 'center',
  gap: '0.5rem',
  padding: '0.5rem 0.625rem',
  background: selected ? '#eff6ff' : '#ffffff',
  border: selected ? '1px solid #2563eb' : '1px solid #e5e7eb',
  borderRadius: 6,
  cursor: 'pointer',
  transition: 'background 0.15s, border-color 0.15s',
});

const connectorStyle: CSSProperties = {
  width: 12,
  borderLeft: '2px solid #d1d5db',
  height: 12,
  marginLeft: 10,
};

const inlineActionsStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.5rem',
  marginTop: '0.5rem',
  padding: '0.625rem 0.75rem',
  background: '#f9fafb',
  border: '1px solid #e5e7eb',
  borderRadius: 6,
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

interface NodeSelection {
  hash: string;
}

function shortHash(h: string): string {
  return `${h.slice(0, 8)}…${h.slice(-4)}`;
}

interface TreeNode {
  version: RuleVersion;
  children: TreeNode[];
}

/**
 * Build the tree from a flat list of versions using parent_hashes pointers.
 * Versions whose parent is not in the list are treated as roots.
 */
function buildTree(versions: RuleVersion[]): TreeNode[] {
  const byHash = new Map<string, TreeNode>();
  for (const v of versions) byHash.set(v.version_hash, { version: v, children: [] });
  const roots: TreeNode[] = [];
  for (const v of versions) {
    const node = byHash.get(v.version_hash);
    if (!node) continue;
    const parents = v.parent_hashes;
    if (parents.length === 0) {
      roots.push(node);
      continue;
    }
    let attached = false;
    for (const p of parents) {
      const parent = byHash.get(p);
      if (parent) {
        parent.children.push(node);
        attached = true;
        break;
      }
    }
    if (!attached) roots.push(node);
  }
  return roots;
}

function sortTree(nodes: TreeNode[]): TreeNode[] {
  const byTs = (a: TreeNode, b: TreeNode) =>
    a.version.created_at.localeCompare(b.version.created_at);
  const sorted = [...nodes].sort(byTs);
  return sorted.map((n) => ({ version: n.version, children: sortTree(n.children) }));
}

function renderNode(
  node: TreeNode,
  depth: number,
  selected: string | null,
  onSelect: (hash: string) => void,
): JSX.Element {
  const isSel = selected === node.version.version_hash;
  return (
    <div key={node.version.version_hash}>
      <div
        style={{ ...nodeStyle(isSel), marginLeft: depth * 16 }}
        onClick={() => onSelect(node.version.version_hash)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect(node.version.version_hash);
          }
        }}
        role="button"
        tabIndex={0}
        data-testid={`version-node-${node.version.version_hash.slice(0, 8)}`}
        aria-label={`版本 ${shortHash(node.version.version_hash)} · ${RULE_STATE_LABEL[node.version.state] ?? node.version.state}`}
      >
        <Badge tone={stateTone(node.version.state)}>{RULE_STATE_LABEL[node.version.state] ?? node.version.state}</Badge>
        {isMergeVersion(node.version) && (
          <MergeBadge parentCount={node.version.parent_hashes.length} />
        )}
        <span style={{ minWidth: 110 }}>{shortHash(node.version.version_hash)}</span>
        <span style={{ color: '#6b7280' }}>
          {node.version.author ?? '—'} · {node.version.created_at.slice(0, 10)}
        </span>
        <span style={{ color: '#9ca3af', marginLeft: 'auto', fontSize: '0.75rem' }}>
          {node.version.message ?? ''}
        </span>
      </div>
      {node.children.length > 0 && <div style={connectorStyle} aria-hidden />}
      {node.children.map((c) => renderNode(c, depth + 1, selected, onSelect))}
    </div>
  );
}

export function VersionTreePage() {
  const { ruleId } = useParams<{ ruleId: string }>();
  const effectiveRuleId = ruleId ?? 'R0001';

  const [versions, setVersions] = useState<RuleVersion[]>([]);
  const [degraded, setDegraded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<NodeSelection | null>(null);
  const [diffA, setDiffA] = useState<string | null>(null);
  const [diffB, setDiffB] = useState<string | null>(null);
  const [diffData, setDiffData] = useState<VersionDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load versions on mount / when ruleId changes.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    safeListVersions(effectiveRuleId)
      .then((resp) => {
        if (cancelled) return;
        setVersions(resp.versions);
        setDegraded(resp.degraded);
        setLoading(false);
        // Default selection: the active version if any, else the latest.
        const active = resp.versions.find((v) => v.state === 'active');
        const latest = resp.versions[resp.versions.length - 1];
        const first = active ?? latest;
        if (first) {
          setSelected({ hash: first.version_hash });
          // Pre-seed a diff (active vs its parent, or first vs itself).
          const parents = first.parent_hashes;
          setDiffB(first.version_hash);
          setDiffA(parents[0] ?? first.version_hash);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : '加载版本失败');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveRuleId]);

  // Recompute diff when selection changes.
  useEffect(() => {
    if (!diffA || !diffB) {
      setDiffData(null);
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    safeDiff(diffA, diffB)
      .then(({ diff }) => {
        if (cancelled) return;
        setDiffData(diff);
        setDiffLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'diff 失败');
        setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [diffA, diffB]);

  const tree = useMemo(() => sortTree(buildTree(versions)), [versions]);

  const activeVersion = versions.find((v) => v.state === 'active') ?? null;
  const selectedVersion = versions.find((v) => v.version_hash === selected?.hash) ?? null;

  const handleNodeSelect = (hash: string) => {
    setSelected({ hash });
    // Update diff: previous diffA → new B; new selection → new diffA
    setDiffB(hash);
  };

  return (
    <Card
      title={`版本树 · ${effectiveRuleId}`}
      extra={
        activeVersion ? (
          <Badge tone="success">当前 active：{shortHash(activeVersion.version_hash)}</Badge>
        ) : (
          <Badge tone="muted">无 active 版本</Badge>
        )
      }
    >
      {degraded && !loading && (
        <div style={stubNoticeStyle} role="status" data-testid="stub-notice">
          后端 <code>/v1/versioning/versions</code> 暂未提供，当前展示 3 条样例版本用于验证版本树 / diff / 回滚 UI。后端接入后此提示自动消失。
        </div>
      )}

      {error && (
        <div
          style={{
            ...stubNoticeStyle,
            background: '#fef2f2',
            borderColor: '#fecaca',
            color: '#991b1b',
          }}
          role="alert"
        >
          {error}
        </div>
      )}

      {loading ? (
        <EmptyState title="加载中…" />
      ) : versions.length === 0 ? (
        <EmptyState title="该规则尚无版本" description="保存草稿后会创建第一个 version_hash。" />
      ) : (
        <div style={treeWrapStyle} data-testid="version-tree">
          {tree.map((n) => renderNode(n, 0, selected?.hash ?? null, handleNodeSelect))}
        </div>
      )}

      {selectedVersion && (
        <div style={inlineActionsStyle} data-testid="version-actions">
          <div style={{ fontSize: '0.8125rem', color: '#374151' }}>
            已选：<code>{shortHash(selectedVersion.version_hash)}</code>
            <span style={{ marginLeft: 8, color: '#6b7280' }}>
              · 状态 {RULE_STATE_LABEL[selectedVersion.state]} · 作者 {selectedVersion.author ?? '—'}
            </span>
          </div>
          <div style={{ display: 'flex', gap: '0.375rem', flexWrap: 'wrap' }}>
            <Button
              size="small"
              variant="secondary"
              onClick={() => setDiffA(selectedVersion.version_hash)}
              data-testid="set-diff-a"
            >
              设为 diff 起点 (a)
            </Button>
            <Button
              size="small"
              variant="secondary"
              onClick={() => setDiffB(selectedVersion.version_hash)}
              data-testid="set-diff-b"
            >
              设为 diff 终点 (b)
            </Button>
          </div>
          {activeVersion &&
            selectedVersion.version_hash !== activeVersion.version_hash &&
            selectedVersion.state !== 'draft' && (
              <RollbackButton
                ruleId={effectiveRuleId}
                targetHash={selectedVersion.version_hash}
                onDone={({ newVersionHash }) => {
                  // Refresh — easiest path is to reload the page state.
                  // Simulated: append a synthetic version so the tree
                  // visually reflects the rollback result.
                  const stub: RuleVersion = {
                    version_hash: newVersionHash,
                    rule_id: effectiveRuleId,
                    state: 'active',
                    parent_hashes: [selectedVersion.version_hash],
                    author: 'system',
                    reviewer: null,
                    message: '通过 UI 回滚',
                    content_address: newVersionHash,
                    created_at: new Date().toISOString(),
                  };
                  setVersions((prev) =>
                    prev
                      .map((v) =>
                        v.version_hash === activeVersion.version_hash
                          ? { ...v, state: 'retired' as const }
                          : v,
                      )
                      .concat(stub),
                  );
                }}
              />
            )}
        </div>
      )}

      <div style={{ marginTop: '1rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
          <span style={{ fontWeight: 600 }}>版本差异 (diff)</span>
          <span style={{ fontSize: '0.75rem', color: '#6b7280' }}>
            a = {diffA ? shortHash(diffA) : '—'} · b = {diffB ? shortHash(diffB) : '—'}
          </span>
        </div>
        {diffLoading ? (
          <EmptyState title="diff 计算中…" />
        ) : diffData ? (
          <DiffView
            diff={diffData}
            aLabel={diffA ? shortHash(diffA) : 'a'}
            bLabel={diffB ? shortHash(diffB) : 'b'}
          />
        ) : (
          <EmptyState title="请选择两个版本进行 diff" />
        )}
      </div>
    </Card>
  );
}