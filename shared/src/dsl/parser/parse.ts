/**
 * rx-policy-station · shared · JSONLogic → AST 解析器
 *
 * 输入：受限 JSONLogic 子集（与 expr.json schema 对齐）。
 * 输出：不可变 AstNode；或结构化 ParseError。
 *
 * 严格点（与 task 6 schema shape 校验互补，本层更精确）：
 * - 顶层 key 仅允许：==/!=/>/>=/</<=/in/!in/and/or/not/call/var
 * - call 函数名必须在白名单内（WHITELISTED_FUNCTIONS）
 * - 数组字面量只能含 string/number（用于 in/!in）
 * - and / or 子节点数 1..16（与 schema 一致）
 * - 必须存在 ctx schema（DEFAULT_CTX_SCHEMA）且变量在白名单内
 *   → 单纯 parse 不要求 ctx，可选传入（typecheck 强制）
 *
 * 错误：抛出 ParseError；调用方用 try/catch 或 parseExprSafe() 包装。
 */
import {
  AndNode,
  AstNode,
  CallNode,
  ComparisonOp,
  COMPARISON_OPS,
  LiteralNode,
  NotNode,
  OpNode,
  OrNode,
  VariableNode,
  walk,
  WHITELISTED_FUNCTIONS,
  type LiteralValue,
} from './ast';

export interface ParseError {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export class ParseFailure extends Error {
  readonly errors: ParseError[];
  constructor(errors: ParseError[]) {
    super(`DSL parse failed: ${errors[0]?.message ?? 'unknown'} (${errors.length} errors)`);
    this.name = 'ParseFailure';
    this.errors = errors;
  }
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; errors: ParseError[] };

const MAX_DEPTH = 32;

const VALID_LITERAL_PRIMITIVES = new Set(['string', 'number', 'boolean']);
const ARITHMETIC_OPS_EXTRA = new Set(['+', '-', 'cat', 'coalesce']);
const ALLOWED_TOP_KEYS = new Set([
  ...COMPARISON_OPS,
  ...ARITHMETIC_OPS_EXTRA,
  'and',
  'or',
  'not',
  'call',
  'var',
]);

/**
 * 主入口：解析 expr（顶层只允许一个对象），错误聚合返回。
 */
export function parseExpr(input: unknown): AstNode {
  const errs: ParseError[] = [];
  const node = parseNode(input, '/', errs);
  if (errs.length) throw new ParseFailure(errs);
  return node;
}

/** 安全版：永不抛，返回 {ok, value|errors[]} */
export function parseExprSafe(input: unknown): ParseResult<AstNode> {
  const errs: ParseError[] = [];
  const node = parseNode(input, '/', errs);
  if (errs.length) return { ok: false, errors: errs };
  return { ok: true, value: node };
}

function parseNode(input: unknown, path: string, errs: ParseError[]): AstNode {
  if (input === null || input === undefined) {
    errs.push({
      path,
      code: 'DSL_PARSE_NULL_OR_UNDEFINED',
      message: 'expression node cannot be null or undefined',
    });
    return placeholder(path);
  }

  // 字面量：string / number / boolean / array / 纯字面量对象（含顶层无 key）
  if (isLiteralLike(input)) {
    return parseLiteral(input, path, errs);
  }

  if (typeof input !== 'object' || Array.isArray(input)) {
    errs.push({
      path,
      code: 'DSL_PARSE_UNSUPPORTED_VALUE',
      message: `expected object or literal, got ${describe(input)}`,
    });
    return placeholder(path);
  }

  // 对象节点：JSONLogic 标准下，多数操作仅允许单 key
  // 例外：`{call: 'name', args: [...]}` 标准 JSONLogic 形式允许多 key（call + args）
  const obj = input as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length === 0) {
    errs.push({
      path,
      code: 'DSL_PARSE_EMPTY_OBJECT',
      message: 'expression object must have at least one key',
    });
    return placeholder(path);
  }
  // call 形式允许多 key：在下面 parseCall 内单处理，不再报错
  const isCallForm = keys.length === 2 && 'call' in obj && 'args' in obj;
  // 兼容 task 6 schema 形态：{op, left, right}
  const isOpForm =
    keys.length === 3 &&
    'op' in obj &&
    'left' in obj &&
    'right' in obj &&
    typeof obj.op === 'string' &&
    ALLOWED_TOP_KEYS.has(obj.op);
  if (keys.length > 1 && !isCallForm && !isOpForm) {
    errs.push({
      path,
      code: 'DSL_PARSE_MULTI_KEY',
      message: `expression object must have exactly one top-level key, got: ${keys.join(', ')}`,
    });
  }

  // 兼容 {op, left, right} 形态：把 op 值当作实际 operator
  let key = keys[0];
  if (isOpForm) {
    key = obj.op as string;
  }

  if (!ALLOWED_TOP_KEYS.has(key)) {
    errs.push({
      path,
      code: 'DSL_PARSE_UNKNOWN_OPERATOR',
      message: `top-level operator not in whitelist: ${key}; allowed: ${[...ALLOWED_TOP_KEYS].join(', ')}`,
    });
    return placeholder(path);
  }

