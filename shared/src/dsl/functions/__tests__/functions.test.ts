/**
 * rx-policy-station · shared · DSL 白名单函数单测（task 8 + task 19）
 *
 * 覆盖 10 个白名单函数的 happy / 边界 / 异常三档。
 * - has_allergy：精确匹配 + ATC 分类前缀匹配 + 缺字段
 * - in_history：精确匹配 + 缺字段
 * - is_pregnant：boolean 严格判定
 * - within_department：精确匹配
 * - within_age_range：区间 + 边界 + lo>hi
 * - creatinine_clearance：Cockcroft-Gault 数值 + 性别系数 + 缺字段 + CKD 分期
 * - is_liver_compromised：Child-Pugh A/B/C 判定
 * - within_trimester：1/2/3 妊娠期判定
 * - is_restricted_drug：医保限用（限级/限病种/限医院级别/不限）
 * - dose_within_period：ctx.dose.value ≤ period_value 判定
 */
import { afterEach, describe, expect, it } from 'vitest';

import { has_allergy } from '../has_allergy';
import { in_history } from '../in_history';
import { is_pregnant } from '../is_pregnant';
import { within_department } from '../within_department';
import { within_age_range } from '../within_age_range';
import {
  creatinine_clearance,
  ckdStageFromCrCl,
  isRenalCompromised,
} from '../creatinine_clearance';
import { is_liver_compromised } from '../is_liver_compromised';
import { within_trimester } from '../within_trimester';
import {
  is_restricted_drug,
  setRestrictedDrugRegistry,
  clearRestrictedDrugRegistry,
  RESTRICTION_TYPES,
} from '../is_restricted_drug';
import { dose_within_period } from '../dose_within_period';
import type { EvalContext } from '../../parser/evaluate';

const ctx = (...overrides: Partial<EvalContext>[]): EvalContext => {
  const base: EvalContext = { drug: null, dose: null, department: null, patient: null, order: null };
  return Object.assign(base, ...overrides);
};

describe('has_allergy', () => {
  it('精确匹配：drug_code 命中 → true', () => {
    const c = ctx({
      drug: { atc: 'J01CA04' },
      patient: { allergy: [{ drug_code: 'AMOX_500', atc_prefix: 'J01C' }] },
    });
    expect(has_allergy(c, ['AMOX_500'])).toBe(true);
  });

  it('ATC 分类前缀匹配：drug.atc 命中 allergy.atc_prefix → true', () => {
    const c = ctx({
      drug: { atc: 'J01CA04' },
      patient: { allergy: [{ atc_prefix: 'J01C' }] },
    });
    expect(has_allergy(c, ['CEF_OTHER'])).toBe(true);
  });

  it('无匹配：精确 + 分类都不命中 → false', () => {
    const c = ctx({
      drug: { atc: 'N02BE01' },
      patient: { allergy: [{ drug_code: 'AMOX_500' }] },
    });
    expect(has_allergy(c, ['PARA_500'])).toBe(false);
  });

  it('allergy 数组为空 → false', () => {
    const c = ctx({ patient: { allergy: [] } });
    expect(has_allergy(c, ['AMOX_500'])).toBe(false);
  });

  it('patient 缺字段 → false（无过敏信息视为无过敏）', () => {
    expect(has_allergy(ctx(), ['AMOX_500'])).toBe(false);
  });

  it('参数非法（非 string）→ 抛错', () => {
    expect(() => has_allergy(ctx(), [123 as unknown as string])).toThrow(/drug_code/);
  });

  it('drug.atc 缺失时分类匹配不命中', () => {
    const c = ctx({ patient: { allergy: [{ atc_prefix: 'J01C' }] } });
    expect(has_allergy(c, ['AMOX_500'])).toBe(false);
  });

  it('task 19 增强：ATC 前缀多字符匹配（如 J01C 匹配 J01CA04）', () => {
    const c = ctx({
      drug: { atc: 'J01CA04' },
      patient: { allergy: [{ atc_prefix: 'J01CA' }] },
    });
    expect(has_allergy(c, ['AMOX_500'])).toBe(true);
  });
});

describe('in_history', () => {
  it('history 命中 → true', () => {
    const c = ctx({ patient: { history: [{ code: 'E11.9' }, { code: 'K74.6' }] } });
    expect(in_history(c, ['E11.9'])).toBe(true);
  });

  it('history 未命中 → false', () => {
    const c = ctx({ patient: { history: [{ code: 'E11.9' }] } });
    expect(in_history(c, ['I10'])).toBe(false);
  });

  it('history 为空 → false', () => {
    const c = ctx({ patient: { history: [] } });
    expect(in_history(c, ['E11.9'])).toBe(false);
  });

  it('patient 缺字段 → false', () => {
    expect(in_history(ctx(), ['E11.9'])).toBe(false);
  });
});

