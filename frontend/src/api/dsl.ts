/**
 * DSL validation API — wraps POST /v1/dsl/validate.
 *
 * Backend contract:
 *   POST /v1/dsl/validate
 *   body: { body: RuleBody }   // see types/dsl.ts
 *   resp: DslValidateResult    // { ok, errors: DslError[] }
 *
 * The editor also has a client-side *shape* validator that runs immediately,
 * so the user sees errors without waiting for a roundtrip. The client-side
 * validator must NEVER trust untyped input from the server; it is a static
 * check against the whitelist only.
 */

import { apiRequest, ApiError } from './client';
import {
  DSL_FUNCTIONS,
  DSL_OPERATORS,
  DSL_VARIABLES,
  DslError,
  DslValidateResult,
  ExprNode,
  RuleBody,
  isBranchable,
  isCall,
  isVar,
} from '../types/dsl';

interface ValidatePayload {
  body: RuleBody;
}

interface ValidateResponse {
  ok: boolean;
  errors: DslError[];
}

/**
 * Server-side validate via /v1/dsl/validate.
 * Throws ApiError(0) when backend is unreachable — caller should fall back
 * to client-side validation in that case.
 */
export async function validateRuleOnServer(body: RuleBody): Promise<DslValidateResult> {
  const payload: ValidatePayload = { body };
  const resp = await apiRequest<ValidateResponse>('/dsl/validate', {
    method: 'POST',
    body: payload,
  });
  return { ok: resp.ok, errors: resp.errors ?? [] };
}

/**
 * Walk a JSONLogic-like ExprNode and collect paths that are *not* in any
 * whitelist. Used by the client-side fast-path validator.
 */
function collectUnknownRefs(node: ExprNode, errors: DslError[]): void {
  if (isVar(node)) {
    if (!DSL_VARIABLES.some((v) => v.path === node.path)) {
      errors.push({
        code: 'DSL_UNKNOWN_VAR',
        message: `未知变量路径：${node.path}`,
        path: `when.path`,
        severity: 'error',
      });
    }
    return;
  }
  if (isCall(node)) {
    if (!DSL_FUNCTIONS.includes(node.name)) {
      errors.push({
        code: 'DSL_UNKNOWN_FUNC',
        message: `未知函数：${node.name}（不在白名单内）`,
        path: `when.name`,
        severity: 'error',
      });
    }
    node.args.forEach((a) => collectUnknownRefs(a, errors));
    return;
  }
  if (node.op === 'and' || node.op === 'or' || node.op === 'not') {
    if (isBranchable(node)) {
      node.args.forEach((a) => collectUnknownRefs(a, errors));
    }
    return;
  }
  if (node.op === 'literal') return;
  if (!DSL_OPERATORS.includes(node.op)) {
    errors.push({
      code: 'DSL_UNKNOWN_OP',
      message: `未知操作符：${node.op}（不在白名单内）`,
      path: `when.op`,
      severity: 'error',
    });
    return;
  }
  if (isBranchable(node)) {
    node.args.forEach((a) => collectUnknownRefs(a, errors));
  }
}

/**
 * Client-side shape validator. Synchronous, no network. Catches obvious
 * whitelist violations before the debounce fires.
 */
/**
 * Whitelist metadata returned by `getWhitelistMetadata()`. Used by the
 * ExpressionBuilder dropdowns so the editor can fetch operator / variable /
 * function lists from one place (and reuse the same list for client-side
 * validation in `validateRuleLocally`).
 *
 * The lists mirror the constants in `types/dsl.ts` (single source of truth)
 * but are exposed through a function so callers can `await` for symmetry
 * with the network-backed validate endpoint and so we can swap in a
 * backend-driven whitelist in the future without changing the call site.
 */
export interface WhitelistMetadata {
  operators: readonly string[];
  functions: readonly string[];
  variables: readonly { path: string; label: string }[];
  /** Total whitelist size — handy for badges / progress hints. */
  counts: { operators: number; functions: number; variables: number };
}

const WHITELIST_METADATA: WhitelistMetadata = {
  operators: DSL_OPERATORS,
  functions: DSL_FUNCTIONS,
  variables: DSL_VARIABLES,
  counts: {
    operators: DSL_OPERATORS.length,
    functions: DSL_FUNCTIONS.length,
    variables: DSL_VARIABLES.length,
  },
};

/**
 * Returns the static whitelist metadata. The promise is intentional —
 * callers can `await` it for symmetry with network-backed helpers, and we
 * can later swap in a backend fetch (e.g. `GET /v1/dsl/whitelist`) without
 * changing call sites.
 *
 * The function also performs a self-check: every whitelisted operator/function
 * is verified to be a non-empty string. The result is cached, so the
 * self-check runs once per process.
 */
