/**
 * rx-policy-station · shared · DSL AST 节点定义
 *
 * 节点类型与 expr.json schema 对齐：顶层 key 决定节点种类。
 * 解析器 produce AstNode；求值器 + 类型检查器 consume AstNode。
 *
 * 设计原则：
 * - 不可变（readonly），便于缓存与对比
 * - 节点 kind 用 discriminated union（switch 可穷举）
 * - 位置信息（path）由 parse.ts 在递归时填入，错误定位用
 */

export type DslType = 'string' | 'number' | 'integer' | 'boolean' | 'null' | 'array';

export type LiteralValue = string | number | boolean | null | Array<string | number>;

export interface BaseAstNode {
  readonly kind: AstNodeKind;
  /** JSON-pointer-like 路径，仅 parse 阶段填入（如 `/and/2/op`） */
  readonly path: string;
}

export interface LiteralNode extends BaseAstNode {
  readonly kind: 'literal';
  readonly value: LiteralValue;
}

export interface VariableNode extends BaseAstNode {
  readonly kind: 'var';
  readonly name: string;
}

export interface CallNode extends BaseAstNode {
  readonly kind: 'call';
  readonly name: string;
  readonly args: AstNode[];
}

export interface OpNode extends BaseAstNode {
  readonly kind: 'op';
  readonly op: ComparisonOp;
  readonly left: AstNode;
  readonly right: AstNode;
}

export interface AndNode extends BaseAstNode {
  readonly kind: 'and';
  readonly children: AstNode[];
}

export interface OrNode extends BaseAstNode {
  readonly kind: 'or';
  readonly children: AstNode[];
}

export interface NotNode extends BaseAstNode {
  readonly kind: 'not';
  readonly child: AstNode;
}

export type AstNode = LiteralNode | VariableNode | CallNode | OpNode | AndNode | OrNode | NotNode;

export type AstNodeKind = AstNode['kind'];

export type ComparisonOp =
  | '=='
  | '!='
  | '>'
  | '>='
  | '<'
  | '<='
  | 'in'
  | '!in'
  | '+'
  | '-'
  | 'cat'
  | 'coalesce';

export const COMPARISON_OPS: readonly ComparisonOp[] = [
  '==',
  '!=',
  '>',
  '>=',
  '<',
  '<=',
  'in',
  '!in',
] as const;

/** 算术 / 字符串拼接操作符（与 ComparisonOp 联合，作为 OpNode.op 完整集） */
export const OP_ALL: readonly ComparisonOp[] = [
  ...COMPARISON_OPS,
  '+',
  '-',
  'cat',
  'coalesce',
] as const;

export const LOGICAL_OPS: readonly string[] = ['and', 'or', 'not'] as const;

/** 算术 / 字符串拼接操作符（保留白名单以便后续扩展） */
export const ARITHMETIC_OPS: readonly string[] = ['+', '-', 'cat', 'coalesce'] as const;

/** 白名单函数名集合（与 expr.json 完全一致） */
export const WHITELISTED_FUNCTIONS: readonly string[] = [
  'has_allergy',
  'in_history',
  'creatinine_clearance',
  'is_liver_compromised',
  'is_pregnant',
  'within_trimester',
  'within_age_range',
  'within_department',
  'is_restricted_drug',
  'dose_within_period',
] as const;

/** 上下文提供的数据源（typecheck 校验变量引用必须落入这 4 类） */
export type CtxSource = 'drug' | 'dose' | 'department' | 'patient' | 'order';

/** 上下文 schema 描述：每个顶层 source 含若干可访问字段 */
export type CtxSchema = {
  readonly sources: ReadonlyArray<{
    readonly name: CtxSource;
    readonly fields: ReadonlyArray<{
      readonly path: string;
      readonly type: DslType;
    }>;
  }>;
};

/** typecheck 上下文：包含 ctx schema + 函数签名表（来自 function_whitelist.json） */
export interface TypecheckContext {
  readonly ctxSchema: CtxSchema;
  readonly functions: ReadonlyArray<FunctionSignature>;
}

/** 函数签名（来自 function_whitelist.json） */
export interface FunctionSignature {
  readonly name: string;
  readonly params: ReadonlyArray<{
    readonly name: string;
    readonly type: DslType;
    readonly required: boolean;
  }>;
  readonly returns: DslType;
  readonly sideEffects?: 'none' | 'read_kb' | 'read_patient_ctx';
  readonly description?: string;
}

