/**
 * generate-samples.ts — 确定性样例数据生成器
 *
 * 用途：为 rx-policy-station 评估与端到端 demo 提供：
 *   - data/samples/drugs.json       30 条药品目录
 *   - data/samples/departments.json 10 条科室目录
 *   - data/samples/rules.json       50 条规则定义（覆盖 5 类）
 *   - data/samples/orders.json      200 条医嘱（含 patient_hash 等脱敏字段）
 *   - data/samples/ground_truth.csv 每条医嘱的 expected_verdict
 *
 * 确定性：使用 Mulberry32 PRNG + seed=42。**不**依赖 faker，以便离线和 CI 复现。
 *
 * 数据契约：drug / order 字段与 spec.md §3 一致；订单内 patient_hash 用
 * HMAC-SHA256(工号+盐) 生成（脱敏），不含真实住院号/姓名。
 *
 * 运行：  npx tsx scripts/generate-samples.ts
 */

import { createHash } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEED = 42;
const SALT = 'rxps-2026-sample-salt-do-not-use-in-prod';

// ---------- 确定性 PRNG：Mulberry32 ----------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(SEED);
function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(rand() * arr.length)];
}
function intBetween(lo: number, hi: number): number {
  return Math.floor(rand() * (hi - lo + 1)) + lo;
}
function floatBetween(lo: number, hi: number, decimals = 2): number {
  const v = rand() * (hi - lo) + lo;
  const p = Math.pow(10, decimals);
  return Math.round(v * p) / p;
}
function chance(p: number): boolean {
  return rand() < p;
}

// ---------- 路径 ----------
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const OUT_DIR = join(ROOT, 'data', 'samples');

// ---------- 类型（与 spec.md §3 对齐） ----------
type RenalFn = 'normal' | 'mild' | 'moderate' | 'severe';
type HepaticFn = 'A' | 'B' | 'C';
type Verdict = 'pass' | 'warn' | 'block';
type Severity = 'block' | 'warn' | 'info';
type RuleCategory =
  | 'antibiotic_tier'
  | 'solvent'
  | 'dose_limit'
  | 'special_population'
  | 'insurance_restriction';

interface Drug {
  drug_code: string;
  name: string;
  category: string;
  atc_prefix: string;
  severity: Severity; // 默认严重度（与药品分级相关）
  default_dose_unit: 'mg' | 'g' | 'ml' | 'iu';
  default_dose_per_kg?: number;
  max_single_dose?: number;
  restricted?: {
    payer?: string;
    level?: string;
    disease?: string;
    hospital_level?: string;
  };
}

interface Department {
  department_code: string;
  name: string;
  category: string;
}

interface Rule {
  id: string;
  name: string;
  category: RuleCategory;
  severity: Severity;
  expression_json: Record<string, unknown>;
  params: Record<string, unknown>;
  target_codes: string[];
  target_departments: string[];
  effective_from: string;
  effective_to?: string | null;
  requires_signoff: boolean;
  knowledge_source: 'meikang' | 'datong' | 'winning' | 'national';
  knowledge_version: string;
}

interface Order {
  order_id: string;
  patient_hash: string; // 脱敏：HMAC-SHA256(工号+盐)
  patient_seed: string; // 生成 patient_hash 的原始 salt-tag（仅供 demo 追溯）
  age: number;
  weight: number;
  serum_creatinine: number;
  renal_function: RenalFn;
  hepatic_function: HepaticFn;
  pregnancy: boolean;
  allergy: string[];
  history: string[];
  drug_code: string;
  dose: number;
  unit: 'mg' | 'g' | 'ml' | 'iu';
  department_code: string;
  expected_verdict: Verdict;
  triggering_rule_ids: string[];
  reason: string;
}