  if (key === 'call') return parseCall(obj, path, errs);
  if (key === 'var') return parseVar(obj, path, errs);

  if (COMPARISON_OPS.includes(key as ComparisonOp)) {
    return parseOp(obj, key as ComparisonOp, path, errs);
  }
  if (ARITHMETIC_OPS_EXTRA.has(key)) {
    return parseOp(obj, key as ComparisonOp, path, errs);
  }
  if (key === 'and') return parseAnd(obj[key], path, errs);
  if (key === 'or') return parseOr(obj[key], path, errs);
  if (key === 'not') return parseNot(obj[key], path, errs);

  errs.push({
    path,
    code: 'DSL_PARSE_UNHANDLED_KEY',
    message: `unhandled top-level key: ${key}`,
  });
  return placeholder(path);
}

// ---------------- 字面量 ----------------

function isLiteralLike(input: unknown): boolean {
  if (input === null) return true;
  const t = typeof input;
  if (t === 'string' || t === 'number' || t === 'boolean') return true;
  if (Array.isArray(input)) return true;
  return false;
}

function parseLiteral(input: unknown, path: string, errs: ParseError[]): LiteralNode {
  if (Array.isArray(input)) {
    if (input.length > 64) {
      errs.push({
        path,
        code: 'DSL_PARSE_ARRAY_TOO_LARGE',
        message: `array literal exceeds max 64 items (got ${input.length})`,
      });
    }
    for (let i = 0; i < input.length; i++) {
      const item = input[i];
      if (typeof item !== 'string' && typeof item !== 'number') {
        errs.push({
          path: `${path}/${i}`,
          code: 'DSL_PARSE_ARRAY_ITEM_TYPE',
          message: `array literal items must be string or number; got ${describe(item)}`,
        });
      }
    }
    return { kind: 'literal', path, value: [...input] as LiteralValue };
  }
  if (typeof input === 'string' || typeof input === 'number' || typeof input === 'boolean') {
    return { kind: 'literal', path, value: input as LiteralValue };
  }
  if (input === null) {
    return { kind: 'literal', path, value: null };
  }
  errs.push({
    path,
    code: 'DSL_PARSE_INVALID_LITERAL',
    message: `cannot parse as literal: ${describe(input)}`,
  });
  return { kind: 'literal', path, value: null };
}

// ---------------- 变量 ----------------

function parseVar(obj: Record<string, unknown>, path: string, errs: ParseError[]): VariableNode {
  const name = obj.var;
  if (typeof name !== 'string') {
    errs.push({
      path: `${path}/var`,
      code: 'DSL_PARSE_VAR_NAME_MISSING',
      message: '`var` field must be a string path',
    });
    return { kind: 'var', path, name: '' };
  }
  return { kind: 'var', path, name };
}

// ---------------- 函数调用 ----------------

function parseCall(obj: Record<string, unknown>, path: string, errs: ParseError[]): CallNode {
  const name = obj.call;
  const argsRaw = obj.args ?? [];
  if (typeof name !== 'string') {
    errs.push({
      path: `${path}/call`,
      code: 'DSL_PARSE_CALL_NAME_MISSING',
      message: '`call` field must be a function name',
    });
  } else if (!WHITELISTED_FUNCTIONS.includes(name)) {
    errs.push({
      path: `${path}/call`,
      code: 'DSL_PARSE_CALL_NOT_WHITELISTED',
      message: `call to non-whitelisted function: ${name}; allowed: ${WHITELISTED_FUNCTIONS.join(', ')}`,
    });
  }

  if (!Array.isArray(argsRaw)) {
    errs.push({
      path: `${path}/args`,
      code: 'DSL_PARSE_ARGS_NOT_ARRAY',
      message: '`args` must be an array',
    });
    return { kind: 'call', path, name: typeof name === 'string' ? name : '', args: [] };
  }
  if (argsRaw.length > 4) {
    errs.push({
      path: `${path}/args`,
      code: 'DSL_PARSE_ARGS_TOO_MANY',
      message: `call args max 4, got ${argsRaw.length}`,
    });
  }

  const args: AstNode[] = [];
  for (let i = 0; i < argsRaw.length; i++) {
    args.push(parseNode(argsRaw[i], `${path}/args/${i}`, errs));
  }
  return { kind: 'call', path, name: typeof name === 'string' ? name : '', args };
}

// ---------------- 比较操作 ----------------