describe('is_pregnant', () => {
  it('pregnancy=true → true', () => {
    expect(is_pregnant(ctx({ patient: { pregnancy: true } }), [])).toBe(true);
  });

  it('pregnancy=false → false', () => {
    expect(is_pregnant(ctx({ patient: { pregnancy: false } }), [])).toBe(false);
  });

  it('pregnancy 缺字段 → false', () => {
    expect(is_pregnant(ctx(), [])).toBe(false);
  });
});

describe('within_department', () => {
  it('科室编码匹配 → true', () => {
    const c = ctx({ department: { code: 'ICU' } });
    expect(within_department(c, ['ICU'])).toBe(true);
  });

  it('科室编码不匹配 → false', () => {
    const c = ctx({ department: { code: 'ICU' } });
    expect(within_department(c, ['INTERNAL'])).toBe(false);
  });

  it('department 缺字段 → false', () => {
    expect(within_department(ctx(), ['ICU'])).toBe(false);
  });
});

describe('within_age_range', () => {
  it('age 在区间内 → true', () => {
    const c = ctx({ patient: { age: 35 } });
    expect(within_age_range(c, [18, 60])).toBe(true);
  });

  it('age == lo（边界）→ true', () => {
    const c = ctx({ patient: { age: 18 } });
    expect(within_age_range(c, [18, 60])).toBe(true);
  });

  it('age == hi（边界）→ true', () => {
    const c = ctx({ patient: { age: 60 } });
    expect(within_age_range(c, [18, 60])).toBe(true);
  });

  it('age 超出区间 → false', () => {
    const c = ctx({ patient: { age: 70 } });
    expect(within_age_range(c, [18, 60])).toBe(false);
  });

  it('lo > hi → false（区间无意义）', () => {
    const c = ctx({ patient: { age: 30 } });
    expect(within_age_range(c, [60, 18])).toBe(false);
  });

  it('age 缺字段 → false', () => {
    expect(within_age_range(ctx(), [0, 100])).toBe(false);
  });

  it('参数非 number → 抛错', () => {
    expect(() => within_age_range(ctx(), ['a' as unknown as number, 60])).toThrow(/numbers/);
  });
});

describe('creatinine_clearance', () => {
  it('男性正常：60 岁 70kg 1.0mg/dl → 约 77.78', () => {
    const c = ctx({
      patient: { age: 60, weight_kg: 70, serum_creatinine_mg_dl: 1.0 },
    });
    expect(creatinine_clearance(c, [])).toBeCloseTo(77.78, 2);
  });

  it('女性：50 岁 60kg 1.0mg/dl → 约 63.75', () => {
    const c = ctx({
      patient: {
        age: 50,
        weight_kg: 60,
        serum_creatinine_mg_dl: 1.0,
        sex: 'female',
      },
    });
    expect(creatinine_clearance(c, [])).toBeCloseTo(63.75, 2);
  });

  it('缺 weight → 抛错', () => {
    const c = ctx({ patient: { age: 60, serum_creatinine_mg_dl: 1.0 } });
    expect(() => creatinine_clearance(c, [])).toThrow(/weight/);
  });

  it('缺 age → 抛错', () => {
    const c = ctx({ patient: { weight_kg: 70, serum_creatinine_mg_dl: 1.0 } });
    expect(() => creatinine_clearance(c, [])).toThrow(/age/);
  });

  it('serum_creatinine = 0 → 抛错（除零）', () => {
    const c = ctx({ patient: { age: 60, weight_kg: 70, serum_creatinine_mg_dl: 0 } });
    expect(() => creatinine_clearance(c, [])).toThrow(/creatinine/);
  });

  it('patient 缺字段 → 抛错', () => {
    expect(() => creatinine_clearance(ctx(), [])).toThrow(/patient/);
  });

  it('ckdStageFromCrCl：A/B/C 边界', () => {
    expect(ckdStageFromCrCl(95)).toBe('A');
    expect(ckdStageFromCrCl(90)).toBe('A');
    expect(ckdStageFromCrCl(89.9)).toBe('B');
    expect(ckdStageFromCrCl(60)).toBe('B');
    expect(ckdStageFromCrCl(59.9)).toBe('C');
    expect(ckdStageFromCrCl(10)).toBe('C');
  });

  it('task 19 增强：isRenalCompromised 判定最低分期', () => {
    // CrCl=95 → A；>=B 需 B 期以上 → false
    expect(isRenalCompromised(95, 'B')).toBe(false);
    // CrCl=85 → B；>=B → true
    expect(isRenalCompromised(85, 'B')).toBe(true);
    // CrCl=85 → B；>=A → true
    expect(isRenalCompromised(85, 'A')).toBe(true);
    // CrCl=50 → C；>=C → true
    expect(isRenalCompromised(50, 'C')).toBe(true);
    // CrCl=50 → C；>=B → true
    expect(isRenalCompromised(50, 'B')).toBe(true);
  });

  it('task 19 增强：isRenalCompromised 异常值容错', () => {
    expect(isRenalCompromised(NaN, 'B')).toBe(false);
    expect(isRenalCompromised(-1, 'B')).toBe(false);
  });
});