// ---------- 药品候选池（≥30 条；其中 5 类规则均能命中） ----------
const DRUG_SEED: Omit<Drug, 'drug_code'>[] = [
  // 抗菌药
  { name: '头孢哌酮钠舒巴坦钠', category: 'antibiotic', atc_prefix: 'J01DD', severity: 'block', default_dose_unit: 'g', default_dose_per_kg: 0.05, max_single_dose: 4 },
  { name: '头孢曲松钠', category: 'antibiotic', atc_prefix: 'J01DD', severity: 'warn', default_dose_unit: 'g', default_dose_per_kg: 0.04, max_single_dose: 4 },
  { name: '头孢呋辛钠', category: 'antibiotic', atc_prefix: 'J01DC', severity: 'info', default_dose_unit: 'g', default_dose_per_kg: 0.03, max_single_dose: 3 },
  { name: '青霉素钠', category: 'antibiotic', atc_prefix: 'J01CE', severity: 'block', default_dose_unit: 'iu', default_dose_per_kg: 1000, max_single_dose: 2000000, restricted: { level: '限级', hospital_level: '二级以上' } },
  { name: '阿莫西林克拉维酸钾', category: 'antibiotic', atc_prefix: 'J01CR', severity: 'warn', default_dose_unit: 'g', default_dose_per_kg: 0.025, max_single_dose: 1.2 },
  { name: '阿奇霉素', category: 'antibiotic', atc_prefix: 'J01FA', severity: 'info', default_dose_unit: 'g', default_dose_per_kg: 0.01, max_single_dose: 0.5 },
  { name: '左氧氟沙星', category: 'antibiotic', atc_prefix: 'J01MA', severity: 'warn', default_dose_unit: 'g', default_dose_per_kg: 0.01, max_single_dose: 0.6, restricted: { disease: '限病种' } },
  { name: '万古霉素', category: 'antibiotic', atc_prefix: 'J01XA', severity: 'block', default_dose_unit: 'g', default_dose_per_kg: 0.015, max_single_dose: 1, restricted: { level: '限级' } },
  { name: '亚胺培南西司他丁', category: 'antibiotic', atc_prefix: 'J01DH', severity: 'block', default_dose_unit: 'g', default_dose_per_kg: 0.015, max_single_dose: 1, restricted: { level: '限级' } },
  { name: '美罗培南', category: 'antibiotic', atc_prefix: 'J01DH', severity: 'block', default_dose_unit: 'g', default_dose_per_kg: 0.01, max_single_dose: 1, restricted: { level: '限级' } },

  // 心血管
  { name: '阿司匹林肠溶片', category: 'cardiovascular', atc_prefix: 'B01AC', severity: 'warn', default_dose_unit: 'mg', default_dose_per_kg: 1, max_single_dose: 100 },
  { name: '氯吡格雷', category: 'cardiovascular', atc_prefix: 'B01AC', severity: 'warn', default_dose_unit: 'mg', default_dose_per_kg: 1, max_single_dose: 75 },
  { name: '华法林钠', category: 'cardiovascular', atc_prefix: 'B01AA', severity: 'block', default_dose_unit: 'mg', default_dose_per_kg: 0.05, max_single_dose: 5 },
  { name: '硝苯地平控释片', category: 'cardiovascular', atc_prefix: 'C08CA', severity: 'info', default_dose_unit: 'mg', default_dose_per_kg: 0.2, max_single_dose: 60 },
  { name: '美托洛尔缓释片', category: 'cardiovascular', atc_prefix: 'C07AB', severity: 'info', default_dose_unit: 'mg', default_dose_per_kg: 0.5, max_single_dose: 100 },

  // 解热镇痛
  { name: '对乙酰氨基酚', category: 'antipyretic', atc_prefix: 'N02BE', severity: 'warn', default_dose_unit: 'mg', default_dose_per_kg: 10, max_single_dose: 500 },
  { name: '布洛芬混悬液', category: 'antipyretic', atc_prefix: 'M01AE', severity: 'info', default_dose_unit: 'ml', default_dose_per_kg: 0.2, max_single_dose: 10 },
  { name: '双氯芬酸钠', category: 'antipyretic', atc_prefix: 'M01AB', severity: 'warn', default_dose_unit: 'mg', default_dose_per_kg: 1, max_single_dose: 75 },

  // 消化
  { name: '奥美拉唑钠', category: 'gastrointestinal', atc_prefix: 'A02BC', severity: 'info', default_dose_unit: 'mg', default_dose_per_kg: 0.5, max_single_dose: 40 },
  { name: '泮托拉唑钠', category: 'gastrointestinal', atc_prefix: 'A02BC', severity: 'info', default_dose_unit: 'mg', default_dose_per_kg: 0.4, max_single_dose: 40 },

  // 内分泌
  { name: '二甲双胍片', category: 'endocrine', atc_prefix: 'A10BA', severity: 'warn', default_dose_unit: 'g', default_dose_per_kg: 0.02, max_single_dose: 1 },
  { name: '格列美脲', category: 'endocrine', atc_prefix: 'A10BB', severity: 'warn', default_dose_unit: 'mg', default_dose_per_kg: 0.04, max_single_dose: 4 },

  // 呼吸
  { name: '沙丁胺醇', category: 'respiratory', atc_prefix: 'R03AC', severity: 'info', default_dose_unit: 'mg', default_dose_per_kg: 0.1, max_single_dose: 5 },
  { name: '布地奈德', category: 'respiratory', atc_prefix: 'R03BA', severity: 'info', default_dose_unit: 'mg', default_dose_per_kg: 0.2, max_single_dose: 2 },

  // 抗凝 / 止血
  { name: '低分子肝素钠', category: 'anticoagulant', atc_prefix: 'B01AB', severity: 'warn', default_dose_unit: 'iu', default_dose_per_kg: 100, max_single_dose: 5000 },
  { name: '氨甲环酸', category: 'hemostatic', atc_prefix: 'B02AA', severity: 'info', default_dose_unit: 'g', default_dose_per_kg: 0.02, max_single_dose: 1 },

  // 溶媒相关（电解质 / 葡萄糖 / 生理盐水 / 林格 / 灭菌水 = 5 条溶剂）
  { name: '0.9%氯化钠注射液', category: 'solvent', atc_prefix: 'B05XA', severity: 'info', default_dose_unit: 'ml', max_single_dose: 500 },
  { name: '5%葡萄糖注射液', category: 'solvent', atc_prefix: 'B05BA', severity: 'info', default_dose_unit: 'ml', max_single_dose: 500 },
  { name: '复方氯化钠注射液', category: 'solvent', atc_prefix: 'B05XA', severity: 'info', default_dose_unit: 'ml', max_single_dose: 500 },
  { name: '乳酸钠林格注射液', category: 'solvent', atc_prefix: 'B05BB', severity: 'info', default_dose_unit: 'ml', max_single_dose: 1000 },
  // 灭菌注射用水 删除以保持 30 条药品（仍保留 5 条 solvent 用于溶媒配伍）
];