function parseOp(
  obj: Record<string, unknown>,
  op: ComparisonOp,
  path: string,
  errs: ParseError[],
): OpNode {
  // JSONLogic canonical form: { op: [left, right] }
  let leftRaw: unknown;
  let rightRaw: unknown;
  let arrayFormOk = false;
  const arr = obj[op];
  if (Array.isArray(arr)) {
    arrayFormOk = true;
    if (arr.length !== 2) {
      errs.push({
        path: `${path}/${op}`,
        code: 'DSL_PARSE_OP_ARITY',
        message: `operator "${op}" requires exactly 2 arguments; got ${arr.length}`,
      });
    }
    leftRaw = arr[0];
    rightRaw = arr[1];
  } else if (typeof obj.op === 'string' && obj.op === op && 'left' in obj && 'right' in obj) {
    // 兼容 task 6 schema 形态：{op, left, right}
    leftRaw = obj.left;
    rightRaw = obj.right;
  } else {
    errs.push({
      path: `${path}/${op}`,
      code: 'DSL_PARSE_OP_NOT_ARRAY',
      message: `operator "${op}" requires either canonical form {"${op}":[left,right]} or {op:"${op}",left,right}; got ${describe(arr)}`,
    });
    return {
      kind: 'op',
      path,
      op,
      left: placeholder(`${path}/left`),
      right: placeholder(`${path}/right`),
    };
  }
  if (!arrayFormOk && arr !== undefined) {
    // {op,left,right} 形式被采用但顶层同时含 `${op}` 字段 → 警告但继续
  }
  const left = parseNode(leftRaw, `${path}/${op}/0`, errs);
  const right = parseNode(rightRaw, `${path}/${op}/1`, errs);
  return { kind: 'op', path, op, left, right };
}

// ---------------- and / or / not ----------------

function parseAnd(value: unknown, path: string, errs: ParseError[]): AndNode {
  const node = parseLogicalArray(value, 'and', path, errs);
  if (node.kind !== 'and') {
    // parseLogicalArray 永远返回 {kind:'and'|'or'} 中的请求 kind；错误路径兜底返回 and kind
    return { kind: 'and', path, children: [] };
  }
  return node;
}
function parseOr(value: unknown, path: string, errs: ParseError[]): OrNode {
  const node = parseLogicalArray(value, 'or', path, errs);
  if (node.kind !== 'or') {
    return { kind: 'or', path, children: [] };
  }
  return node;
}

function parseLogicalArray(
  value: unknown,
  kind: 'and' | 'or',
  path: string,
  errs: ParseError[],
): AndNode | OrNode {
  if (!Array.isArray(value)) {
    errs.push({
      path: `${path}/${kind}`,
      code: 'DSL_PARSE_LOGICAL_NOT_ARRAY',
      message: `\`${kind}\` value must be an array of expressions`,
    });
    return { kind, path, children: [] };
  }
  if (value.length === 0) {
    errs.push({
      path: `${path}/${kind}`,
      code: 'DSL_PARSE_LOGICAL_EMPTY',
      message: `\`${kind}\` requires at least 1 child expression`,
    });
    return { kind, path, children: [] };
  }
  if (value.length > 16) {
    errs.push({
      path: `${path}/${kind}`,
      code: 'DSL_PARSE_LOGICAL_TOO_LARGE',
      message: `\`${kind}\` children must be 1..16 (got ${value.length})`,
    });
  }
  const children: AstNode[] = [];
  for (let i = 0; i < value.length; i++) {
    children.push(parseNode(value[i], `${path}/${kind}/${i}`, errs));
  }
  return { kind, path, children };
}

function parseNot(value: unknown, path: string, errs: ParseError[]): NotNode {
  const child = parseNode(value, `${path}/not`, errs);
  return { kind: 'not', path, child };
}

// ---------------- helpers ----------------

function describe(input: unknown): string {
  if (input === null) return 'null';
  if (Array.isArray(input)) return 'array';
  return typeof input;
}

function placeholder(path: string): LiteralNode {
  return { kind: 'literal', path, value: null };
}

/** 深度检查（防止递归过深导致栈溢出） */
export function assertSafeDepth(node: AstNode, max = MAX_DEPTH): boolean {
  let depth = 0;
  walk<void>(node, {
    visitLiteral() {
      /* no-op */
    },
    visitVariable() {
      /* no-op */
    },
    visitCall(node) {
      depth = Math.max(depth, depthOfArgs(node.args));
    },
    visitOp(node) {
      depth = Math.max(depth, 1 + Math.max(depthOf(node.left), depthOf(node.right)));
    },
    visitAnd(node) {
      depth = Math.max(depth, 1 + childMaxDepth(node.children));
    },
    visitOr(node) {
      depth = Math.max(depth, 1 + childMaxDepth(node.children));
    },
    visitNot(node) {
      depth = Math.max(depth, 1 + depthOf(node.child));
    },
  });
  return depth <= max;
}

function depthOfArgs(args: AstNode[]): number {
  let m = 0;
  for (const a of args) m = Math.max(m, depthOf(a));
  return m;
}
function childMaxDepth(nodes: AstNode[]): number {
  let m = 0;
  for (const n of nodes) m = Math.max(m, depthOf(n));
  return m;
}
function depthOf(node: AstNode): number {
  switch (node.kind) {
    case 'literal':
    case 'var':
      return 0;
    case 'call':
      return 1 + depthOfArgs(node.args);
    case 'op':
      return 1 + Math.max(depthOf(node.left), depthOf(node.right));
    case 'and':
    case 'or':
      return 1 + childMaxDepth(node.children);
    case 'not':
      return 1 + depthOf(node.child);
  }
}
