# rx-policy-station · shared/dsl

强类型 DSL schema + ajv 校验器。`schema/` 下七份 JSON Schema 定义规则体 / 药品 / 剂量 / 科室 / 患者 / 表达式 / 函数白名单的形状与单位约束。`validator.ts` 暴露 `validateRule / validateDrug / validateDose / validateDepartment / validatePatient / validateExpression / validateFunctionWhitelist`，统一返回 `{ok, errors[]}` 形态。

## 字段约定

| Schema | 关键约束 |
|---|---|
| `drug.json` | `drug_code` 院内编码（4–32 位大写字母数字下划线短横线）；`category` 含抗菌药 / 心血管 / 抗肿瘤等 12 类；`dose_unit` 必填，单位混用在 typecheck 阶段拒绝 |
| `dose.json` | `value > 0`；`unit ∈ {mg, g, ml, iu, ug, tablet, vial}`；`per ∈ {dose, day, h, kg, m2}`；可选 `max_per_period` 周期内上限 |
| `department.json` | `code` 全大写；`level ∈ {primary, secondary, tertiary}`（医保限用判定）；可选 `insurance_level ∈ {A, B, C}` |
| `patient_attr.json` | **必须**脱敏 — `patient_hash` 走 `^p_[a-f0-9]{16}$` 模式（禁止身份证 / 姓名 / 住院号）；`renal_function` 5 档；`hepatic_function` Child-Pugh A/B/C |
| `rule.json` | `id` 走 `R[0-9]{3,8}`；`category` 5 类（抗菌药分级 / 溶媒 / 剂量上限 / 特殊人群 / 医保限制）；`when` 受限 JSONLogic 子集；`knowledge_source` + `knowledge_version` 必填（用于知识库版本错配告警） |
| `expr.json` | 顶层 key 即节点：`{op,left,right}` / `{var}` / `{call,args?}` / `{and:[...]}` / `{or:[...]}` / `{not:...}` / 字面量；操作符白名单 `==/!=/>/>=/</<=/in/!in`；函数白名单 10 个；**禁止** eval / 闭包 / 动态属性名 |
| `function_whitelist.json` | 函数签名 + 返回类型 + 副作用标识；`side_effects ∈ {none, read_kb, read_patient_ctx}` |

## 单位约束（与 spec.md §3 对齐）

- **剂量单位**：drug.dose_unit 必须与 dose.unit 一致（typecheck 阶段检查，本校验器只做格式校验）
- **Cockcroft-Gault 公式输入**：`patient.weight_kg` + `patient.age` + `patient.serum_creatinine_mg_dl`
- **CKD 分期阈值**：eGFR ≥90 normal / 60–89 mild / 30–59 moderate / 15–29 severe / <15 esrd
- **ATC 编码**：5 位 `[A-Z][0-9]{2}[A-Z0-9]{4}`，分类前缀匹配走前 3–4 位

## 使用方式

```ts
import { validateRule, validatePatient } from '@rxps/shared';

const r = validateRule(ruleJson);
if (!r.ok) {
  for (const e of r.errors) {
    console.error(`${e.path} :: ${e.code} :: ${e.message}`);
  }
}
```

## 与后续模块的关系

- **task 7 parser/typecheck**：以本 schema 为输入，做 AST 解析 + 类型统一 + 函数签名匹配
- **task 8 函数实现**：按 `function_whitelist.json.functions[]` 注册实现，`side_effects` 决定是否需要知识库 / 患者 ctx
- **task 14 端到端 demo**：`bin/rxpc validate <rule.json>` 走 schema → parser → typecheck → evaluate

## 测试

```
npx vitest run src/dsl/__tests__/schema-shape.test.ts
```

覆盖 14 条：ajv 加载 / valid 全过 / invalid 全拒 / 错误结构稳定 / 跨 schema 一致性（function_whitelist ⊆ expr.fn_call.enum）。