/**
 * Happy-path fixtures
 *
 * 用途：
 *  - 覆盖 parse + typecheck + evaluate 的"标准通过"路径
 *  - 反映真实临床药师规则场景（抗菌药 / 剂量上限 / 特殊人群 / 配伍禁忌）
 *  - 评估时全部预期输出 boolean（或在聚合场景下输出 boolean）
 */

export interface HappyFixture {
  readonly id: string;
  readonly description: string;
  /** raw JSONLogic-like input */
  readonly expr: unknown;
  /** 期望 evaluate 结果 */
  readonly expectedResult: boolean;
  /** 评估用 ctx（运行时使用） */
  readonly ctx: Record<string, unknown>;
}

export const happyFixtures: HappyFixture[] = [
  {
    id: 'h1-antibiotic-and-allergy',
    description: '对青霉素过敏患者，禁用阿莫西林（剂量>0）→ 应 block',
    expr: {
      and: [
        { call: 'has_allergy', args: [{ var: 'drug.atc' }] },
        { '==': [{ var: 'drug.atc' }, 'J01CA04'] },
        { '>': [{ var: 'dose.value' }, 0] },
      ],
    },
    expectedResult: true,
    ctx: {
      drug: { code: 'AMOX-500', atc: 'J01CA04' },
      dose: { value: 500, unit: 'mg', per: 'dose' },
      patient: { allergy: ['J01CA04'], age: 35, weight_kg: 70 },
    },
  },
  {
    id: 'h2-renal-dose-limit',
    description: '肾功不全（eGFR<30）且剂量>500mg/d → 应 block',
    expr: {
      and: [
        { '<': [{ call: 'creatinine_clearance', args: [] }, 30] },
        { '>': [{ var: 'dose.value' }, 500] },
      ],
    },
    expectedResult: true,
    ctx: {
      dose: { value: 750, unit: 'mg', per: 'day' },
      patient: { age: 70, weight_kg: 60, serum_creatinine_mg_dl: 2.4, renal_function: 'severe' },
    },
  },
  {
    id: 'h3-pregnancy-teratogenic',
    description: '孕妇（孕中期）禁用利巴韦林 → 应 block',
    expr: {
      and: [{ call: 'is_pregnant', args: [] }, { '==': [{ var: 'drug.atc' }, 'J05AB01'] }],
    },
    expectedResult: true,
    ctx: {
      drug: { code: 'RIBA-200', atc: 'J05AB01' },
      patient: { pregnancy: true, trimester: 2, age: 30 },
    },
  },
  {
    id: 'h4-department-restricted',
    description: '某医保限用药品（限三级医院）在一级医院 → 应 warn（不强制 block，但提示）',
    expr: {
      and: [
        { call: 'is_restricted_drug', args: ['HIGHEND-001', 'self-pay', 'hospital_level'] },
        { 'in': [{ var: 'department.level' }, ['1', '2']] },
      ],
    },
    expectedResult: true,
    ctx: {
      drug: { code: 'HIGHEND-001' },
      department: { code: 'CLINIC-01', level: '1' },
    },
  },
  {
    id: 'h5-dose-period',
    description: '单次剂量超期上限（> 100mg/dose）→ 应 block',
    expr: { call: 'dose_within_period', args: [{ var: 'dose.value' }, 100] },
    expectedResult: false, // dose 200 > 100 → "within_period" returns false
    ctx: {
      dose: { value: 200, unit: 'mg', per: 'dose' },
    },
  },
  {
    id: 'h6-pediatric-range',
    description: '不在儿童年龄段（4-12 岁）→ 应返回 false（非儿童场景不拦截）',
    expr: { call: 'within_age_range', args: [4, 12] },
    expectedResult: false, // age=30 不在 4..12
    ctx: { patient: { age: 30, weight_kg: 65 } },
  },
  {
    id: 'h7-or-negative-control',
    description: '多条件取 OR，无一为真 → 应返回 false（视为非命中规则）',
    expr: {
      or: [
        { '==': [{ var: 'drug.atc' }, 'J01CA04'] },
        { '==': [{ var: 'drug.atc' }, 'J05AB01'] },
      ],
    },
    expectedResult: false,
    ctx: { drug: { atc: 'N02BE01' } },
  },
];

/** fixture id → HappyFixture */
export function findHappy(id: string): HappyFixture | undefined {
  return happyFixtures.find((f) => f.id === id);
}
