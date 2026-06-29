/**
 * Edge fixtures (task 17 · 深度 unify)
 *
 * 6+ 边界用例，覆盖 task 17 列举的所有违规场景：
 *   1. empty-rule：根节点字面量 false/0/''/null → DSL_UNIFY_FAILURE
 *   2. cycle-ref：var 重复 > 8 次 → DSL_CYCLE_REF
 *   3. type-mismatch：== 两侧 string vs number → DSL_TYPE_MISMATCH（task 7 既有用例）
 *   4. func-unauthorized：call 白名单外函数 → DSL_PARSE_CALL_NOT_WHITELISTED（task 7）
 *   5. unknown-drug：变量引用 ctx 中未声明字段 → DSL_UNKNOWN_VARIABLE
 *   6. kb-version-mismatch：占位 - 验证 typecheck 接受但 evaluate 抛错（task 7 既有用例）
 *   7. null-in-arith：+ null literal → DSL_PARSE_NULL_OR_UNDEFINED（解析期捕获）
 *   8. dose-unit-mismatch：+/- 两侧字面量单位不同 → DSL_DOSE_UNIT_MISMATCH（task 17 新增）
 *   9. nested-and-not-bool：and 子节点非 boolean → DSL_LOGICAL_NON_BOOLEAN
 *  10. in-non-array-right：in 右侧非 array → DSL_TYPE_MISMATCH
 *
 * 字段：
 *   - expectedCodes：期望出现的错误码（≥1 即可；可能出现在 parse 或 typecheck 阶段）
 *   - typecheckPass：true=期望通过，false=期望拒绝
 *   - 兼容 task 7 既有 EdgeFixture 形态
 */

export interface EdgeFixture {
  readonly id: string;
  readonly description: string;
  readonly expr: unknown;
  readonly expectedCodes: ReadonlyArray<string>;
  readonly typecheckPass: boolean;
  readonly ctx?: Record<string, unknown>;
}

export const edgeFixtures: EdgeFixture[] = [
  {
    id: 'e1-empty-rule',
    description: '空对象无 key → 解析拒绝（task 7 既有）',
    expr: {},
    expectedCodes: ['DSL_PARSE_EMPTY_OBJECT'],
    typecheckPass: false,
  },
  {
    id: 'e2-cycle-ref',
    description: '同一变量在表达式中出现 > 8 次 → DSL_CYCLE_REF（5 个 == × 2 var/个 = 10 > 8）',
    expr: buildRepeatedVarExpr('drug.code', 5),
    expectedCodes: ['DSL_CYCLE_REF'],
    typecheckPass: false,
  },
  {
    id: 'e3-type-mismatch',
    description: '== 两侧 string vs number → DSL_TYPE_MISMATCH（task 7 既有）',
    expr: { '==': [{ var: 'drug.code' }, 123] },
    expectedCodes: ['DSL_TYPE_MISMATCH'],
    typecheckPass: false,
    ctx: { drug: { code: 'AMOX-500' } },
  },
  {
    id: 'e4-func-unauthorized',
    description: 'call 白名单外函数（fake_eval）→ DSL_PARSE_CALL_NOT_WHITELISTED（task 7 既有）',
    expr: { call: 'fake_eval', args: ['1+1'] },
    expectedCodes: ['DSL_PARSE_CALL_NOT_WHITELISTED'],
    typecheckPass: false,
  },
  {
    id: 'e5-unknown-drug',
    description: 'ctx 中未声明的字段 drug.foobar → DSL_UNKNOWN_VARIABLE（task 7 既有）',
    expr: { '==': [{ var: 'drug.foobar' }, 'x'] },
    expectedCodes: ['DSL_UNKNOWN_VARIABLE'],
    typecheckPass: false,
    ctx: { drug: { code: 'AMOX-500' } },
  },
  {
    id: 'e6-kb-version-mismatch',
    description: 'call 已知函数（白名单含 is_pregnant），但注册表未注册 → evaluate 抛错（task 7 既有）',
    expr: { call: 'is_pregnant', args: [] },
    expectedCodes: ['DSL_EVAL_CALL_NOT_REGISTERED'],
    typecheckPass: true,
    ctx: { patient: { pregnancy: true } },
  },
  {
    id: 'e7-empty-rule-body',
    description: '根节点是字面量 false → DSL_UNIFY_FAILURE（task 17 新增）',
    expr: false,
    expectedCodes: ['DSL_UNIFY_FAILURE'],
    typecheckPass: false,
  },
  {
    id: 'e8-null-in-arith',
    description: '+ 包含 null literal → 解析期拒绝（DSL_PARSE_NULL_OR_UNDEFINED）',
    expr: { '+': [null, 1] },
    expectedCodes: ['DSL_PARSE_NULL_OR_UNDEFINED'],
    typecheckPass: false,
  },
  {
    id: 'e9-dose-unit-mismatch',
    description: '算术操作两侧字面量单位不同（mg vs ml）→ DSL_DOSE_UNIT_MISMATCH（task 17 新增）',
    expr: { '+': ['mg', 'ml'] },
    expectedCodes: ['DSL_DOSE_UNIT_MISMATCH'],
    typecheckPass: false,
  },
  {
    id: 'e10-in-non-array-right',
    description: 'in 右侧非 array → DSL_TYPE_MISMATCH（task 7 既有）',
    expr: { in: [{ var: 'drug.atc' }, 'J01CA04'] },
    expectedCodes: ['DSL_TYPE_MISMATCH'],
    typecheckPass: false,
    ctx: { drug: { atc: 'J01CA04' } },
  },
  {
    id: 'e11-and-with-non-bool',
    description: 'and 内含 boolean 之外的子节点 → DSL_LOGICAL_NON_BOOLEAN（task 7 既有）',
    expr: { and: [{ '==': [1, 1] }, { '+': [2, 3] }] },
    expectedCodes: ['DSL_LOGICAL_NON_BOOLEAN'],
    typecheckPass: false,
  },
];

/**
 * 构造重复 var 引用的表达式：每个 and 子节点有 2 个 var 引用
 * n 个子节点 → 2n 个 var 引用
 * 5 个子节点 = 10 引用 > 8 阈值 → 触发 DSL_CYCLE_REF
 */
function buildRepeatedVarExpr(varName: string, n: number): unknown {
  const children: unknown[] = [];
  for (let i = 0; i < n; i++) {
    children.push({ '==': [{ var: varName }, { var: varName }] });
  }
  return { and: children };
}

export function findEdge(id: string): EdgeFixture | undefined {
  return edgeFixtures.find((f) => f.id === id);
}