describe('is_liver_compromised', () => {
  it('Child-Pugh A → false（正常）', () => {
    expect(is_liver_compromised(ctx({ patient: { hepatic_function: 'A' } }), [])).toBe(false);
  });

  it('Child-Pugh B → true（轻/中度受损）', () => {
    expect(is_liver_compromised(ctx({ patient: { hepatic_function: 'B' } }), [])).toBe(true);
  });

  it('Child-Pugh C → true（重度受损）', () => {
    expect(is_liver_compromised(ctx({ patient: { hepatic_function: 'C' } }), [])).toBe(true);
  });

  it('hepatic_function 缺字段 → false', () => {
    expect(is_liver_compromised(ctx({ patient: {} }), [])).toBe(false);
  });

  it('patient 缺字段 → false', () => {
    expect(is_liver_compromised(ctx(), [])).toBe(false);
  });

  it('非 A/B/C 值 → false（信息不全视为无问题）', () => {
    expect(is_liver_compromised(ctx({ patient: { hepatic_function: 'X' } }), [])).toBe(false);
    expect(is_liver_compromised(ctx({ patient: { hepatic_function: 'B级' } }), [])).toBe(false);
  });
});

describe('within_trimester', () => {
  it('早孕期（trimester=1）+ pregnancy=true → true', () => {
    const c = ctx({ patient: { pregnancy: true, trimester: 1 } });
    expect(within_trimester(c, [1])).toBe(true);
  });

  it('中孕期（trimester=2）+ pregnancy=true → true', () => {
    const c = ctx({ patient: { pregnancy: true, trimester: 2 } });
    expect(within_trimester(c, [2])).toBe(true);
  });

  it('晚孕期（trimester=3）+ pregnancy=true → true', () => {
    const c = ctx({ patient: { pregnancy: true, trimester: 3 } });
    expect(within_trimester(c, [3])).toBe(true);
  });

  it('trimester 不匹配 → false', () => {
    const c = ctx({ patient: { pregnancy: true, trimester: 2 } });
    expect(within_trimester(c, [1])).toBe(false);
  });

  it('pregnancy=false → false（前置：必须先妊娠）', () => {
    const c = ctx({ patient: { pregnancy: false, trimester: 1 } });
    expect(within_trimester(c, [1])).toBe(false);
  });

  it('patient 缺字段 → false', () => {
    expect(within_trimester(ctx(), [1])).toBe(false);
  });

  it('参数非法（非 1/2/3）→ 抛错', () => {
    const c = ctx({ patient: { pregnancy: true, trimester: 2 } });
    expect(() => within_trimester(c, [4])).toThrow(/trimester/);
    expect(() => within_trimester(c, [0])).toThrow(/trimester/);
    expect(() => within_trimester(c, ['2' as unknown as number])).toThrow(/trimester/);
  });
});