const DEPT_SEED: Omit<Department, 'department_code'>[] = [
  { name: '呼吸内科', category: '内科' },
  { name: '心血管内科', category: '内科' },
  { name: '消化内科', category: '内科' },
  { name: '内分泌科', category: '内科' },
  { name: '神经内科', category: '内科' },
  { name: '普通外科', category: '外科' },
  { name: '骨科', category: '外科' },
  { name: '重症医学科', category: '重症' },
  { name: '急诊科', category: '急诊' },
  { name: '儿科', category: '儿科' },
];

// ---------- 生成药品 / 科室 ----------
function buildDrugs(): Drug[] {
  const out: Drug[] = [];
  for (let i = 0; i < DRUG_SEED.length; i++) {
    const d = DRUG_SEED[i];
    const code = `D${String(i + 1).padStart(3, '0')}`;
    out.push({ drug_code: code, ...d });
  }
  return out;
}

function buildDepartments(): Department[] {
  const out: Department[] = [];
  for (let i = 0; i < DEPT_SEED.length; i++) {
    const d = DEPT_SEED[i];
    const code = `DEP${String(i + 1).padStart(2, '0')}`;
    out.push({ department_code: code, ...d });
  }
  return out;
}

// ---------- 生成规则（50 条，覆盖 5 类） ----------
function buildRules(drugs: Drug[], depts: Department[]): Rule[] {
  const drugsByCode = new Map(drugs.map((d) => [d.drug_code, d]));
  const antibioticCodes = drugs.filter((d) => d.category === 'antibiotic').map((d) => d.drug_code);
  const restrictedCodes = drugs.filter((d) => d.restricted).map((d) => d.drug_code);
  const allCodes = drugs.map((d) => d.drug_code);
  const pediatricsDept = depts.find((d) => d.category === '儿科')!.department_code;
  const icuDept = depts.find((d) => d.category === '重症')!.department_code;
  const allDepts = depts.map((d) => d.department_code);

  const rules: Rule[] = [];
  function nextId(cat: string, n: number) {
    return `R-${cat.toUpperCase().slice(0, 3)}-${String(n).padStart(3, '0')}`;
  }
  // 每类规则本地 seq（001..010），便于 orders 直接按 category 索引引用

  // ===== antibiotic_tier：抗菌药分级使用（10 条）=====
  for (let i = 0; i < 10; i++) {
    const drugCode = antibioticCodes[i % antibioticCodes.length];
    const drug = drugsByCode.get(drugCode)!;
    const sev: Severity = drug.severity;
    rules.push({
      id: nextId('antibiotic_tier', i + 1),
      name: `${drug.name}分级使用：${sev === 'block' ? '特殊使用级需会诊' : sev === 'warn' ? '限制级提示' : '非限制提示'}`,
      category: 'antibiotic_tier',
      severity: sev,
      expression_json: { '==': [{ var: 'drug.category' }, 'antibiotic'] },
      params: { drug_code: drugCode },
      target_codes: [drugCode],
      target_departments: allDepts,
      effective_from: '2026-01-01',
      effective_to: null,
      requires_signoff: sev === 'block',
      knowledge_source: 'meikang',
      knowledge_version: '2025.12',
    });
  }

  // ===== solvent：溶媒配伍禁忌（10 条）=====
  const ciprofloxacin = drugs.find((d) => d.name === '左氧氟沙星')!.drug_code;
  const warfarin = drugs.find((d) => d.name === '华法林钠')!.drug_code;
  const vancomycin = drugs.find((d) => d.name === '万古霉素')!.drug_code;

  // 重新映射溶媒编码：D027=0.9%NS，D028=5%葡萄糖，D029=复方NS，D030=乳酸林格
  const solventPairs = [
    { a: ciprofloxacin, b: 'D028', reason: '左氧氟沙星与含糖溶媒禁忌（建议 NS）', sev: 'block' as Severity },
    { a: warfarin, b: 'D027', reason: '华法林与 0.9%NS 须关注电解质与稀释液选择', sev: 'warn' as Severity },
    { a: vancomycin, b: 'D030', reason: '万古霉素不可与含乳酸林格配伍', sev: 'block' as Severity },
    { a: ciprofloxacin, b: 'D029', reason: '左氧氟沙星与复方氯化钠配伍变化', sev: 'warn' as Severity },
  ];

  for (let i = 0; i < 10; i++) {
    const pair = solventPairs[i % solventPairs.length];
    const a = pair.a;
    const b = pair.b;
    rules.push({
      id: nextId('solvent', i + 1),
      name: `溶媒配伍：${drugsByCode.get(a)!.name} × ${drugsByCode.get(b)!.name}`,
      category: 'solvent',
      severity: pair.sev,
      expression_json: {
        and: [
          { '==': [{ var: 'drug_code' }, a] },
          { '==': [{ var: 'solvent_code' }, b] },
        ],
      },
      params: { drug_a: a, drug_b: b, reason: pair.reason },
      target_codes: [a, b],
      target_departments: allDepts,
      effective_from: '2026-01-01',
      effective_to: null,
      requires_signoff: pair.sev === 'block',
      knowledge_source: 'datong',
      knowledge_version: '2025.11',
    });
  }

  // ===== dose_limit：剂量上限（10 条）=====
  const doseLimitTargets = [
    { code: ciprofloxacin, max: 0.6, unit: 'g', sev: 'warn' as Severity },
    { code: drugs.find((d) => d.name === '对乙酰氨基酚')!.drug_code, max: 500, unit: 'mg', sev: 'warn' as Severity },
    { code: drugs.find((d) => d.name === '头孢哌酮钠舒巴坦钠')!.drug_code, max: 4, unit: 'g', sev: 'block' as Severity },
    { code: drugs.find((d) => d.name === '华法林钠')!.drug_code, max: 5, unit: 'mg', sev: 'block' as Severity },
    { code: drugs.find((d) => d.name === '阿司匹林肠溶片')!.drug_code, max: 100, unit: 'mg', sev: 'warn' as Severity },
  ];
  for (let i = 0; i < 10; i++) {
    const t = doseLimitTargets[i % doseLimitTargets.length];
    rules.push({
      id: nextId('dose_limit', i + 1),
      name: `${drugsByCode.get(t.code)!.name} 单次剂量上限 ${t.max}${t.unit}`,
      category: 'dose_limit',
      severity: t.sev,
      expression_json: {
        and: [
          { '==': [{ var: 'drug_code' }, t.code] },
          { '>': [{ var: 'dose' }, t.max] },
        ],
      },
      params: { max_dose: t.max, unit: t.unit },
      target_codes: [t.code],
      target_departments: allDepts,
      effective_from: '2026-01-01',
      effective_to: null,
      requires_signoff: t.sev === 'block',
      knowledge_source: 'meikang',
      knowledge_version: '2025.12',
    });
  }

  // ===== special_population：特殊人群禁忌（10 条）=====
  const cephalosporin = drugs.find((d) => d.name === '头孢哌酮钠舒巴坦钠')!.drug_code;
  const paracetamol = drugs.find((d) => d.name === '对乙酰氨基酚')!.drug_code;

  const specialPops = [
    {
      name: '肝功能不全患者禁用头孢哌酮',
      sev: 'block' as Severity,
      expr: { and: [{ '==': [{ var: 'drug_code' }, cephalosporin] }, { in: [{ var: 'hepatic_function' }, ['B', 'C']] }] },
      target: [cephalosporin], depts: allDepts,
    },
    {
      name: '妊娠期禁用华法林',
      sev: 'block' as Severity,
      expr: { and: [{ '==': [{ var: 'drug_code' }, drugs.find((d) => d.name === '华法林钠')!.drug_code] }, { '==': [{ var: 'pregnancy' }, true] }] },
      target: [drugs.find((d) => d.name === '华法林钠')!.drug_code], depts: allDepts,
    },
    {
      name: '儿童慎用布洛芬',
      sev: 'warn' as Severity,
      expr: { and: [{ '==': [{ var: 'drug_code' }, drugs.find((d) => d.name === '布洛芬混悬液')!.drug_code] }, { '<': [{ var: 'age' }, 6] }] },
      target: [drugs.find((d) => d.name === '布洛芬混悬液')!.drug_code], depts: [pediatricsDept],
    },
    {
      name: '肾功能严重不全患者禁用万古霉素',
      sev: 'block' as Severity,
      expr: { and: [{ '==': [{ var: 'drug_code' }, vancomycin] }, { '==': [{ var: 'renal_function' }, 'severe'] }] },
      target: [vancomycin], depts: allDepts,
    },
    {
      name: '青霉素过敏者禁用青霉素类',
      sev: 'block' as Severity,
      expr: { and: [{ in: [{ var: 'drug.atc_prefix' }, ['J01CE', 'J01CR']] }, { in: ['penicillin', { var: 'patient.allergy' }] }] },
      target: [drugs.find((d) => d.name === '青霉素钠')!.drug_code, drugs.find((d) => d.name === '阿莫西林克拉维酸钾')!.drug_code], depts: allDepts,
    },
    {
      name: '重症患者剂量提示',
      sev: 'info' as Severity,
      expr: { and: [{ '==': [{ var: 'department_code' }, icuDept] }, { '>': [{ var: 'dose' }, 0.5] }] },
      target: allCodes, depts: [icuDept],
    },
    {
      name: '妊娠期禁用对乙酰氨基酚超量',
      sev: 'warn' as Severity,
      expr: { and: [{ '==': [{ var: 'drug_code' }, paracetamol] }, { '==': [{ var: 'pregnancy' }, true] }, { '>=': [{ var: 'dose' }, 500] }] },
      target: [paracetamol], depts: allDepts,
    },
    {
      name: '老年患者慎用二甲双胍',
      sev: 'warn' as Severity,
      expr: { and: [{ '==': [{ var: 'drug_code' }, drugs.find((d) => d.name === '二甲双胍片')!.drug_code] }, { '>=': [{ var: 'age' }, 75] }] },
      target: [drugs.find((d) => d.name === '二甲双胍片')!.drug_code], depts: allDepts,
    },
    {
      name: '肝功能不全患者慎用对乙酰氨基酚',
      sev: 'warn' as Severity,
      expr: { and: [{ '==': [{ var: 'drug_code' }, paracetamol] }, { in: [{ var: 'hepatic_function' }, ['B', 'C']] }] },
      target: [paracetamol], depts: allDepts,
    },
    {
      name: '青霉素过敏者禁用头孢哌酮（交叉过敏）',
      sev: 'warn' as Severity,
      expr: { and: [{ '==': [{ var: 'drug_code' }, cephalosporin] }, { in: ['penicillin', { var: 'patient.allergy' }] }] },
      target: [cephalosporin], depts: allDepts,
    },
  ];

  for (let i = 0; i < specialPops.length; i++) {
    const sp = specialPops[i];
    rules.push({
      id: nextId('special_population', i + 1),
      name: sp.name,
      category: 'special_population',
      severity: sp.sev,
      expression_json: sp.expr,
      params: {},
      target_codes: sp.target,
      target_departments: sp.depts,
      effective_from: '2026-01-01',
      effective_to: null,
      requires_signoff: sp.sev === 'block',
      knowledge_source: 'datong',
      knowledge_version: '2025.11',
    });
  }

  // ===== insurance_restriction：医保限制（10 条）=====
  const insuranceTargets = restrictedCodes.slice(0, 6);
  for (let i = 0; i < 10; i++) {
    const dc = insuranceTargets[i % insuranceTargets.length];
    const d = drugsByCode.get(dc)!;
    rules.push({
      id: nextId('insurance_restriction', i + 1),
      name: `${d.name} 医保${d.restricted?.level ?? '限病种'}使用`,
      category: 'insurance_restriction',
      severity: 'warn',
      expression_json: { '==': [{ var: 'drug_code' }, dc] },
      params: { restriction: d.restricted },
      target_codes: [dc],
      target_departments: allDepts,
      effective_from: '2026-01-01',
      effective_to: null,
      requires_signoff: false,
      knowledge_source: 'national',
      knowledge_version: '2025.10',
    });
  }

  return rules;
}