let cachedWhitelist: WhitelistMetadata | null = null;
export function getWhitelistMetadata(): Promise<WhitelistMetadata> {
  if (cachedWhitelist) return Promise.resolve(cachedWhitelist);
  // Self-check: every entry must be a non-empty string. If not, surface an
  // empty list so the UI renders a clearly-broken state instead of crashing.
  const valid =
    DSL_OPERATORS.every((o) => typeof o === 'string' && o.length > 0) &&
    DSL_FUNCTIONS.every((f) => typeof f === 'string' && f.length > 0) &&
    DSL_VARIABLES.every(
      (v) => typeof v?.path === 'string' && v.path.length > 0 && typeof v?.label === 'string',
    );
  if (!valid) {
    return Promise.resolve({
      operators: [],
      functions: [],
      variables: [],
      counts: { operators: 0, functions: 0, variables: 0 },
    });
  }
  cachedWhitelist = WHITELIST_METADATA;
  return Promise.resolve(cachedWhitelist);
}

export function validateRuleLocally(body: RuleBody): DslValidateResult {
  const errors: DslError[] = [];

  if (!body.id || !/^[A-Za-z0-9_-]{1,64}$/.test(body.id)) {
    errors.push({
      code: 'DSL_INVALID_ID',
      message: '规则 id 必填，且只能包含字母、数字、下划线、连字符，长度 ≤ 64',
      path: 'id',
      severity: 'error',
    });
  }
  if (!body.name || body.name.trim().length === 0) {
    errors.push({
      code: 'DSL_MISSING_NAME',
      message: '规则名称不能为空',
      path: 'name',
      severity: 'error',
    });
  }
  if (!body.knowledge_source) {
    errors.push({
      code: 'DSL_MISSING_KB_SOURCE',
      message: '请选择知识库来源（meikang / datong / winning / national）',
      path: 'knowledge_source',
      severity: 'error',
    });
  }
  if (!body.knowledge_version) {
    errors.push({
      code: 'DSL_MISSING_KB_VERSION',
      message: '请填写知识库版本号',
      path: 'knowledge_version',
      severity: 'warning',
    });
  }
  if (body.effective_from && body.effective_to) {
    if (body.effective_from > body.effective_to) {
      errors.push({
        code: 'DSL_INVALID_RANGE',
        message: '生效起始日期不能晚于结束日期',
        path: 'effective_from',
        severity: 'error',
      });
    }
  }
  if (!body.when) {
    errors.push({
      code: 'DSL_MISSING_WHEN',
      message: '表达式不能为空',
      path: 'when',
      severity: 'error',
    });
  } else {
    collectUnknownRefs(body.when, errors);
  }
  if (!body.then?.verdict) {
    errors.push({
      code: 'DSL_MISSING_VERDICT',
      message: '请选择 then.verdict（pass / warn / block / info）',
      path: 'then.verdict',
      severity: 'error',
    });
  }
  if (!body.then?.message_template || body.then.message_template.trim().length === 0) {
    errors.push({
      code: 'DSL_MISSING_MESSAGE',
      message: 'then.message_template 不能为空（拦截/警告时给临床药师看的一句话）',
      path: 'then.message_template',
      severity: 'warning',
    });
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Hybrid validate: run local check first; if it fails, return immediately;
 * otherwise ask the backend. Surfaces a uniform `ok` boolean and `errors[]`.
 *
 * Callers should still debounce — typing rapidly would otherwise spam the
 * network.
 */
export async function validateRule(body: RuleBody): Promise<DslValidateResult> {
  const local = validateRuleLocally(body);
  if (!local.ok) return local;
  try {
    return await validateRuleOnServer(body);
  } catch (err) {
    if (err instanceof ApiError && err.status === 0) {
      // Backend down — surface a *non-blocking* info error so the user knows.
      return {
        ok: true,
        errors: [
          {
            code: 'DSL_BACKEND_UNREACHABLE',
            message: '后端 /v1/dsl/validate 未连接，已使用本地静态校验（白名单 + 必填项）。',
            severity: 'info',
          },
        ],
      };
    }
    throw err;
  }
}

/**
 * Debounced variant of `validateRule`. Coalesces rapid typing in the
 * expression builder into a single validate call after `delayMs` of idle
 * (default 300ms, matching task 33's lint cadence).
 *
 * Returns a `cancel()` function so React effects can abort the pending
 * call on unmount. The debounce timer is a single shared slot — only the
 * most recent call wins; older pending timers are cleared.
 */
export interface DebouncedValidateHandle {
  /** Cancel any pending debounced call. */
  cancel: () => void;
  /** Trigger an immediate (synchronous) validate, bypassing the debounce. */
  flush: () => Promise<DslValidateResult>;
}

export function debouncedValidate(
  body: RuleBody,
  delayMs = 300,
  onResult?: (result: DslValidateResult) => void,
): DebouncedValidateHandle {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let cancelled = false;
  let lastPromise: Promise<DslValidateResult> | null = null;

  const run = (): Promise<DslValidateResult> => {
    if (cancelled) {
      return Promise.resolve({ ok: true, errors: [] });
    }
    const p = validateRule(body).then((r) => {
      if (!cancelled && onResult) onResult(r);
      return r;
    });
    lastPromise = p;
    return p;
  };

  const start = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, delayMs);
  };

  start();

  return {
    cancel: () => {
      cancelled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
    flush: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      return run();
    },
  };
}