describe('is_restricted_drug', () => {
  afterEach(() => {
    clearRestrictedDrugRegistry();
  });

  it('注册表为空 → false（无信息视为无限制）', () => {
    expect(is_restricted_drug(ctx(), ['D001', '二级以上医院', '限级'])).toBe(false);
  });

  it('限级：drug.type=限级 + payer 匹配 level → true', () => {
    setRestrictedDrugRegistry([
      { drug_code: 'D001', payer_restriction: { type: '限级', level: '二级以上医院', notes: '限住院使用' } },
    ]);
    expect(is_restricted_drug(ctx(), ['D001', '二级以上医院', '限级'])).toBe(true);
  });

  it('限级：drug.type=限级 + payer 不匹配 → false', () => {
    setRestrictedDrugRegistry([
      { drug_code: 'D001', payer_restriction: { type: '限级', level: '二级以上医院', notes: null } },
    ]);
    expect(is_restricted_drug(ctx(), ['D001', '一级医院', '限级'])).toBe(false);
  });

  it('限病种：drug.type=限病种 + payer 匹配 notes → true', () => {
    setRestrictedDrugRegistry([
      { drug_code: 'D007', payer_restriction: { type: '限病种', level: null, notes: '限退热/镇痛适应症' } },
    ]);
    expect(is_restricted_drug(ctx(), ['D007', '限退热/镇痛适应症', '限病种'])).toBe(true);
  });

  it('限医院级别：drug.type=限医院级别 + payer 匹配 level → true', () => {
    setRestrictedDrugRegistry([
      { drug_code: 'D009', payer_restriction: { type: '限医院级别', level: '三级医院', notes: '限肿瘤专科使用' } },
    ]);
    expect(is_restricted_drug(ctx(), ['D009', '三级医院', '限医院级别'])).toBe(true);
  });

  it('不限 → false', () => {
    setRestrictedDrugRegistry([
      { drug_code: 'D005', payer_restriction: { type: '不限', level: null, notes: null } },
    ]);
    expect(is_restricted_drug(ctx(), ['D005', '二级以上医院', '不限'])).toBe(false);
  });

  it('drug 未注册 → false', () => {
    setRestrictedDrugRegistry([
      { drug_code: 'D001', payer_restriction: { type: '限级', level: '二级以上医院', notes: null } },
    ]);
    expect(is_restricted_drug(ctx(), ['D999', '二级以上医院', '限级'])).toBe(false);
  });

  it('type 不匹配 → false（drug 是限级，查询限病种）', () => {
    setRestrictedDrugRegistry([
      { drug_code: 'D001', payer_restriction: { type: '限级', level: '二级以上医院', notes: null } },
    ]);
    expect(is_restricted_drug(ctx(), ['D001', '限退热/镇痛适应症', '限病种'])).toBe(false);
  });

  it('drug 未注册 + restriction_type=不限 → false', () => {
    expect(is_restricted_drug(ctx(), ['D001', '二级以上医院', '不限'])).toBe(false);
  });

  it('参数非法 → 抛错', () => {
    expect(() => is_restricted_drug(ctx(), [123 as unknown as string, 'X', '限级'])).toThrow(/drug_code/);
    expect(() => is_restricted_drug(ctx(), ['D001', '', '限级'])).toThrow(/payer/);
    expect(() => is_restricted_drug(ctx(), ['D001', 'X', '限病种乱填'])).toThrow(/restriction_type/);
  });

  it('RESTRICTION_TYPES 完整性：4 个枚举值', () => {
    expect(RESTRICTION_TYPES).toEqual(['限级', '限病种', '限医院级别', '不限']);
  });

  it('level=null 视为「无附加限制」→ payer 任意值都返回 true', () => {
    setRestrictedDrugRegistry([
      { drug_code: 'D001', payer_restriction: { type: '限级', level: null, notes: null } },
    ]);
    expect(is_restricted_drug(ctx(), ['D001', '任意字符串', '限级'])).toBe(true);
  });
});

describe('dose_within_period', () => {
  it('ctx.dose.value ≤ period_value → true', () => {
    const c = ctx({ dose: { value: 4 } });
    expect(dose_within_period(c, [0, 9])).toBe(true);
  });

  it('ctx.dose.value > period_value → false（超量）', () => {
    const c = ctx({ dose: { value: 10 } });
    expect(dose_within_period(c, [0, 9])).toBe(false);
  });

  it('ctx.dose.value == period_value → true（边界）', () => {
    const c = ctx({ dose: { value: 9 } });
    expect(dose_within_period(c, [0, 9])).toBe(true);
  });

  it('ctx.dose 缺字段 → false', () => {
    expect(dose_within_period(ctx(), [0, 9])).toBe(false);
  });

  it('ctx.dose.value 非 number → false', () => {
    const c = ctx({ dose: { value: '4' as unknown as number } });
    expect(dose_within_period(c, [0, 9])).toBe(false);
  });

  it('参数非 number → 抛错', () => {
    expect(() => dose_within_period(ctx(), ['a' as unknown as number, 9])).toThrow(/numbers/);
    expect(() => dose_within_period(ctx(), [0, 'b' as unknown as number])).toThrow(/numbers/);
  });

  it('负数阈值 → 抛错', () => {
    expect(() => dose_within_period(ctx(), [-1, 9])).toThrow(/non-negative/);
    expect(() => dose_within_period(ctx(), [0, -1])).toThrow(/non-negative/);
  });
});
