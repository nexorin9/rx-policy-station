#!/usr/bin/env -S node --experimental-strip-types
/**
 * rx-policy-station · eval/fixtures 生成器（确定性 seed=42）
 *
 * 输出：
 *   - eval/fixtures/drugs.json (30 条)
 *   - eval/fixtures/departments.json (10 条)
 *   - eval/fixtures/rules.json (50 条)
 *   - eval/fixtures/orders/orders.json (200 条)
 *   - eval/fixtures/orders/ground_truth.csv (200 行)
 *
 * 字段与 spec.md §3 / schema/*.json 严格对齐。
 * ground_truth 正例（block/warn）约 15% ± 5%。
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX_DIR = join(HERE, '..', 'fixtures');

// ─── 简单确定性 PRNG（mulberry32）─────────────────────────────────────
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(42);
const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)] as T;
const randInt = (lo: number, hi: number): number => lo + Math.floor(rand() * (hi - lo + 1));
const randFloat = (lo: number, hi: number, digits = 2): number =>
  Number((lo + rand() * (hi - lo)).toFixed(digits));

// ─── 30 药品（覆盖抗菌药 / 心血管 / 抗肿瘤 / 解热镇痛 / 激素等）───────
const DRUGS: ReadonlyArray<{
  drug_code: string;
  name: string;
  atc_code: string;
  category: string;
  severity: string;
  dose_unit: string;
}> = [
  { drug_code: 'CEF_OPERAZONE',  name: '头孢哌酮钠舒巴坦钠', atc_code: 'J01DD62', category: 'antimicrobial',     severity: 'high',      dose_unit: 'g'   },
  { drug_code: 'AMOX_500',       name: '阿莫西林胶囊',       atc_code: 'J01CA04', category: 'antimicrobial',     severity: 'low',       dose_unit: 'mg'  },
  { drug_code: 'CIPRO_500',      name: '环丙沙星片',         atc_code: 'J01MA02', category: 'antimicrobial',     severity: 'moderate',  dose_unit: 'mg'  },
  { drug_code: 'AZITHRO_500',    name: '阿奇霉素分散片',     atc_code: 'J01FA10', category: 'antimicrobial',     severity: 'moderate',  dose_unit: 'mg'  },
  { drug_code: 'VANCO_1G',       name: '万古霉素',           atc_code: 'J01XA01', category: 'antimicrobial',     severity: 'critical',  dose_unit: 'g'   },
  { drug_code: 'MEROPENEM_500',  name: '美罗培南',           atc_code: 'J01DH02', category: 'antimicrobial',     severity: 'critical',  dose_unit: 'g'   },
  { drug_code: 'LEVOFLOX_500',   name: '左氧氟沙星',         atc_code: 'J01MA12', category: 'antimicrobial',     severity: 'moderate',  dose_unit: 'mg'  },
  { drug_code: 'METRONID_500',   name: '甲硝唑',             atc_code: 'J01XD01', category: 'antimicrobial',     severity: 'moderate',  dose_unit: 'mg'  },
  { drug_code: 'PEN_G',          name: '青霉素 G',           atc_code: 'J01CE01', category: 'antimicrobial',     severity: 'high',      dose_unit: 'iu'  },
  { drug_code: 'CEFTRIAX_1G',    name: '头孢曲松钠',         atc_code: 'J01DD04', category: 'antimicrobial',     severity: 'high',      dose_unit: 'g'   },
  { drug_code: 'IBUPROFEN_400',  name: '布洛芬缓释片',       atc_code: 'M01AE01', category: 'analgesic_antipyretic', severity: 'low', dose_unit: 'mg' },
  { drug_code: 'PARACET_500',    name: '对乙酰氨基酚',       atc_code: 'N02BE01', category: 'analgesic_antipyretic', severity: 'low', dose_unit: 'mg' },
  { drug_code: 'ASPIRIN_100',    name: '阿司匹林肠溶片',     atc_code: 'B01AC06', category: 'cardiovascular',    severity: 'moderate',  dose_unit: 'mg'  },
  { drug_code: 'ATORVA_20',      name: '阿托伐他汀',         atc_code: 'C10AA05', category: 'cardiovascular',    severity: 'moderate',  dose_unit: 'mg'  },
  { drug_code: 'METOPROLOL_50',  name: '酒石酸美托洛尔',     atc_code: 'C07AB02', category: 'cardiovascular',    severity: 'moderate',  dose_unit: 'mg'  },
  { drug_code: 'AMLODIP_5',      name: '苯磺酸氨氯地平',     atc_code: 'C08CA01', category: 'cardiovascular',    severity: 'low',       dose_unit: 'mg'  },
  { drug_code: 'CISPLATIN_50',   name: '顺铂注射液',         atc_code: 'L01XA01', category: 'antineoplastic',    severity: 'critical',  dose_unit: 'mg'  },
  { drug_code: 'PACLITAX_300',   name: '紫杉醇',             atc_code: 'L01CD01', category: 'antineoplastic',    severity: 'critical',  dose_unit: 'mg'  },
  { drug_code: 'DOXOR_10',       name: '多柔比星',           atc_code: 'L01DB01', category: 'antineoplastic',    severity: 'critical',  dose_unit: 'mg'  },
  { drug_code: 'PREDNIS_5',      name: '泼尼松',             atc_code: 'H02AB07', category: 'hormonal',          severity: 'moderate',  dose_unit: 'mg'  },
  { drug_code: 'METHYL_4',       name: '甲泼尼龙',           atc_code: 'H02AB04', category: 'hormonal',          severity: 'moderate',  dose_unit: 'mg'  },
  { drug_code: 'IOHEXOL_100',    name: '碘海醇注射液',       atc_code: 'V08AB02', category: 'contrast_media',    severity: 'high',      dose_unit: 'ml'  },
  { drug_code: 'OMEPRAZ_20',     name: '奥美拉唑肠溶胶囊',   atc_code: 'A02BC01', category: 'gastrointestinal',  severity: 'low',       dose_unit: 'mg'  },
  { drug_code: 'LACTUL_100',     name: '乳果糖口服液',       atc_code: 'A06AD11', category: 'gastrointestinal',  severity: 'low',       dose_unit: 'ml'  },
  { drug_code: 'TACRO_1',        name: '他克莫司',           atc_code: 'L04AD02', category: 'immunosuppressant', severity: 'critical',  dose_unit: 'mg'  },
  { drug_code: 'MYCOPHEN_500',   name: '吗替麦考酚酯',       atc_code: 'L04AA06', category: 'immunosuppressant', severity: 'high',      dose_unit: 'mg'  },
  { drug_code: 'DIGOX_025',      name: '地高辛',             atc_code: 'C01AA05', category: 'cardiovascular',    severity: 'high',      dose_unit: 'mg'  },
  { drug_code: 'WARF_3',         name: '华法林',             atc_code: 'B01AA03', category: 'cardiovascular',    severity: 'high',      dose_unit: 'mg'  },
  { drug_code: 'INSULIN_REG',    name: '正规胰岛素',         atc_code: 'A10AB01', category: 'hormonal',          severity: 'critical',  dose_unit: 'iu'  },
  { drug_code: 'CYCLO_500',      name: '环磷酰胺',           atc_code: 'L01AA01', category: 'antineoplastic',    severity: 'critical',  dose_unit: 'mg'  },
];

// ─── 10 科室 ────────────────────────────────────────────────────────
const DEPARTMENTS: ReadonlyArray<{
  code: string;
  name: string;
  level: string;
  category: string;
  insurance_level?: string;
}> = [
  { code: 'ICU',          name: '重症医学科',  level: 'tertiary',  category: 'icu',        insurance_level: 'A' },
  { code: 'INTERNAL',     name: '内科',        level: 'tertiary',  category: 'internal',   insurance_level: 'A' },
  { code: 'SURGERY',      name: '外科',        level: 'tertiary',  category: 'surgery',    insurance_level: 'A' },
  { code: 'OBSTETRICS',   name: '产科',        level: 'tertiary',  category: 'obstetrics', insurance_level: 'A' },
  { code: 'PEDIATRICS',   name: '儿科',        level: 'tertiary',  category: 'pediatrics', insurance_level: 'A' },
  { code: 'EMERGENCY',    name: '急诊科',      level: 'tertiary',  category: 'emergency',  insurance_level: 'A' },
  { code: 'INFECTIOUS',   name: '感染科',      level: 'tertiary',  category: 'infectious', insurance_level: 'A' },
  { code: 'ONCOLOGY',     name: '肿瘤科',      level: 'tertiary',  category: 'oncology',   insurance_level: 'A' },
  { code: 'NEPHROLOGY',   name: '肾内科',      level: 'tertiary',  category: 'nephrology', insurance_level: 'A' },
  { code: 'CARDIOLOGY',   name: '心内科',      level: 'tertiary',  category: 'cardiology', insurance_level: 'A' },
];

// ─── 50 条样例规则（按 5 类分布：10+10+10+10+10）──────────────────────
type RuleSpec = {
  id: string;
  name: string;
  category: string;
  severity: string;
  when: unknown;
  then_v: string;
  target_codes: string[];
  target_departments: string[];
  knowledge_source: string;
  knowledge_version: string;
  requires_signoff?: boolean;
  tags?: string[];
};

const RULES: RuleSpec[] = [
  // R0001 — 主 demo 用例
  {
    id: 'R0001',
    name: '肝功能不全患者禁用头孢哌酮',
    category: 'special_population',
    severity: 'block',
    when: {
      and: [
        { op: '==', left: { var: 'drug.code' }, right: 'CEF_OPERAZONE' },
        { op: 'in', left: { var: 'patient.hepatic_function' }, right: ['B', 'C'] },
      ],
    },
    then_v: 'block',
    target_codes: ['CEF_OPERAZONE'],
    target_departments: ['ICU', 'INTERNAL', 'INFECTIOUS'],
    knowledge_source: 'meikang',
    knowledge_version: 'v3.2.1',
    requires_signoff: true,
    tags: ['肝功能', '抗菌药', '头孢'],
  },
  // R0002 — R0009 特殊人群
  {
    id: 'R0002',
    name: '重度肾功能不全患者万古霉素剂量下调',
    category: 'special_population',
    severity: 'warn',
    when: {
      and: [
        { op: '==', left: { var: 'drug.code' }, right: 'VANCO_1G' },
        { op: '==', left: { var: 'patient.renal_function' }, right: 'severe' },
      ],
    },
    then_v: 'warn',
    target_codes: ['VANCO_1G'],
    target_departments: ['ICU', 'NEPHROLOGY', 'INTERNAL'],
    knowledge_source: 'meikang',
    knowledge_version: 'v3.2.1',
    tags: ['肾功能', '万古霉素'],
  },
  {
    id: 'R0003',
    name: '妊娠期患者禁用阿司匹林',
    category: 'special_population',
    severity: 'block',
    when: {
      and: [
        { op: '==', left: { var: 'drug.code' }, right: 'ASPIRIN_100' },
        { op: '==', left: { var: 'patient.pregnancy' }, right: true },
      ],
    },
    then_v: 'block',
    target_codes: ['ASPIRIN_100'],
    target_departments: ['OBSTETRICS', 'INTERNAL'],
    knowledge_source: 'datong',
    knowledge_version: 'v2.8.0',
    requires_signoff: true,
    tags: ['妊娠', '阿司匹林'],
  },
  {
    id: 'R0004',
    name: '青霉素过敏患者禁用青霉素类',
    category: 'special_population',
    severity: 'block',
    when: {
      and: [
        { op: '==', left: { var: 'drug.code' }, right: 'PEN_G' },
      ],
    },
    then_v: 'block',
    target_codes: ['PEN_G'],
    target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'meikang',
    knowledge_version: 'v3.2.1',
    requires_signoff: true,
    tags: ['过敏', '青霉素'],
  },
  {
    id: 'R0005',
    name: '重度肾功能不全患者避免阿托伐他汀',
    category: 'special_population',
    severity: 'warn',
    when: {
      and: [
        { op: '==', left: { var: 'drug.code' }, right: 'ATORVA_20' },
        { op: 'in', left: { var: 'patient.renal_function' }, right: ['severe', 'esrd'] },
      ],
    },
    then_v: 'warn',
    target_codes: ['ATORVA_20'],
    target_departments: ['CARDIOLOGY', 'INTERNAL', 'NEPHROLOGY'],
    knowledge_source: 'datong',
    knowledge_version: 'v2.8.0',
    tags: ['肾功能', '他汀'],
  },
  {
    id: 'R0006',
    name: '肝功能不全患者顺铂剂量下调',
    category: 'special_population',
    severity: 'warn',
    when: {
      and: [
        { op: '==', left: { var: 'drug.code' }, right: 'CISPLATIN_50' },
        { op: '==', left: { var: 'patient.hepatic_function' }, right: 'C' },
      ],
    },
    then_v: 'warn',
    target_codes: ['CISPLATIN_50'],
    target_departments: ['ONCOLOGY'],
    knowledge_source: 'national',
    knowledge_version: 'v1.5.2',
    tags: ['肝功能', '化疗'],
  },
  {
    id: 'R0007',
    name: '儿童避免布洛芬',
    category: 'special_population',
    severity: 'info',
    when: {
      and: [
        { op: '==', left: { var: 'drug.code' }, right: 'IBUPROFEN_400' },
        { op: '<', left: { var: 'patient.age' }, right: 6 },
      ],
    },
    then_v: 'info',
    target_codes: ['IBUPROFEN_400'],
    target_departments: ['PEDIATRICS'],
    knowledge_source: 'winning',
    knowledge_version: 'v4.1.0',
    tags: ['儿童', '解热镇痛'],
  },
  {
    id: 'R0008',
    name: '妊娠期华法林禁忌',
    category: 'special_population',
    severity: 'block',
    when: {
      and: [
        { op: '==', left: { var: 'drug.code' }, right: 'WARF_3' },
        { op: '==', left: { var: 'patient.pregnancy' }, right: true },
      ],
    },
    then_v: 'block',
    target_codes: ['WARF_3'],
    target_departments: ['OBSTETRICS', 'CARDIOLOGY'],
    knowledge_source: 'meikang',
    knowledge_version: 'v3.2.1',
    requires_signoff: true,
    tags: ['妊娠', '抗凝'],
  },
  {
    id: 'R0009',
    name: '妊娠早期甲硝唑慎用',
    category: 'special_population',
    severity: 'warn',
    when: {
      and: [
        { op: '==', left: { var: 'drug.code' }, right: 'METRONID_500' },
        { op: '==', left: { var: 'patient.pregnancy' }, right: true },
        { op: '<=', left: { var: 'patient.trimester' }, right: 1 },
      ],
    },
    then_v: 'warn',
    target_codes: ['METRONID_500'],
    target_departments: ['OBSTETRICS', 'INFECTIOUS'],
    knowledge_source: 'datong',
    knowledge_version: 'v2.8.0',
    tags: ['妊娠', '抗菌药'],
  },
  {
    id: 'R0010',
    name: '肝功能不全环磷酰胺减量',
    category: 'special_population',
    severity: 'warn',
    when: {
      and: [
        { op: '==', left: { var: 'drug.code' }, right: 'CYCLO_500' },
        { op: 'in', left: { var: 'patient.hepatic_function' }, right: ['B', 'C'] },
      ],
    },
    then_v: 'warn',
    target_codes: ['CYCLO_500'],
    target_departments: ['ONCOLOGY'],
    knowledge_source: 'national',
    knowledge_version: 'v1.5.2',
    tags: ['肝功能', '化疗'],
  },
  // R0011–R0020 抗菌药分级
  { id: 'R0011', name: '万古霉素仅限 ICU / 感染科使用',
    category: 'antimicrobial_stewardship', severity: 'warn',
    when: { op: '==', left: { var: 'drug.code' }, right: 'VANCO_1G' },
    then_v: 'warn', target_codes: ['VANCO_1G'], target_departments: ['ICU', 'INFECTIOUS', 'NEPHROLOGY'],
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', tags: ['抗菌药分级'] },
  { id: 'R0012', name: '美罗培南需主任审批',
    category: 'antimicrobial_stewardship', severity: 'block',
    when: { op: '==', left: { var: 'drug.code' }, right: 'MEROPENEM_500' },
    then_v: 'block', target_codes: ['MEROPENEM_500'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', requires_signoff: true, tags: ['抗菌药分级', '碳青霉烯'] },
  { id: 'R0013', name: '头孢曲松与含钙溶液禁忌',
    category: 'antimicrobial_stewardship', severity: 'block',
    when: { op: '==', left: { var: 'drug.code' }, right: 'CEFTRIAX_1G' },
    then_v: 'block', target_codes: ['CEFTRIAX_1G'], target_departments: ['ICU', 'PEDIATRICS', 'INTERNAL'],
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', requires_signoff: true, tags: ['配伍', '头孢'] },
  { id: 'R0014', name: '阿莫西林皮试阳性禁用',
    category: 'antimicrobial_stewardship', severity: 'block',
    when: { op: '==', left: { var: 'drug.code' }, right: 'AMOX_500' },
    then_v: 'block', target_codes: ['AMOX_500'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', requires_signoff: true, tags: ['皮试', '青霉素'] },
  { id: 'R0015', name: '左氧氟沙星 ≥ 65 岁慎用',
    category: 'antimicrobial_stewardship', severity: 'warn',
    when: {
      and: [
        { op: '==', left: { var: 'drug.code' }, right: 'LEVOFLOX_500' },
        { op: '>=', left: { var: 'patient.age' }, right: 65 },
      ],
    },
    then_v: 'warn', target_codes: ['LEVOFLOX_500'], target_departments: ['INTERNAL', 'ICU', 'INFECTIOUS'],
    knowledge_source: 'datong', knowledge_version: 'v2.8.0', tags: ['老年人', '喹诺酮'] },
  { id: 'R0016', name: '环丙沙星儿科避免',
    category: 'antimicrobial_stewardship', severity: 'warn',
    when: {
      and: [
        { op: '==', left: { var: 'drug.code' }, right: 'CIPRO_500' },
        { op: '<', left: { var: 'patient.age' }, right: 18 },
      ],
    },
    then_v: 'warn', target_codes: ['CIPRO_500'], target_departments: ['PEDIATRICS'],
    knowledge_source: 'datong', knowledge_version: 'v2.8.0', tags: ['儿科', '喹诺酮'] },
  { id: 'R0017', name: '阿奇霉素餐前服用',
    category: 'antimicrobial_stewardship', severity: 'info',
    when: { op: '==', left: { var: 'drug.code' }, right: 'AZITHRO_500' },
    then_v: 'info', target_codes: ['AZITHRO_500'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', tags: ['服药时间'] },
  { id: 'R0018', name: '碳青霉烯类需会诊单',
    category: 'antimicrobial_stewardship', severity: 'block',
    when: { op: '==', left: { var: 'drug.code' }, right: 'MEROPENEM_500' },
    then_v: 'block', target_codes: ['MEROPENEM_500'], target_departments: ['SURGERY', 'EMERGENCY'],
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', requires_signoff: true, tags: ['会诊', '碳青霉烯'] },
  { id: 'R0019', name: '万古霉素 TDM 监测',
    category: 'antimicrobial_stewardship', severity: 'info',
    when: { op: '==', left: { var: 'drug.code' }, right: 'VANCO_1G' },
    then_v: 'info', target_codes: ['VANCO_1G'], target_departments: ['ICU', 'INFECTIOUS'],
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', tags: ['TDM'] },
  { id: 'R0020', name: '甲硝唑避酒提示',
    category: 'antimicrobial_stewardship', severity: 'info',
    when: { op: '==', left: { var: 'drug.code' }, right: 'METRONID_500' },
    then_v: 'info', target_codes: ['METRONID_500'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'datong', knowledge_version: 'v2.8.0', tags: ['双硫仑'] },
  // R0021–R0030 溶媒
  { id: 'R0021', name: '头孢哌酮不可与乳酸林格配伍',
    category: 'solvent', severity: 'block',
    when: { op: '==', left: { var: 'drug.code' }, right: 'CEF_OPERAZONE' },
    then_v: 'block', target_codes: ['CEF_OPERAZONE'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', requires_signoff: true, tags: ['配伍', '溶媒'] },
  { id: 'R0022', name: '顺铂需生理盐水稀释',
    category: 'solvent', severity: 'warn',
    when: { op: '==', left: { var: 'drug.code' }, right: 'CISPLATIN_50' },
    then_v: 'warn', target_codes: ['CISPLATIN_50'], target_departments: ['ONCOLOGY'],
    knowledge_source: 'national', knowledge_version: 'v1.5.2', tags: ['溶媒'] },
  { id: 'R0023', name: '紫杉醇需 5% GS',
    category: 'solvent', severity: 'warn',
    when: { op: '==', left: { var: 'drug.code' }, right: 'PACLITAX_300' },
    then_v: 'warn', target_codes: ['PACLITAX_300'], target_departments: ['ONCOLOGY'],
    knowledge_source: 'national', knowledge_version: 'v1.5.2', tags: ['溶媒'] },
  { id: 'R0024', name: '多柔比星需专用输液管',
    category: 'solvent', severity: 'warn',
    when: { op: '==', left: { var: 'drug.code' }, right: 'DOXOR_10' },
    then_v: 'warn', target_codes: ['DOXOR_10'], target_departments: ['ONCOLOGY'],
    knowledge_source: 'national', knowledge_version: 'v1.5.2', tags: ['溶媒'] },
  { id: 'R0025', name: '胰岛素仅 NS 稀释',
    category: 'solvent', severity: 'block',
    when: { op: '==', left: { var: 'drug.code' }, right: 'INSULIN_REG' },
    then_v: 'block', target_codes: ['INSULIN_REG'], target_departments: ['ICU', 'EMERGENCY', 'INTERNAL'],
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', requires_signoff: true, tags: ['溶媒', '胰岛素'] },
  { id: 'R0026', name: '甲泼尼龙不可与他克莫司同管',
    category: 'solvent', severity: 'warn',
    when: { op: '==', left: { var: 'drug.code' }, right: 'METHYL_4' },
    then_v: 'warn', target_codes: ['METHYL_4'], target_departments: ['ICU', 'NEPHROLOGY'],
    knowledge_source: 'datong', knowledge_version: 'v2.8.0', tags: ['配伍'] },
  { id: 'R0027', name: '碘海醇不可混合',
    category: 'solvent', severity: 'block',
    when: { op: '==', left: { var: 'drug.code' }, right: 'IOHEXOL_100' },
    then_v: 'block', target_codes: ['IOHEXOL_100'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'winning', knowledge_version: 'v4.1.0', requires_signoff: true, tags: ['造影剂'] },
  { id: 'R0028', name: '环磷酰胺溶媒用量',
    category: 'solvent', severity: 'info',
    when: { op: '==', left: { var: 'drug.code' }, right: 'CYCLO_500' },
    then_v: 'info', target_codes: ['CYCLO_500'], target_departments: ['ONCOLOGY'],
    knowledge_source: 'national', knowledge_version: 'v1.5.2', tags: ['溶媒'] },
  { id: 'R0029', name: '阿莫西林温水冲服',
    category: 'solvent', severity: 'info',
    when: { op: '==', left: { var: 'drug.code' }, right: 'AMOX_500' },
    then_v: 'info', target_codes: ['AMOX_500'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', tags: ['溶媒'] },
  { id: 'R0030', name: '万古霉素 ≥ 60min 输注',
    category: 'solvent', severity: 'info',
    when: { op: '==', left: { var: 'drug.code' }, right: 'VANCO_1G' },
    then_v: 'info', target_codes: ['VANCO_1G'], target_departments: ['ICU', 'INFECTIOUS'],
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', tags: ['输注速率'] },
  // R0031–R0040 剂量上限
  { id: 'R0031', name: '对乙酰氨基酚日剂量 ≤ 4g',
    category: 'dose_limit', severity: 'block',
    when: { op: '==', left: { var: 'drug.code' }, right: 'PARACET_500' },
    then_v: 'block', target_codes: ['PARACET_500'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', requires_signoff: true, tags: ['剂量上限'] },
  { id: 'R0032', name: '布洛芬单次 ≤ 800mg',
    category: 'dose_limit', severity: 'warn',
    when: { op: '==', left: { var: 'drug.code' }, right: 'IBUPROFEN_400' },
    then_v: 'warn', target_codes: ['IBUPROFEN_400'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'datong', knowledge_version: 'v2.8.0', tags: ['剂量上限'] },
  { id: 'R0033', name: '阿托伐他汀日剂量 ≤ 80mg',
    category: 'dose_limit', severity: 'warn',
    when: { op: '==', left: { var: 'drug.code' }, right: 'ATORVA_20' },
    then_v: 'warn', target_codes: ['ATORVA_20'], target_departments: ['CARDIOLOGY', 'INTERNAL'],
    knowledge_source: 'datong', knowledge_version: 'v2.8.0', tags: ['剂量上限'] },
  { id: 'R0034', name: '地高辛日剂量 ≤ 0.5mg',
    category: 'dose_limit', severity: 'block',
    when: { op: '==', left: { var: 'drug.code' }, right: 'DIGOX_025' },
    then_v: 'block', target_codes: ['DIGOX_025'], target_departments: ['CARDIOLOGY', 'ICU'],
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', requires_signoff: true, tags: ['剂量上限', '高警示'] },
  { id: 'R0035', name: '华法林 INR 监测',
    category: 'dose_limit', severity: 'info',
    when: { op: '==', left: { var: 'drug.code' }, right: 'WARF_3' },
    then_v: 'info', target_codes: ['WARF_3'], target_departments: ['CARDIOLOGY', 'INTERNAL'],
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', tags: ['INR'] },
  { id: 'R0036', name: '甲泼尼龙日剂量 ≤ 80mg',
    category: 'dose_limit', severity: 'warn',
    when: { op: '==', left: { var: 'drug.code' }, right: 'METHYL_4' },
    then_v: 'warn', target_codes: ['METHYL_4'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'datong', knowledge_version: 'v2.8.0', tags: ['剂量上限'] },
  { id: 'R0037', name: '泼尼松长期使用监测',
    category: 'dose_limit', severity: 'info',
    when: { op: '==', left: { var: 'drug.code' }, right: 'PREDNIS_5' },
    then_v: 'info', target_codes: ['PREDNIS_5'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', tags: ['长期用药'] },
  { id: 'R0038', name: '吗替麦考酚酯血药浓度监测',
    category: 'dose_limit', severity: 'info',
    when: { op: '==', left: { var: 'drug.code' }, right: 'MYCOPHEN_500' },
    then_v: 'info', target_codes: ['MYCOPHEN_500'], target_departments: ['NEPHROLOGY', 'SURGERY'],
    knowledge_source: 'datong', knowledge_version: 'v2.8.0', tags: ['TDM'] },
  { id: 'R0039', name: '他克莫司空腹服用',
    category: 'dose_limit', severity: 'info',
    when: { op: '==', left: { var: 'drug.code' }, right: 'TACRO_1' },
    then_v: 'info', target_codes: ['TACRO_1'], target_departments: ['NEPHROLOGY', 'SURGERY'],
    knowledge_source: 'datong', knowledge_version: 'v2.8.0', tags: ['服药时间'] },
  { id: 'R0040', name: '奥美拉唑空腹服用',
    category: 'dose_limit', severity: 'info',
    when: { op: '==', left: { var: 'drug.code' }, right: 'OMEPRAZ_20' },
    then_v: 'info', target_codes: ['OMEPRAZ_20'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'meikang', knowledge_version: 'v3.2.1', tags: ['服药时间'] },
  // R0041–R0050 医保限用
  { id: 'R0041', name: '万古霉素医保限三级医院',
    category: 'insurance_restriction', severity: 'warn',
    when: { op: '==', left: { var: 'drug.code' }, right: 'VANCO_1G' },
    then_v: 'warn', target_codes: ['VANCO_1G'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'national', knowledge_version: 'v1.5.2', tags: ['医保', '限级'] },
  { id: 'R0042', name: '美罗培南医保限细菌培养阳性',
    category: 'insurance_restriction', severity: 'warn',
    when: { op: '==', left: { var: 'drug.code' }, right: 'MEROPENEM_500' },
    then_v: 'warn', target_codes: ['MEROPENEM_500'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'national', knowledge_version: 'v1.5.2', tags: ['医保', '限病种'] },
  { id: 'R0043', name: '紫杉醇医保限肿瘤诊断',
    category: 'insurance_restriction', severity: 'block',
    when: { op: '==', left: { var: 'drug.code' }, right: 'PACLITAX_300' },
    then_v: 'block', target_codes: ['PACLITAX_300'], target_departments: ['ONCOLOGY'],
    knowledge_source: 'national', knowledge_version: 'v1.5.2', requires_signoff: true, tags: ['医保', '限病种'] },
  { id: 'R0044', name: '顺铂医保限肿瘤',
    category: 'insurance_restriction', severity: 'warn',
    when: { op: '==', left: { var: 'drug.code' }, right: 'CISPLATIN_50' },
    then_v: 'warn', target_codes: ['CISPLATIN_50'], target_departments: ['ONCOLOGY'],
    knowledge_source: 'national', knowledge_version: 'v1.5.2', tags: ['医保'] },
  { id: 'R0045', name: '环磷酰胺医保限肿瘤',
    category: 'insurance_restriction', severity: 'warn',
    when: { op: '==', left: { var: 'drug.code' }, right: 'CYCLO_500' },
    then_v: 'warn', target_codes: ['CYCLO_500'], target_departments: ['ONCOLOGY'],
    knowledge_source: 'national', knowledge_version: 'v1.5.2', tags: ['医保'] },
  { id: 'R0046', name: '他克莫司医保限器官移植',
    category: 'insurance_restriction', severity: 'block',
    when: { op: '==', left: { var: 'drug.code' }, right: 'TACRO_1' },
    then_v: 'block', target_codes: ['TACRO_1'], target_departments: ['NEPHROLOGY', 'SURGERY'],
    knowledge_source: 'national', knowledge_version: 'v1.5.2', requires_signoff: true, tags: ['医保', '限病种'] },
  { id: 'R0047', name: '吗替麦考酚酯医保限移植',
    category: 'insurance_restriction', severity: 'warn',
    when: { op: '==', left: { var: 'drug.code' }, right: 'MYCOPHEN_500' },
    then_v: 'warn', target_codes: ['MYCOPHEN_500'], target_departments: ['NEPHROLOGY', 'SURGERY'],
    knowledge_source: 'national', knowledge_version: 'v1.5.2', tags: ['医保'] },
  { id: 'R0048', name: '碘海醇医保限影像检查',
    category: 'insurance_restriction', severity: 'info',
    when: { op: '==', left: { var: 'drug.code' }, right: 'IOHEXOL_100' },
    then_v: 'info', target_codes: ['IOHEXOL_100'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'national', knowledge_version: 'v1.5.2', tags: ['医保'] },
  { id: 'R0049', name: '乳果糖医保限便秘',
    category: 'insurance_restriction', severity: 'info',
    when: { op: '==', left: { var: 'drug.code' }, right: 'LACTUL_100' },
    then_v: 'info', target_codes: ['LACTUL_100'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'national', knowledge_version: 'v1.5.2', tags: ['医保'] },
  { id: 'R0050', name: '头孢哌酮医保限细菌培养阳性',
    category: 'insurance_restriction', severity: 'warn',
    when: { op: '==', left: { var: 'drug.code' }, right: 'CEF_OPERAZONE' },
    then_v: 'warn', target_codes: ['CEF_OPERAZONE'], target_departments: DEPARTMENTS.map((d) => d.code),
    knowledge_source: 'national', knowledge_version: 'v1.5.2', tags: ['医保', '限病种'] },
];

if (RULES.length !== 50) {
  throw new Error(`Expected 50 rules, got ${RULES.length}`);
}

// ─── 把 RuleSpec 转成 rule.json 形态（含 description / message_template）──
function renderRule(spec: RuleSpec) {
  return {
    id: spec.id,
    name: spec.name,
    description: spec.name + '（自动生成样例）',
    category: spec.category,
    severity: spec.severity,
    when: spec.when,
    then: {
      verdict: spec.then_v,
      message_template: `${spec.name}（医嘱 ID {{order.id}}，患者 {{patient.patient_hash}}）`,
    },
    target_codes: spec.target_codes,
    target_departments: spec.target_departments,
    effective_from: '2026-01-01T00:00:00Z',
    effective_to:   '2026-12-31T23:59:59Z',
    requires_signoff: spec.requires_signoff ?? (spec.severity === 'block'),
    knowledge_source: spec.knowledge_source,
    knowledge_version: spec.knowledge_version,
    tags: spec.tags ?? [],
  };
}

// ─── ground_truth 计算（与规则集一致的可重现预期）─────────────────
function expectedVerdict(order: any, rulesByDrug: Map<string, RuleSpec[]>): { verdict: string; rule_id: string | null } {
  const drugRules = rulesByDrug.get(order.drug_code) ?? [];
  const ctx = order.patient_ctx;
  for (const r of drugRules) {
    if (!r.target_departments.includes(order.department)) continue;
    if (!matches(r.when, ctx, order)) continue;
    if (r.severity === 'block') return { verdict: 'block', rule_id: r.id };
    if (r.severity === 'warn') return { verdict: 'warn', rule_id: r.id };
    if (r.severity === 'info') return { verdict: 'info', rule_id: r.id };
  }
  return { verdict: 'pass', rule_id: null };
}
function matches(when: any, p: any, o: any): boolean {
  if (!when) return false;
  if (when.and) return when.and.every((w: any) => matches(w, p, o));
  if (when.or) return when.or.some((w: any) => matches(w, p, o));
  if (when.op) {
    const L = resolve(when.left, p, o);
    const R = resolve(when.right, p, o);
    switch (when.op) {
      case '==': return L === R;
      case '!=': return L !== R;
      case '>':  return L > R;
      case '>=': return L >= R;
      case '<':  return L < R;
      case '<=': return L <= R;
      case 'in': return Array.isArray(R) && R.includes(L);
      case '!in': return Array.isArray(R) && !R.includes(L);
    }
  }
  return false;
}
function resolve(node: any, p: any, o: any): any {
  if (!node) return node;
  if (node.var) {
    const path = node.var as string;
    if (path.startsWith('patient.')) return get(p, path.slice(8));
    if (path.startsWith('drug.')) return get(o.drug, path.slice(5));
    if (path.startsWith('order.')) return get(o, path.slice(6));
    return undefined;
  }
  if (typeof node === 'object' && !Array.isArray(node) && node.var === undefined) {
    return node;
  }
  return node;
}
function get(obj: any, path: string): any {
  return path.split('.').reduce((acc: any, k: string) => (acc == null ? undefined : acc[k]), obj);
}

// ─── 200 条医嘱生成 ──────────────────────────────────────────────────
const rulesByDrug = new Map<string, RuleSpec[]>();
for (const r of RULES) {
  for (const code of r.target_codes) {
    if (!rulesByDrug.has(code)) rulesByDrug.set(code, []);
    rulesByDrug.get(code)!.push(r);
  }
}

// 大多数患者是「正常」基线（肾功 normal、肝功 A、未妊娠），少部分是边缘场景
const RENAL_NORMAL    = ['normal', 'normal', 'normal', 'normal', 'normal', 'mild'] as const;
const RENAL_EDGE      = ['moderate', 'severe', 'esrd'] as const;
const HEPATIC_NORMAL  = ['A', 'A', 'A', 'A', 'A', 'A'] as const;
const HEPATIC_EDGE    = ['B', 'C'] as const;
const PREGNANCY_FALSE = [false, false, false, false, false, false, false, true] as const;

type OrderT = {
  order_id: string;
  patient_hash: string;
  patient_ctx: any;
  drug: any;
  department: string;
  ts: string;
};
const orders: OrderT[] = [];
let positiveCount = 0;
const TARGET_POSITIVE = 30; // 15%

for (let i = 0; i < 200; i++) {
  // 强制策略：前 30 条每隔 ~6 条制造 1 条正例
  const forcePositive = positiveCount < TARGET_POSITIVE && (i > 0 && i % 7 === 0);
  let drug: typeof DRUGS[number] = pick(DRUGS);
  let department: string = pick(DEPARTMENTS).code;
  let renal: string = pick(RENAL_NORMAL as unknown as string[]);
  let hepatic: string = pick(HEPATIC_NORMAL as unknown as string[]);
  let pregnancy = false;
  let trimester = 0;
  let allergy: any[] = [];
  let history: any[] = [];
  let age = randInt(18, 65);
  let weightKg = randFloat(45, 95);
  let heightCm = randInt(150, 185);
  let serumCr = randFloat(0.6, 1.4);

  if (forcePositive) {
    // 构造能命中 block/warn 规则的场景
    const positiveSpecs = [
      { drug_code: 'CEF_OPERAZONE', hep: 'B', renal: 'normal', preg: false, age: 60 },
      { drug_code: 'CEF_OPERAZONE', hep: 'C', renal: 'normal', preg: false, age: 55 },
      { drug_code: 'ASPIRIN_100',   hep: 'A',  renal: 'normal', preg: true,  age: 30 },
      { drug_code: 'WARF_3',        hep: 'A',  renal: 'normal', preg: true,  age: 32 },
      { drug_code: 'PEN_G',         hep: 'A',  renal: 'normal', preg: false, age: 45 },
      { drug_code: 'VANCO_1G',      hep: 'A',  renal: 'severe', preg: false, age: 70 },
      { drug_code: 'CISPLATIN_50',  hep: 'C',  renal: 'normal', preg: false, age: 60 },
      { drug_code: 'IBUPROFEN_400', hep: 'A',  renal: 'normal', preg: false, age: 4 },
      { drug_code: 'ATORVA_20',     hep: 'A',  renal: 'severe', preg: false, age: 65 },
      { drug_code: 'METRONID_500',  hep: 'A',  renal: 'normal', preg: true,  age: 28, trimester: 1 },
      { drug_code: 'DIGOX_025',     hep: 'A',  renal: 'normal', preg: false, age: 72 },
      { drug_code: 'PACLITAX_300',  hep: 'A',  renal: 'normal', preg: false, age: 50 },
      { drug_code: 'TACRO_1',       hep: 'A',  renal: 'normal', preg: false, age: 40 },
      { drug_code: 'CYCLO_500',     hep: 'B',  renal: 'normal', preg: false, age: 58 },
      { drug_code: 'MEROPENEM_500', hep: 'A',  renal: 'normal', preg: false, age: 50 },
    ];
    const spec = pick(positiveSpecs);
    drug = DRUGS.find((d) => d.drug_code === spec.drug_code)!;
    department = pick(['ICU', 'INTERNAL', 'INFECTIOUS', 'OBSTETRICS', 'PEDIATRICS', 'CARDIOLOGY', 'ONCOLOGY', 'NEPHROLOGY', 'SURGERY', 'EMERGENCY']) as string;
    hepatic = spec.hep as string;
    renal   = spec.renal as string;
    pregnancy = spec.preg as boolean;
    age = spec.age;
    trimester = (spec as any).trimester ?? 0;
    if (drug.drug_code === 'PEN_G') {
      allergy = [{ drug_code: 'PEN_G', atc_prefix: 'J01C', reaction: '皮疹' }];
    }
    positiveCount++;
  } else {
    // 负例：偏好不触发规则的基线参数
    // 偶尔混入一点边缘参数以增加多样性（不计入正例）
    if (rand() < 0.08) renal = pick(RENAL_EDGE as unknown as string[]);
    if (rand() < 0.05) hepatic = pick(HEPATIC_EDGE as unknown as string[]);
    if (rand() < 0.05) pregnancy = true;
  }

  const drugBody = {
    code: drug.drug_code,
    name: drug.name,
    atc_code: drug.atc_code,
    category: drug.category,
    severity: drug.severity,
    dose_unit: drug.dose_unit,
  };
  const patient = {
    patient_hash: `p_${(i + 1).toString(16).padStart(4, '0')}aabbccddeeff`,
    age,
    weight_kg: weightKg,
    height_cm: heightCm,
    serum_creatinine_mg_dl: serumCr,
    renal_function: renal,
    hepatic_function: hepatic,
    pregnancy,
    trimester: trimester || undefined,
    allergy,
    history,
  };
  const order = {
    id: `ORD_${(i + 1).toString().padStart(4, '0')}`,
    patient_hash: patient.patient_hash,
    department,
    drug_code: drug.drug_code,
    dose: { value: randFloat(100, 2000), unit: drug.dose_unit, per: 'dose' },
    payer: 'self',
    ts: new Date(2026, 4, 1 + (i % 28), 8 + (i % 10), (i * 7) % 60).toISOString(),
    patient_ctx: patient,
    drug: drugBody,
  };
  orders.push(order as any);
}

// ─── 写盘 ─────────────────────────────────────────────────────────
mkdirSync(join(FIX_DIR, 'orders'), { recursive: true });
mkdirSync(join(FIX_DIR, 'rules'), { recursive: true });

writeFileSync(join(FIX_DIR, 'drugs.json'), JSON.stringify(DRUGS, null, 2));
writeFileSync(join(FIX_DIR, 'departments.json'), JSON.stringify(DEPARTMENTS, null, 2));
writeFileSync(
  join(FIX_DIR, 'rules', 'rules.json'),
  JSON.stringify(RULES.map(renderRule), null, 2),
);

// 计算 ground_truth 并写
const groundTruthLines: string[] = ['order_id,drug_code,department,expected_verdict,expected_rule_id'];
let blockN = 0, warnN = 0, infoN = 0, passN = 0;
for (const o of orders) {
  const v = expectedVerdict(o, rulesByDrug);
  if (v.verdict === 'block') blockN++;
  else if (v.verdict === 'warn') warnN++;
  else if (v.verdict === 'info') infoN++;
  else passN++;
  groundTruthLines.push([o.id, o.drug_code, o.department, v.verdict, v.rule_id ?? ''].join(','));
}
writeFileSync(join(FIX_DIR, 'orders', 'ground_truth.csv'), groundTruthLines.join('\n') + '\n');

// 写 orders（去掉 patient_ctx / drug 冗余，保留 ctx 字段；test 用）
writeFileSync(
  join(FIX_DIR, 'orders', 'orders.json'),
  JSON.stringify(orders, null, 2),
);

const totalPositive = blockN + warnN + infoN;
const posRatio = (totalPositive / orders.length * 100).toFixed(1);
console.log(`drugs=${DRUGS.length} departments=${DEPARTMENTS.length} rules=${RULES.length} orders=${orders.length}`);
console.log(`verdict breakdown: block=${blockN} warn=${warnN} info=${infoN} pass=${passN} positive_rate=${posRatio}%`);