/**
 * verify-samples.ts — 校验 generate-samples 输出物的字段完整性与配额
 *
 * 通过标准：
 *   1) 4 份 JSON + ground_truth.csv 都存在
 *   2) drugs=30、departments=10、rules=50、orders=200
 *   3) 每个对象的字段与 spec.md §3 关键字段对齐
 *   4) ground_truth 中正例率（block + warn）∈ [10%, 20%]（目标 15% ±5%）
 *   5) rules 覆盖 5 个 category
 *   6) 每条 order 的 drug_code / department_code 都在对应的字典中
 *
 * 运行：  npx tsx scripts/verify-samples.ts
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLE_DIR = join(__dirname, '..', 'data', 'samples');

const EXPECT = {
  drugs: 30,
  departments: 10,
  rules: 50,
  orders: 200,
  positive_pct_min: 10,
  positive_pct_max: 20,
} as const;

const REQUIRED_RULE_CATEGORIES = [
  'antibiotic_tier',
  'solvent',
  'dose_limit',
  'special_population',
  'insurance_restriction',
] as const;

const errors: string[] = [];
const warnings: string[] = [];

function check(cond: boolean, msg: string, ctx?: string) {
  if (!cond) {
    const tag = ctx ? `[${ctx}] ` : '';
    errors.push(`${tag}${msg}`);
    console.error(`✗ ${tag}${msg}`);
  } else {
    console.log(`✓ ${msg}`);
  }
}

function warn(cond: boolean, msg: string) {
  if (!cond) {
    warnings.push(msg);
    console.warn(`⚠ ${msg}`);
  } else {
    console.log(`✓ ${msg}`);
  }
}

// ---------- 文件存在性 ----------
const FILES = {
  drugs: join(SAMPLE_DIR, 'drugs.json'),
  departments: join(SAMPLE_DIR, 'departments.json'),
  rules: join(SAMPLE_DIR, 'rules.json'),
  orders: join(SAMPLE_DIR, 'orders.json'),
  ground_truth: join(SAMPLE_DIR, 'ground_truth.csv'),
};

for (const [name, p] of Object.entries(FILES)) {
  check(existsSync(p), `${name} exists at ${p}`);
}

if (errors.length > 0) {
  console.error(`\n缺失文件，提前终止。`);
  process.exit(1);
}

// ---------- 加载并校验结构 ----------
const drugs = JSON.parse(readFileSync(FILES.drugs, 'utf8'));
const departments = JSON.parse(readFileSync(FILES.departments, 'utf8'));
const rules = JSON.parse(readFileSync(FILES.rules, 'utf8'));
const orders = JSON.parse(readFileSync(FILES.orders, 'utf8'));
const gtCsv = readFileSync(FILES.ground_truth, 'utf8');

const DRUG_FIELDS = ['drug_code', 'name', 'category', 'severity', 'default_dose_unit'];
const DEPT_FIELDS = ['department_code', 'name', 'category'];
const RULE_FIELDS = [
  'id', 'name', 'category', 'severity', 'expression_json',
  'target_codes', 'target_departments', 'effective_from',
  'requires_signoff', 'knowledge_source', 'knowledge_version',
];
const ORDER_FIELDS = [
  'order_id', 'patient_hash', 'drug_code', 'dose', 'unit',
  'department_code', 'renal_function', 'hepatic_function',
  'age', 'weight', 'serum_creatinine', 'pregnancy',
  'allergy', 'history', 'expected_verdict', 'triggering_rule_ids', 'reason',
];

function pickFields<T>(arr: unknown[], fields: readonly string[], ctx: string): T[] {
  return arr.map((item: any, idx: number) => {
    for (const f of fields) {
      if (!(f in item)) {
        errors.push(`${ctx}[${idx}] 缺少字段 ${f}`);
      }
    }
    return item;
  });
}

console.log('\n─── 1. 数量配额 ───');
check(drugs.length === EXPECT.drugs, `drugs 数量 = ${drugs.length} (期望 ${EXPECT.drugs})`, 'drugs');
check(departments.length === EXPECT.departments, `departments 数量 = ${departments.length} (期望 ${EXPECT.departments})`, 'depts');
check(rules.length === EXPECT.rules, `rules 数量 = ${rules.length} (期望 ${EXPECT.rules})`, 'rules');
check(orders.length === EXPECT.orders, `orders 数量 = ${orders.length} (期望 ${EXPECT.orders})`, 'orders');

console.log('\n─── 2. 字段完整性 ───');
pickFields(drugs, DRUG_FIELDS, 'drug');
pickFields(departments, DEPT_FIELDS, 'dept');
pickFields(rules, RULE_FIELDS, 'rule');
pickFields(orders, ORDER_FIELDS, 'order');

console.log('\n─── 3. 正例率（block + warn）───');
const blockCount = orders.filter((o: any) => o.expected_verdict === 'block').length;
const warnCount = orders.filter((o: any) => o.expected_verdict === 'warn').length;
const passCount = orders.filter((o: any) => o.expected_verdict === 'pass').length;
const posPct = ((blockCount + warnCount) / orders.length) * 100;
console.log(`  block=${blockCount}, warn=${warnCount}, pass=${passCount}, 拦截率=${posPct.toFixed(1)}%`);
check(
  posPct >= EXPECT.positive_pct_min && posPct <= EXPECT.positive_pct_max,
  `拦截率 ${posPct.toFixed(1)}% ∈ [${EXPECT.positive_pct_min}%, ${EXPECT.positive_pct_max}%]`,
);

console.log('\n─── 4. 规则分类覆盖 ───');
const seenCats = new Set<string>(rules.map((r: any) => r.category));
for (const c of REQUIRED_RULE_CATEGORIES) {
  check(seenCats.has(c), `category=${c} 存在`, 'rules');
}

console.log('\n─── 5. 外键一致性 ───');
const drugCodes = new Set<string>(drugs.map((d: any) => d.drug_code));
const deptCodes = new Set<string>(departments.map((d: any) => d.department_code));
const ruleIds = new Set<string>(rules.map((r: any) => r.id));

let badOrders = 0;
for (const o of orders as any[]) {
  if (!drugCodes.has(o.drug_code)) badOrders++;
  if (!deptCodes.has(o.department_code)) badOrders++;
  for (const rid of o.triggering_rule_ids ?? []) {
    if (!ruleIds.has(rid)) badOrders++;
  }
}
check(badOrders === 0, `orders 中外键全部对齐（发现 ${badOrders} 处错误）`);

console.log('\n─── 6. ground_truth.csv 一致性 ───');
const gtLines = gtCsv.trim().split('\n');
const header = gtLines[0];
check(header.startsWith('order_id,expected_verdict'), `CSV 表头正确 (${header.slice(0, 40)}...)`);
check(gtLines.length === orders.length + 1, `CSV 行数 = ${gtLines.length - 1} (期望 ${orders.length})`);
const orderIds = new Set<string>(orders.map((o: any) => o.order_id));
let csvMissing = 0;
for (let i = 1; i < gtLines.length; i++) {
  const oid = gtLines[i].split(',')[0];
  if (!orderIds.has(oid)) csvMissing++;
}
check(csvMissing === 0, `CSV 中 order_id 全部对应 (${csvMissing} 处缺失)`);

console.log('\n─── 7. 脱敏合规 ───');
const patientHashRe = /^[0-9a-f]{16}$/;
const allHashOk = orders.every((o: any) => patientHashRe.test(o.patient_hash));
warn(allHashOk, '每条 order 的 patient_hash 是 16 位 hex（脱敏指纹）');

const realPatientFields = orders.every(
  (o: any) => !('patient_name' in o) && !('patient_id' in o) && !('inpatient_no' in o),
);
check(realPatientFields, '样例数据不含 patient_name / patient_id / inpatient_no（真实患者字段）');

console.log('\n─── 8. 表达/参数一致性 ───');
// 规则 expression 必须可序列化 JSON
const allExprValid = rules.every((r: any) => {
  try {
    JSON.stringify(r.expression_json);
    return true;
  } catch {
    return false;
  }
});
check(allExprValid, '每条规则的 expression_json 可序列化');

// 汇总
console.log('\n═══════════════════════════════════════════════════');
if (errors.length === 0) {
  console.log(`✓ verify-samples 通过（${warnings.length} 个警告）`);
  process.exit(0);
} else {
  console.error(`✗ verify-samples 失败：${errors.length} 个错误`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
