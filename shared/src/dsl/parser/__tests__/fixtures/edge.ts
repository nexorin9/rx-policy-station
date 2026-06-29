/**
 * Edge fixtures
 *
 * 6+ 边界用例：
 *  1. empty-rule（空对象 → 解析拒绝 DSL_PARSE_EMPTY_OBJECT）
 *  2. cycle/duplicate-keys（同级多 key → DSL_PARSE_MULTI_KEY）
 *  3. type-mismatch（== 两侧 string vs number → DSL_TYPE_MISMATCH）
 *  4. unauthorized-func（call 白名单外函数 → DSL_PARSE_CALL_NOT_WHITELISTED）
 *  5. unknown-drug（变量引用 ctx 中未声明字段 → DSL_UNKNOWN_VARIABLE）
 *  6. kb-version-mismatch（前置：故意让 typecheck 通过但运行时函数签名不一致 → evaluate 抛错）
 *  7. null-in-arith（算术 / 比较缺失字段 → 评估期 EvalError）
 */

export interface EdgeFixture {
  readonly id: string;
  readonly description: string;
  readonly expr: unknown;
  readonly expectedCodes: ReadonlyArray<string>;
  /** whether typecheck should pass (true) or report errors (false) */
  readonly typecheckPass: boolean;
  /** optional ctx for evaluate test */
  readonly ctx?: Record<string, unknown>;
}

export const edgeFixtures: EdgeFixture[] = [
  {
    id: 'e1-empty-rule',
    description: '空对象无 key → 解析拒绝',
    expr: {},
    expectedCodes: ['DSL_PARSE_EMPTY_OBJECT'],
    typecheckPass: false,
  },
  {
    id: 'e2-multi-top-keys',
    description: '顶层多 key（JSONLogic 不允许多顶层 key）→ 解析拒绝',
    expr: { '==': [1, 1], '!=': [2, 2] },
    expectedCodes: ['DSL_PARSE_MULTI_KEY'],
    typecheckPass: false,
  },
  {
    id: 'e3-type-mismatch',
    description: '== 两侧 string vs number → typecheck 拒绝（DSL_TYPE_MISMATCH）',
    expr: { '==': [{ var: 'drug.code' }, 123] },
    expectedCodes: ['DSL_TYPE_MISMATCH'],
    typecheckPass: false,
    ctx: { drug: { code: 'AMOX-500' } },
  },
  {
    id: 'e4-unauthorized-function',
    description: 'call 白名单外函数（fake_eval）→ 解析拒绝（DSL_PARSE_CALL_NOT_WHITELISTED）',
    expr: { call: 'fake_eval', args: ['1+1'] },
    expectedCodes: ['DSL_PARSE_CALL_NOT_WHITELISTED'],
    typecheckPass: false,
  },
  {
    id: 'e5-unknown-drug',
    description: 'ctx 中未声明的字段 drug.foobar → typecheck 拒绝（DSL_UNKNOWN_VARIABLE）',
    expr: { '==': [{ var: 'drug.foobar' }, 'x'] },
    expectedCodes: ['DSL_UNKNOWN_VARIABLE'],
    typecheckPass: false,
    ctx: { drug: { code: 'AMOX-500' } },
  },
  {
    id: 'e6-kb-version-mismatch',
    description: 'call 已知函数在 ctx 中声明（白名单含 is_pregnant），但注册表未注册 → evaluate 抛错',
    expr: { call: 'is_pregnant', args: [] },
    expectedCodes: ['DSL_EVAL_CALL_NOT_REGISTERED'],
    typecheckPass: true, // typecheck 通过（白名单含 is_pregnant）
    ctx: { patient: { pregnancy: true } },
  },
  {
    id: 'e7-null-in-arith',
    description: '比较运算右侧 ctx 字段缺失 → 评估期返回 false（不抛）',
    expr: { '>': [{ var: 'dose.value' }, 0] },
    expectedCodes: [], // evaluate 返回 false
    typecheckPass: true,
    ctx: { dose: {} }, // dose.value undefined
  },
  {
    id: 'e8-nested-and-not-bool',
    description: 'and 内含 boolean 之外的子节点 → typecheck 拒绝（DSL_LOGICAL_NON_BOOLEAN）',
    expr: { and: [{ '==': [1, 1] }, { '+': [2, 3] }] },
    expectedCodes: ['DSL_LOGICAL_NON_BOOLEAN'],
    typecheckPass: false,
  },
  {
    id: 'e9-in-non-array-right',
    description: 'in 右侧非 array → typecheck 拒绝（DSL_TYPE_MISMATCH）',
    expr: { in: [{ var: 'drug.atc' }, 'J01CA04'] },
    expectedCodes: ['DSL_TYPE_MISMATCH'],
    typecheckPass: false,
    ctx: { drug: { atc: 'J01CA04' } },
  },
];

export function findEdge(id: string): EdgeFixture | undefined {
  return edgeFixtures.find((f) => f.id === id);
}