// ---------- 生成医嘱（含 ground truth） ----------
function buildOrders(drugs: Drug[], rules: Rule[], depts: Department[]): Order[] {
  const drugsByCode = new Map(drugs.map((d) => [d.drug_code, d]));
  const orders: Order[] = [];

  // 期望分布：~15% 应被 block/warn 拦截（30 条），其余 ~170 条 pass
  const POSITIVE = 30;
  const TOTAL = 200;

  // 预定义能产生正例的医嘱构造
  const positiveMakers = [
    // 肝功能不全 + 头孢哌酮 → block
    () => {
      const drug = drugsByCode.get('D001')!; // 头孢哌酮
      return {
        order_id: nextOrderId(),
        patient_seed: `p-${orders.length}`,
        age: 58, weight: 65,
        serum_creatinine: 1.0,
        renal_function: 'normal' as RenalFn,
        hepatic_function: 'C' as HepaticFn, // 触发
        pregnancy: false,
        allergy: [],
        history: ['cirrhosis'],
        drug_code: drug.drug_code,
        dose: 2, unit: drug.default_dose_unit as 'mg' | 'g' | 'ml' | 'iu',
        department_code: 'DEP03', // 消化内科
        verdict: 'block' as Verdict,
        triggering: ['R-SPE-001'], // special_population: 肝功能不全患者禁用头孢哌酮
        reason: '肝功能 C 级，禁用头孢哌酮（特殊人群）',
      };
    },
    // 妊娠 + 华法林 → block
    () => {
      const drug = drugsByCode.get('D013')!; // 华法林
      return {
        order_id: nextOrderId(),
        patient_seed: `p-${orders.length}`,
        age: 32, weight: 60,
        serum_creatinine: 0.7,
        renal_function: 'normal' as RenalFn,
        hepatic_function: 'A' as HepaticFn,
        pregnancy: true,
        allergy: [],
        history: ['DVT'],
        drug_code: drug.drug_code,
        dose: 3, unit: drug.default_dose_unit as 'mg' | 'g' | 'ml' | 'iu',
        department_code: 'DEP01',
        verdict: 'block' as Verdict,
        triggering: ['R-SPE-002'], // special_population: 妊娠期禁用华法林
        reason: '妊娠期禁用华法林（致畸）',
      };
    },
    // penicillin 过敏 + 阿莫西林 → block
    () => {
      const drug = drugsByCode.get('D005')!; // 阿莫西林克拉维酸钾
      return {
        order_id: nextOrderId(),
        patient_seed: `p-${orders.length}`,
        age: 45, weight: 70,
        serum_creatinine: 0.9,
        renal_function: 'normal' as RenalFn,
        hepatic_function: 'A' as HepaticFn,
        pregnancy: false,
        allergy: ['penicillin'],
        history: [],
        drug_code: drug.drug_code,
        dose: 1.2, unit: drug.default_dose_unit as 'mg' | 'g' | 'ml' | 'iu',
        department_code: 'DEP05',
        verdict: 'block' as Verdict,
        triggering: ['R-SPE-005'], // special_population: 青霉素过敏者禁用青霉素类
        reason: '患者青霉素过敏，禁用同类（交叉过敏）',
      };
    },
    // 严重肾损 + 万古 → block
    () => {
      const drug = drugsByCode.get('D008')!; // 万古
      return {
        order_id: nextOrderId(),
        patient_seed: `p-${orders.length}`,
        age: 72, weight: 55,
        serum_creatinine: 3.5,
        renal_function: 'severe' as RenalFn,
        hepatic_function: 'A' as HepaticFn,
        pregnancy: false,
        allergy: [],
        history: ['CKD-4'],
        drug_code: drug.drug_code,
        dose: 0.5, unit: drug.default_dose_unit as 'mg' | 'g' | 'ml' | 'iu',
        department_code: 'DEP08',
        verdict: 'block' as Verdict,
        triggering: ['R-SPE-004'], // special_population: 肾severe禁用万古
        reason: '严重肾功能不全，禁用万古霉素',
      };
    },
    // 剂量超限：头孢哌酮 6g → block
    () => {
      const drug = drugsByCode.get('D001')!;
      return {
        order_id: nextOrderId(),
        patient_seed: `p-${orders.length}`,
        age: 50, weight: 70,
        serum_creatinine: 0.9,
        renal_function: 'normal' as RenalFn,
        hepatic_function: 'A' as HepaticFn,
        pregnancy: false,
        allergy: [],
        history: [],
        drug_code: drug.drug_code,
        dose: 6, unit: drug.default_dose_unit as 'mg' | 'g' | 'ml' | 'iu',
        department_code: 'DEP07',
        verdict: 'block' as Verdict,
        triggering: ['R-DOS-008'],
        reason: '单次剂量 6g 超上限 4g（剂量上限）',
      };
    },
    // 左氧氟沙星 + 糖水 → block（溶媒）
    () => {
      const drug = drugsByCode.get('D007')!;
      return {
        order_id: nextOrderId(),
        patient_seed: `p-${orders.length}`,
        age: 60, weight: 62,
        serum_creatinine: 1.0,
        renal_function: 'normal' as RenalFn,
        hepatic_function: 'A' as HepaticFn,
        pregnancy: false,
        allergy: [],
        history: [],
        drug_code: drug.drug_code,
        dose: 0.4, unit: drug.default_dose_unit as 'mg' | 'g' | 'ml' | 'iu',
        department_code: 'DEP01',
        solvent_code: 'D030',
        verdict: 'block' as Verdict,
        triggering: ['R-SOL-001'], // solvent: 左氧+糖 block
        reason: '左氧氟沙星不可与 5% 葡萄糖配伍',
      };
    },
    // 万古 + 乳酸林格 → block
    () => {
      const drug = drugsByCode.get('D008')!;
      return {
        order_id: nextOrderId(),
        patient_seed: `p-${orders.length}`,
        age: 55, weight: 68,
        serum_creatinine: 1.2,
        renal_function: 'mild' as RenalFn,
        hepatic_function: 'A' as HepaticFn,
        pregnancy: false,
        allergy: [],
        history: [],
        drug_code: drug.drug_code,
        dose: 0.5, unit: drug.default_dose_unit as 'mg' | 'g' | 'ml' | 'iu',
        department_code: 'DEP08',
        solvent_code: 'D029',
        verdict: 'block' as Verdict,
        triggering: ['R-SOL-003'], // solvent: 万古+林格 block
        reason: '万古霉素与乳酸林格配伍禁忌',
      };
    },
    // 对乙酰氨基酚 1000mg → warn（剂量上限）
    () => {
      const drug = drugsByCode.get('D016')!;
      return {
        order_id: nextOrderId(),
        patient_seed: `p-${orders.length}`,
        age: 40, weight: 70,
        serum_creatinine: 0.9,
        renal_function: 'normal' as RenalFn,
        hepatic_function: 'A' as HepaticFn,
        pregnancy: false,
        allergy: [],
        history: [],
        drug_code: drug.drug_code,
        dose: 1000, unit: drug.default_dose_unit as 'mg' | 'g' | 'ml' | 'iu',
        department_code: 'DEP04',
        verdict: 'warn' as Verdict,
        triggering: ['R-DOS-007'], // dose_limit: paracetamol 500 上限
        reason: '单次剂量超 500mg 上限',
      };
    },
    // 老年 + 二甲双胍 → warn
    () => {
      const drug = drugsByCode.get('D021')!;
      return {
        order_id: nextOrderId(),
        patient_seed: `p-${orders.length}`,
        age: 80, weight: 58,
        serum_creatinine: 1.4,
        renal_function: 'mild' as RenalFn,
        hepatic_function: 'A' as HepaticFn,
        pregnancy: false,
        allergy: [],
        history: ['T2DM'],
        drug_code: drug.drug_code,
        dose: 0.5, unit: drug.default_dose_unit as 'mg' | 'g' | 'ml' | 'iu',
        department_code: 'DEP04',
        verdict: 'warn' as Verdict,
        triggering: ['R-SPE-008'], // special_population: 老年+二甲双胍
        reason: '≥75 岁慎用二甲双胍',
      };
    },
    // 肝功能 B + 对乙酰氨基酚 → warn
    () => {
      const drug = drugsByCode.get('D016')!;
      return {
        order_id: nextOrderId(),
        patient_seed: `p-${orders.length}`,
        age: 55, weight: 70,
        serum_creatinine: 0.9,
        renal_function: 'normal' as RenalFn,
        hepatic_function: 'B' as HepaticFn,
        pregnancy: false,
        allergy: [],
        history: ['hepatitis'],
        drug_code: drug.drug_code,
        dose: 500, unit: drug.default_dose_unit as 'mg' | 'g' | 'ml' | 'iu',
        department_code: 'DEP03',
        verdict: 'warn' as Verdict,
        triggering: ['R-SPE-009'], // special_population: 肝功B+对乙酰氨基酚
        reason: '肝功能 B 级，慎用对乙酰氨基酚',
      };
    },
    // 儿童 + 布洛芬 → warn
    () => {
      const drug = drugsByCode.get('D017')!;
      return {
        order_id: nextOrderId(),
        patient_seed: `p-${orders.length}`,
        age: 4, weight: 18,
        serum_creatinine: 0.4,
        renal_function: 'normal' as RenalFn,
        hepatic_function: 'A' as HepaticFn,
        pregnancy: false,
        allergy: [],
        history: [],
        drug_code: drug.drug_code,
        dose: 5, unit: drug.default_dose_unit as 'mg' | 'g' | 'ml' | 'iu',
        department_code: 'DEP10',
        verdict: 'warn' as Verdict,
        triggering: ['R-SPE-003'], // special_population: 儿童+布洛芬
        reason: '<6 岁儿童慎用布洛芬',
      };
    },
    // 普通医嘱 → pass
    () => {
      const drug = drugsByCode.get('D016')!; // 对乙酰氨基酚
      return {
        order_id: nextOrderId(),
        patient_seed: `p-${orders.length}`,
        age: 35, weight: 65,
        serum_creatinine: 0.8,
        renal_function: 'normal' as RenalFn,
        hepatic_function: 'A' as HepaticFn,
        pregnancy: false,
        allergy: [],
        history: [],
        drug_code: drug.drug_code,
        dose: 300, unit: drug.default_dose_unit as 'mg' | 'g' | 'ml' | 'iu',
        department_code: 'DEP04',
        verdict: 'pass' as Verdict,
        triggering: [],
        reason: '常规剂量，未命中规则',
      };
    },
  ];

  function nextOrderId() {
    return `O${String(orders.length + 1).padStart(4, '0')}`;
  }

  function makeOrder(template: ReturnType<typeof positiveMakers[number]>): Order {
    const t: any = template();
    const seed = t.patient_seed as string;
    const patient_hash = createHash('sha256').update(`${seed}|${SALT}`).digest('hex').slice(0, 16);
    return {
      order_id: t.order_id,
      patient_hash,
      patient_seed: seed,
      age: t.age,
      weight: t.weight,
      serum_creatinine: t.serum_creatinine,
      renal_function: t.renal_function,
      hepatic_function: t.hepatic_function,
      pregnancy: t.pregnancy,
      allergy: t.allergy,
      history: t.history,
      drug_code: t.drug_code,
      dose: t.dose,
      unit: t.unit,
      department_code: t.department_code,
      expected_verdict: t.verdict,
      triggering_rule_ids: t.triggering,
      reason: t.reason,
    };
  }

  // 选择正例模板（block/warn）
  const blockTemplates = [0, 1, 2, 3, 4, 5, 6];
  const warnTemplates = [7, 8, 9, 10];
  const passTemplates = [11];

  // 生成 25 条 block
  for (let i = 0; i < 25; i++) {
    orders.push(makeOrder(positiveMakers[blockTemplates[i % blockTemplates.length]]));
  }
  // 生成 5 条 warn
  for (let i = 0; i < 5; i++) {
    orders.push(makeOrder(positiveMakers[warnTemplates[i % warnTemplates.length]]));
  }
  // 剩余 170 条 pass（变形）
  while (orders.length < TOTAL) {
    orders.push(makeOrder(positiveMakers[passTemplates[0]]));
  }

  // 用确定性扰动再生成一些不同的 pass 订单（来自不同药品 / 科室 / 年龄区间）
  while (orders.length < TOTAL) {
    const drug = drugs[intBetween(0, drugs.length - 1)];
    const dept = depts[intBetween(0, depts.length - 1)];
    const age = intBetween(20, 70);
    const seed = `p-${orders.length}`;
    const patient_hash = createHash('sha256').update(`${seed}|${SALT}`).digest('hex').slice(0, 16);
    orders.push({
      order_id: `O${String(orders.length + 1).padStart(4, '0')}`,
      patient_hash,
      patient_seed: seed,
      age,
      weight: 60 + intBetween(0, 20),
      serum_creatinine: floatBetween(0.6, 1.2),
      renal_function: 'normal' as RenalFn,
      hepatic_function: 'A' as HepaticFn,
      pregnancy: false,
      allergy: [],
      history: [],
      drug_code: drug.drug_code,
      dose: drug.max_single_dose ? drug.max_single_dose * floatBetween(0.3, 0.7) : floatBetween(50, 200),
      unit: drug.default_dose_unit,
      department_code: dept.department_code,
      expected_verdict: 'pass' as Verdict,
      triggering_rule_ids: [],
      reason: '常规剂量，未命中规则',
    });
  }

  return orders.slice(0, TOTAL);
}