/**
 * 默认 ctx schema：覆盖 task 5/6 数据契约定义的全部变量路径。
 * 与 patient_attr / drug / dose / department / order 字段一一对应。
 */
export const DEFAULT_CTX_SCHEMA: CtxSchema = {
  sources: [
    {
      name: 'drug',
      fields: [
        { path: 'drug.code', type: 'string' },
        { path: 'drug.category', type: 'string' },
        { path: 'drug.severity', type: 'string' },
        { path: 'drug.atc', type: 'string' },
      ],
    },
    {
      name: 'dose',
      fields: [
        { path: 'dose.value', type: 'number' },
        { path: 'dose.unit', type: 'string' },
        { path: 'dose.per', type: 'string' },
      ],
    },
    {
      name: 'department',
      fields: [
        { path: 'department.code', type: 'string' },
        { path: 'department.level', type: 'string' },
        { path: 'department.insurance_level', type: 'string' },
      ],
    },
    {
      name: 'patient',
      fields: [
        { path: 'patient.age', type: 'number' },
        { path: 'patient.weight_kg', type: 'number' },
        { path: 'patient.renal_function', type: 'string' },
        { path: 'patient.hepatic_function', type: 'string' },
        { path: 'patient.pregnancy', type: 'boolean' },
        { path: 'patient.trimester', type: 'integer' },
        { path: 'patient.serum_creatinine_mg_dl', type: 'number' },
      ],
    },
    {
      name: 'order',
      fields: [
        { path: 'order.route', type: 'string' },
        { path: 'order.frequency_per_day', type: 'number' },
        { path: 'order.payer', type: 'string' },
        { path: 'order.encounter_type', type: 'string' },
      ],
    },
  ],
};

/** 共享路径前缀 → ctx source 名称映射（供 typecheck 用） */
export const VAR_PATH_PREFIX_TO_SOURCE: ReadonlyArray<{ prefix: string; source: CtxSource }> = [
  { prefix: 'drug.', source: 'drug' },
  { prefix: 'drug', source: 'drug' },
  { prefix: 'dose.', source: 'dose' },
  { prefix: 'dose', source: 'dose' },
  { prefix: 'department.', source: 'department' },
  { prefix: 'department', source: 'department' },
  { prefix: 'patient.', source: 'patient' },
  { prefix: 'patient', source: 'patient' },
  { prefix: 'order.', source: 'order' },
  { prefix: 'order', source: 'order' },
];

/** Visitor 接口：typecheck / evaluate 实现一组 visit 方法 */
export interface AstVisitor<R> {
  visitLiteral(node: LiteralNode): R;
  visitVariable(node: VariableNode): R;
  visitCall(node: CallNode): R;
  visitOp(node: OpNode): R;
  visitAnd(node: AndNode): R;
  visitOr(node: OrNode): R;
  visitNot(node: NotNode): R;
}

/** 通用 walk：遍历完整 AST 调用对应 visit 方法 */
export function walk<R>(node: AstNode, visitor: AstVisitor<R>): R {
  switch (node.kind) {
    case 'literal':
      return visitor.visitLiteral(node);
    case 'var':
      return visitor.visitVariable(node);
    case 'call':
      for (const arg of node.args) walk(arg, visitor);
      return visitor.visitCall(node);
    case 'op':
      walk(node.left, visitor);
      walk(node.right, visitor);
      return visitor.visitOp(node);
    case 'and':
      for (const c of node.children) walk(c, visitor);
      return visitor.visitAnd(node);
    case 'or':
      for (const c of node.children) walk(c, visitor);
      return visitor.visitOr(node);
    case 'not':
      walk(node.child, visitor);
      return visitor.visitNot(node);
  }
}

/** 取节点 kind 字面量（用于错误信息） */
export function describeNode(node: AstNode): string {
  return `${node.kind}${node.path && node.path !== '/' ? `@${node.path}` : ''}`;
}

/** 字面量节点类型推导 */
export function literalType(value: LiteralValue): DslType {
  if (value === null) return 'null';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') {
    return Number.isInteger(value) ? 'integer' : 'number';
  }
  if (Array.isArray(value)) {
    const allNum = value.every((v) => typeof v === 'number');
    return 'array';
  }
  return 'null';
}
