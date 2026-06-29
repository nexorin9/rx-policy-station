/**
 * rx-policy-station · workflow/transitions
 *
 * 集中维护每条 (from → to) 转换的「守卫 + 副作用」实现：
 *   - draft   → testing  : draftToTestingGuard  (typecheck pass)
 *   - testing → active   : testingToActiveGuard  (signoff approved)
 *   - active  → retired  : activeToRetiredGuard  (info role)
 *   - *       → draft    : toDraftGuard          (author 回退)
 *
 * 设计要点：
 *   - 每个 Guard 接收 (client, version, actor) → 抛 WorkflowError 即失败
 *   - state-machine.ts 仅做「矩阵合法性 + 守卫分派 + 写 state + 审计」三件事，
 *     所有业务守卫实现集中在本文件，便于单测覆盖
 *   - 守卫顺序约定：先纯函数守卫（无 DB），再 DB 守卫（signoff / typecheck），
 *     这样矩阵外错误快速失败，DB 守卫只对合法转换触发
 */

import type { PoolClient } from 'pg';
import {
  parseExprSafe,
  typecheck,
  DEFAULT_TYPE_CHECK_CTX,
  evaluate,
  BuiltinFunctionRegistry,
  EVAL_DEFAULT_CTX,
  EvalContext,
} from '@rxps/shared';
import { assertActiveAdaptersOnline } from '../adapter/degradation';
import { WorkflowError } from './errors';
import type { ActorContext, RuleState, RuleVersion } from './state-machine';

// ---------------------------------------------------------------------------
// 守卫接口
// ---------------------------------------------------------------------------

/** 每条转换的「守卫」：抛 WorkflowError 即失败 */
export type TransitionGuard = (
  client: PoolClient,
  version: RuleVersion,
  actor: ActorContext,
) => Promise<void>;

/** draft → testing：DSL expression typecheck 通过 */
export const draftToTestingGuard: TransitionGuard = async (client, version, _actor) => {
  const body = version.body as any;
  // 允许没有 when 表达式（如纯审阅规则），视为通过
  const expr = body.when ?? body.expression ?? body.expr;
  if (!expr) {
    return;
  }
  const parsed = parseExprSafe(expr);
  if (!parsed.ok) {
    throw new WorkflowError({
      code: 'EXPRESSION_PARSE_FAILED',
      message: 'rule body.when expression failed to parse',
      details: { parse_errors: parsed.errors, version_hash: version.version_hash },
    });
  }
  const typeErrors = typecheck(parsed.value, DEFAULT_TYPE_CHECK_CTX);
  if (typeErrors.length > 0) {
    throw new WorkflowError({
      code: 'TYPECHECK_FAILED',
      message: `rule body.when fails typecheck: ${typeErrors.length} error(s)`,
      details: { type_errors: typeErrors, version_hash: version.version_hash },
    });
  }
  // 用空 ctx 跑一次 evaluate（dry run，失败不阻断 draft→testing）
  const registry = new BuiltinFunctionRegistry();
  const evalCtx: EvalContext = {
    ...EVAL_DEFAULT_CTX,
    drug: {},
    dose: {},
    department: {},
    patient: {},
    order: {},
  };
  try {
    const r = evaluate(parsed.value, evalCtx, registry);
    void r;
  } catch {
    // 求值失败属运行期错误，不阻断 typecheck
  }
  void client;
};

/** testing → active：必须存在 approved 的 signoff_ticket */
export const testingToActiveGuard: TransitionGuard = async (client, version, _actor) => {
  // 任务 29 联动：上线阻断 — 任何 enabled 适配器均 offline 时阻断本转换
  // 即「active 适配器 offline 时阻断 testing→active」
  // defer 单测可在 beforeAll 注入至少 1 个 enabled + 心跳 < 5min 的适配器
  const decision = await assertActiveAdaptersOnline(client);

  const r = await client.query<{ id: string; reviewer: string }>(
    `SELECT id, reviewer FROM signoff_ticket
       WHERE version_id = $1 AND state = 'approved'
       ORDER BY signed_at DESC NULLS LAST LIMIT 1`,
    [version.id],
  );
  const ticket = r.rows[0];
  if (!ticket) {
    throw new WorkflowError({
      code: 'SIGNOFF_REQUIRED',
      message: 'testing→active requires an approved signoff_ticket on this version',
      details: {
        version_id: version.id,
        version_hash: version.version_hash,
        adapter_decision: {
          online: decision.online_count,
          offline: decision.offline_count,
          disabled: decision.disabled_count,
        },
      },
    });
  }
  return;
};

/** active → retired：actor.role 必须为 info */
export const activeToRetiredGuard: TransitionGuard = async (_client, _version, actor) => {
  if (actor.role !== 'info') {
    throw new WorkflowError({
      code: 'INFO_REQUIRED',
      message: 'active→retired (force retire) requires info role',
      details: { actor: actor.actor, role: actor.role },
    });
  }
};

/** 任意非 draft → draft：actor 必须为 version.author（或显式 role='author'） */
export const toDraftGuard: TransitionGuard = async (_client, version, actor) => {
  if (version.author !== actor.actor && actor.role !== 'author') {
    throw new WorkflowError({
      code: 'AUTHOR_REQUIRED',
      message: 'rollback-to-draft requires the original author (or explicit role "author")',
      details: { author: version.author, actor: actor.actor, role: actor.role },
    });
  }
};

// ---------------------------------------------------------------------------
// 转换分派表（from → to → guard）
// ---------------------------------------------------------------------------

/** 转换键：{ from, to } */
export interface TransitionKey {
  from: RuleState;
  to: RuleState;
}

/** 所有 (from, to) → 守卫 的查表 */
const GUARDS: ReadonlyArray<readonly [TransitionKey, TransitionGuard]> = [
  [{ from: 'draft', to: 'testing' }, draftToTestingGuard],
  [{ from: 'testing', to: 'active' }, testingToActiveGuard],
  [{ from: 'active', to: 'retired' }, activeToRetiredGuard],
  [{ from: 'testing', to: 'draft' }, toDraftGuard],
  [{ from: 'active', to: 'draft' }, toDraftGuard],
  [{ from: 'retired', to: 'draft' }, toDraftGuard],
];

/** 查找某条 (from, to) 转换的守卫；返回 null 表示无守卫（合法转换但无需校验） */
export function findGuard(from: RuleState, to: RuleState): TransitionGuard | null {
  for (const [key, guard] of GUARDS) {
    if (key.from === from && key.to === to) return guard;
  }
  return null;
}

/** 列出全部已注册的守卫（供 /v1/workflow/_guards debug 端点或单测使用） */
export function listGuards(): ReadonlyArray<{ from: RuleState; to: RuleState; name: string }> {
  return GUARDS.map(([key, guard]) => ({
    from: key.from,
    to: key.to,
    name: guard.name || 'anonymous',
  }));
}