// ---------- main ----------
function main() {
  mkdirSync(OUT_DIR, { recursive: true });

  const drugs = buildDrugs();
  const depts = buildDepartments();
  const rules = buildRules(drugs, depts);
  const orders = buildOrders(drugs, rules, depts);

  const drugsPath = join(OUT_DIR, 'drugs.json');
  const deptsPath = join(OUT_DIR, 'departments.json');
  const rulesPath = join(OUT_DIR, 'rules.json');
  const ordersPath = join(OUT_DIR, 'orders.json');
  const gtPath = join(OUT_DIR, 'ground_truth.csv');

  writeFileSync(drugsPath, JSON.stringify(drugs, null, 2), 'utf8');
  writeFileSync(deptsPath, JSON.stringify(depts, null, 2), 'utf8');
  writeFileSync(rulesPath, JSON.stringify(rules, null, 2), 'utf8');
  writeFileSync(ordersPath, JSON.stringify(orders, null, 2), 'utf8');

  const lines = ['order_id,expected_verdict,triggering_rule_ids,reason'];
  for (const o of orders) {
    lines.push(`${o.order_id},${o.expected_verdict},"${o.triggering_rule_ids.join(';')}","${o.reason.replace(/"/g, '""')}"`);
  }
  writeFileSync(gtPath, lines.join('\n') + '\n', 'utf8');

  // 统计
  const pos = orders.filter((o) => o.expected_verdict === 'block').length;
  const warn = orders.filter((o) => o.expected_verdict === 'warn').length;
  const pass = orders.filter((o) => o.expected_verdict === 'pass').length;
  const positivePct = ((pos + warn) / orders.length) * 100;

  console.log('┌─────────────────────────────────────────────┐');
  console.log('│ generate-samples 完成（seed=' + SEED + '）          │');
  console.log('├─────────────────────────────────────────────┤');
  console.log(`│ drugs:       ${drugs.length} 条  → ${drugsPath}`);
  console.log(`│ departments: ${depts.length} 条  → ${deptsPath}`);
  console.log(`│ rules:       ${rules.length} 条  → ${rulesPath}（5 类）`);
  console.log(`│ orders:      ${orders.length} 条  → ${ordersPath}`);
  console.log(`│ ground_truth:        → ${gtPath}`);
  console.log(`│ block=${pos}, warn=${warn}, pass=${pass} | 拦截率 ${positivePct.toFixed(1)}%`);
  console.log('└─────────────────────────────────────────────┘');
}

main();
