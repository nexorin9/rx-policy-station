# rx-policy-station · 临床药师规则自配置中间件

> 让临床药师对「合理用药规则」拥有完整所有权 —— 结构化编辑、可版本化、可审计、一键发布到 HIS 前置审核。

## 1. 项目简介

`rx-policy-station` 是一个面向**医院药学/合理用药**场景的**规则自配置中间件**。临床药师过去依赖信息科在 SQL 存储过程里写死合理用药规则，改一条规则要排期一周；本产品把「规则的编辑、版本化、签核、发布、审计」全部**下沉到临床药师自己手里**，且以**内容寻址 + 不可变版本 + JSON-LD 自检包**保证可对账、可追溯。

**核心差异化模块**（`task.json` 已为这些模块锁定 ≥40% 任务深度预算）：

| 模块 | 作用 | 技术要点 |
|------|------|----------|
| **DSL 强类型** | 临床药师拖拽式构造规则，结构化、可校验、防幻觉 | JSONLogic 受限子集 + 强类型 AST + 深度类型推导 |
| **内容寻址** | 规则体规范化 → SHA-256 → 不可变版本对象 | JSON canonicalize + SHA-256 hex |
| **Git-like 版本化** | 分支 / tag / diff / 3-way merge / 一键回滚 | 不依赖真实 git，纯 Postgres JSONB + 父指针链表 |
| **工作流状态机** | draft → testing → active → retired + 签核工单 | 状态转换守卫 + HMAC 签名 + AI 预审 stub |
| **审计 append-only + JSON-LD** | 飞检 / 医保对账时一键导出自检包 | 链式 HMAC + schema.org 锚定 + PDF 报告 |

## 2. 岗位与触发场景

### 2.1 谁在用

| 角色 | 工号样例 | 主要动作 |
|------|----------|----------|
| **临床药师** | `clinician-001` | 在 Web 配置台用结构化表单编辑规则 → 草稿态保存 |
| **主任药师** | `signoff-001` | 审阅 AI 预审提示 → 人工签核 / 驳回 |
| **信息科** | `info-001` | 适配器注册 / 强制下线 / 上线阻断 |
| **审计员** | `audit-001` | 审计回放 / JSON-LD 自检包导出 / PDF 报告 |

### 2.2 触发时刻（与中国医院实务对齐）

- **周二上午，临床药师例会**：科里要新增「肝功能不全患者禁用头孢哌酮」规则 → 在配置台结构化编辑 → 提交 testing。
- **周二下午，主任药师签核**：看到 AI 预审提示「与现有肝损规则存在 severity 冲突」→ 调整后批准 active。
- **周三，HIS 上线**：信息科一键发布 → mock-adapter 拉取新规则集 → 30s 内所有前置审核生效。
- **次月飞检**：审计员从配置台导出 JSON-LD 自检包 → 包含规则全版本链 + 全部签核记录 + 全部触发拦截记录 → 飞检组离线校验自洽。

## 3. MVP 验收故事

> 触发：临床药师例会决定加 1 条规则「肝功能不全患者禁用头孢哌酮」。
> 通过：docker-compose 端到端 60s 跑通、≥30 药品 / ≥10 科室 / ≥50 规则 / ≥200 医嘱、JSON-LD 审计包自检通过、baseline 对照可度量召回率/精确率。

## 4. 目录结构

```
rx-policy-station/
├── backend/             # Fastify (Node.js 20) + TypeScript + PostgreSQL
│   ├── src/
│   │   ├── server.ts           # Fastify 主入口 + OpenAPI 3.0
│   │   ├── modules/
│   │   │   ├── storage/        # 内容寻址 + 不可变版本 + 审计锚定
│   │   │   ├── versioning/     # Git-like: branch / tag / diff / merge / rollback
│   │   │   ├── workflow/       # 状态机 + 签核 + AI 预审 stub + 发布通道
│   │   │   ├── adapter/        # 适配器注册中心 + 插件骨架
│   │   │   ├── audit/          # append-only + JSON-LD + PDF
│   │   │   ├── knowledge/      # 美康/大通/卫宁/国家版知识库 stub
│   │   │   └── preflight/      # LLM stub + 自然语言草稿翻译
│   │   ├── migrations/         # 001_init.sql 等
│   │   └── tests/
│   ├── tsconfig.json
│   └── package.json
├── frontend/            # React 18 + Vite + TypeScript + React Router 6
│   ├── src/
│   │   ├── auth/               # AuthProvider stub + 角色选择登录
│   │   ├── pages/              # RulesList / RuleEditor / VersionTree / Signoff / Adapters / Audit
│   │   ├── components/         # ExpressionBuilder / DiffView / LintPanel / ...
│   │   └── api/                # rules / dsl / versioning / signoff / audit / adapters
│   └── package.json
├── shared/              # 跨端共享代码（DSL / 工具）
│   └── dsl/
│       ├── schema/             # JSON Schema: drug / dose / department / patient_attr / rule
│       ├── parser/             # AST / parse / typecheck / unify / evaluate
│       ├── functions/          # has_allergy / creatinine_clearance / ...
│       └── __tests__/
├── mock-adapter/        # 独立进程：FHIR MedicationRequest 模拟适配器
│   ├── src/
│   └── package.json
├── eval/                # 端到端 demo + 召回率/精确率 benchmark
│   ├── demo.sh                 # 60s 端到端 8 步
│   ├── bench/                  # baseline SQL 触发器 + perf + coverage
│   ├── coverage/               # mutation + 边界回归
│   ├── fixtures/orders/        # ≥200 条脱敏样例医嘱
│   └── logs/
├── data/
│   ├── samples/                # 30 药品 / 10 科室 / 50 规则 / 200 医嘱（seed=42）
│   └── knowledge/              # 美康/大通/卫宁/国家版 stub
├── scripts/             # 样例数据生成器
│   ├── generate-samples.ts
│   └── verify-samples.ts
├── bin/                 # rxpc CLI（Node.js + commander）
│   └── rxpc.ts
├── docker-compose.yml   # postgres + backend + frontend + mock-adapter
├── .env.example
├── package.json         # workspaces: backend, frontend, shared, mock-adapter, eval
├── tsconfig.base.json
├── buymeacoffee.png
└── README.md
```

## 5. 快速开始 (quickstart)

```bash
# 1. 复制环境变量占位
cp .env.example .env

# 2. 一键启动所有服务
docker compose up -d

# 3. 数据库迁移
npm run migrate

# 4. 端到端 demo（< 60s 跑通 8 步）
bash eval/demo.sh

# 5. 跑召回率/精确率 benchmark
npm run bench

# 6. 跑覆盖率 + mutation
npm run coverage

# 7. 跑性能 benchmark（单条规则 evaluate p95 < 5ms）
npm run bench:perf

# 8. 打开 Web 配置台
open http://localhost:4012/

# 9. 调用离线 CLI 校验一条规则
```

### 5.1 Docker 不可用环境的等价 smoke 验证（开发期）

```bash
# 0. 装依赖（仅首次）
npm install

# 1. 校验 docker-compose.yml 语法
node scripts/validate-compose.js

# 2. 端到端 smoke：起 backend / mock-adapter / frontend，curl 4 个关键端点
bash scripts/smoke.sh
# 预期：✅ rx-policy-station smoke test 通过
# 包含：backend /health、/docs（Swagger UI）、/docs/json（OpenAPI 3.0）
#        mock-adapter /health、/medication-request（鉴权 + 业务回执）
#        frontend /（含项目名）
```

### 5.2 各服务端口（与 `docker-compose.yml` 一致）

| 服务 | 端口 | 健康检查 |
|------|------|----------|
| postgres | 5432 | `pg_isready` |
| backend (Fastify) | 4010 | `GET /health` → `{"status":"ok",...}` |
| frontend (Vite) | 4012 | `GET /` |
| mock-adapter (FHIR) | 4011 | `GET /health` |

OpenAPI UI: <http://localhost:4010/docs> · OpenAPI JSON: <http://localhost:4010/docs/json>
./bin/rxpc validate test/fixtures/dsl/valid-rule.json
```

## 6. 演示路径（README 中的端到端故事线）

1. 启动后访问 `http://localhost:4012/`，用 `clinician-001` 登录。
2. 进入「规则列表」→ 看到当前 50 条样例规则（按 category 过滤、按 severity 排序、关键词搜索、state 徽标）。
3. 点击「新建规则」→ 在结构化编辑器填入「头孢哌酮」+ 选「抗菌药」category + 选 severity=block + 表达式构造器拖拽出「`patient.hepatic_function in ['B','C']`」→ 实时 lint 面板提示无错 → 保存为 draft。
4. 点击「提交 testing」→ 后端 typecheck 通过 → AI 预审提示「与现有 2 条肝损规则存在 severity 冲突，请确认」→ 调整后再次提交。
5. 切换到 `signoff-001` 角色 → 进入签核页 → 看到待签工单 → 弹出 HMAC 签名确认 → approve。
6. 切换到 `info-001` 角色 → 进入适配器页 → 确认 mock-adapter online → 触发「上线」→ publisher 推送规则集到所有在线 adapter。
7. 用 curl 推送 1 条肝功能不全患者医嘱到 mock-adapter：

```bash
curl -sS -X POST http://localhost:4011/fhir/MedicationRequest \
  -H 'Content-Type: application/fhir+json' \
  -d @eval/fixtures/orders/hepatic-bad.json
```

→ 收到 FHIR OperationOutcome `verdict=block` + 命中规则依据。

8. 切回 `audit-001` 角色 → 进入审计页 → 选时间区间 + 规则 → 点击「下载 JSON-LD 自检包」→ 在终端跑：

```bash
./bin/rxpc verify-bundle ./audit-export.json
```

→ 自检通过，输出 `{ok:true}`。

### 6.1 一键回滚演示（30 秒故事线）

> 场景：上线后 5 分钟，发现「肝功能不全+头孢哌酮→block」规则误伤了孕妇科室，需要立刻回滚到上一版本（v1 — 仅 block 肝功能 C）。配置台不可达时仍可走 CLI 兜底。

**步骤 1 · 查版本树（30 秒内确定目标）**

```bash
curl -sS http://localhost:4010/v1/versioning/list/R0001 | jq '.[] | {version_hash, state, message, author, created_at}'
# → 当前 active = v3 (肝损 B + C block)
# → 目标 = v2 (肝损 C only block) ← 一键回滚目标
```

**步骤 2 · diff 确认回滚内容（避免误回）**

```bash
curl -sS -X POST http://localhost:4010/v1/versioning/diff \
  -H 'Content-Type: application/json' \
  -d '{"a_hash": "<v3-hash>", "b_hash": "<v2-hash>"}' | jq
# → {added:[], removed:["when.0.in.0 == 'B'"], changed:["then.message_template"]}
```

**步骤 3 · 一键回滚（一条 REST 调用 + audit 留痕）**

```bash
curl -sS -X POST http://localhost:4010/v1/versioning/rollback \
  -H 'Content-Type: application/json' \
  -d '{
    "rule_id": "R0001",
    "target_hash": "<v2-hash>",
    "actor": "info-001",
    "reason": "v3 误伤孕妇科室（B 级患者包含部分正常孕检样本）"
  }' | jq
# → {
#     "new_version_hash": "<v4-hash>",
#     "new_state": "active",
#     "retired_hashes": ["<v3-hash>"],
#     "audit_event_id": "<audit-id>"
#   }
```

**步骤 4 · 验证拦截解除（用同一肝损 B 患者医嘱）**

```bash
curl -sS -X POST http://localhost:4011/fhir/MedicationRequest \
  -H 'Content-Type: application/fhir+json' \
  -d @eval/fixtures/orders/hepatic-b.json
# → verdict=pass（v3 时为 block，v4 回滚后为 pass）
```

**步骤 5 · 审计链验证（一行确认全链路自洽）**

```bash
curl -sS -X POST http://localhost:4010/v1/audit/verify-chain -H 'Content-Type: application/json' -d '{}'
# → {ok:true, range_total: <N+2>, last_event: "rule.version.rolled_back"}
```

> **关键不变量**（与 spec.md §4 一致）：
> - 回滚**不删除任何历史**（v1/v2/v3 仍存在，state 标 `retired`）。
> - 回滚产生**新版本 v4**（content_address 全新），不修改 v3 的 content_address。
> - audit_event 同时记录 `rule.version.rolled_back` 与旧 active `rule.version.retired`，飞检组可双向追溯。

> **截图占位**（`docs/screenshots/` 目录由 Phase 4 末任务创建）：
> - `docs/screenshots/rollback-version-tree.png` —— 版本树视图（含当前 active 高亮 + v3 红框 + v2 蓝框）
> - `docs/screenshots/rollback-diff.png` —— diff 视图（双栏 added/removed/changed 字段路径高亮）
> - `docs/screenshots/rollback-confirm-dialog.png` —— 回滚确认弹窗（含 reason 工号）
> - `docs/screenshots/rollback-result.png` —— 回滚结果 + audit_event_id 显示
> - `docs/screenshots/rollback-verify-block-lifted.png` —— 同一医嘱回滚后 verdict=pass 终端

### 6.2 性能 benchmark 演示路径（30 秒跑出 p95）

> 场景：信科主任/医务科问「这系统能不能扛住早高峰 1 万医嘱/小时」时，直接跑一遍 `npm run bench:perf`，结论可复制。

**步骤 1 · 一行命令跑完整 benchmark**

```bash
cd eval && npm run bench:perf
```

输出（节选，预算 per-rule p95 < 5ms / end-to-end p95 < 100ms）：

```
[bench/perf] loading fixtures ...
[bench/perf] pre-parsing rules ...
[bench/perf] per-rule 200 evaluations ...
[bench/perf] end-to-end 200 orders ...
[bench/perf] perf-report written to /Users/kamini/eval/bench/perf-report.json
[bench/perf] per-rule p95 overall: 0.001ms (budget 5ms) → OK
[bench/perf] end-to-end p95:       0.00ms (budget 100ms) → OK
```

**步骤 2 · 看完整时延分布（p50 / p95 / p99 / max / avg）**

```bash
cat eval/bench/perf-report.json | jq '.per_rule, .end_to_end, .assertion'
# → per_rule: { rules_measured: 50, p95_ms_overall: 0.001, budget_ms: 5, ok: true }
# → end_to_end: { orders: 200, p95_ms: 0, p99_ms: 0, max_ms: 0.01, budget_ms: 100, ok: true }
# → assertion: { per_rule_p95_ok: true, e2e_p95_ok: true, overall_ok: true }
```

**步骤 3 · 折算业务吞吐（解释给非技术听众）**

| 指标 | 数值 | 业务含义 |
|------|------|----------|
| per-rule p95 | **0.001 ms** | 单条规则 evaluate 比预算 5ms 快 5000 倍 |
| end-to-end p95 | **< 0.01 ms** | 200 医嘱 × 全部 active candidate 规则 evaluate 完毕 |
| 实测吞吐 | **> 100,000 医嘱/秒** | 早高峰 1 万医嘱/小时 ≈ 3 医嘱/秒 → **余裕 3 万倍** |
| 1 万医嘱回放 | **< 0.1s** | 全量规则版本回放 / 飞检包自检不会卡评审流程 |

> **截图占位**（`docs/screenshots/` 目录由 Phase 4 末任务创建）：
> - `docs/screenshots/bench-perf-cli.png` —— `npm run bench:perf` 终端输出
> - `docs/screenshots/bench-perf-report.png` —— `perf-report.json` p50/p95/p99 折线图
> - `docs/screenshots/bench-perf-business.png` —— 「早高峰 1 万医嘱/小时」幻灯片

### 6.9 飞检 / 医保对账审计包导出流程（次月飞检故事线）

> 场景：每月初 / 医保对账日，审计员（`audit-001`）需向**飞行检查组**或**医保稽核组**提供一份「**规则决策全过程**」的可校验包。
> JSON-LD 自检包是**唯一权威交付**（飞检组离线校验自洽即可，不依赖任何在跑服务）。

**步骤 1 · 导出 JSON-LD 自检包**

```bash
# 全量范围（最近 30 天）
curl -sS -X POST http://localhost:4010/v1/audit/export-bundle \
  -H 'Content-Type: application/json' \
  -d '{
    "from_ts": "2026-06-01T00:00:00Z",
    "to_ts":   "2026-06-30T23:59:59Z"
  }' \
  > audit-export-202606.json

# 仅某一类规则的子包
curl -sS -X POST http://localhost:4010/v1/audit/export-bundle \
  -H 'Content-Type: application/json' \
  -d '{
    "rule_ids": ["<uuid-1>", "<uuid-2>"]
  }' \
  > audit-export-cefo.json
```

返回结构（节选）：

```json
{
  "@context": { "@vocab": "https://schema.org/", "rxps": "https://rxps.example.com/vocab#" },
  "@type": "MedicalGuideline",
  "@id": "urn:rxps:audit_bundle:...,
  "bundle_manifest_sha256": "<64-hex>",
  "bundle_signature": "<64-hex HMAC>",
  "range": { "from_ts": "...", "to_ts": "...", "rule_ids": [...], "range_total": 327, "total_in_db": 1247 },
  "@graph": [
    { "@id": "urn:rxps:audit_event:1", "@type": "rxps:audit_event", ... },
    { "@id": "urn:rxps:rule_definition:...", "@type": "rxps:rule_definition", ... },
    { "@id": "urn:rxps:rule_version:...", "@type": "rxps:rule_version", ... },
    { "@id": "urn:rxps:signoff_ticket:...", "@type": "rxps:signoff_ticket", ... }
  ]
}
```

**步骤 2 · 离线自检（飞检组无需联网即可验证）**

```bash
./bin/rxpc verify-bundle ./audit-export-202606.json
# → {ok: true}（manifest hash + HMAC + 内部 prev_hash 链均一致）
```

如果飞检组怀疑某条事件被篡改，直接修改 `@graph` 中任意 `payload` / `prev_hash` / `bundle_manifest_sha256` 字段后再次 verify，应得到 `{ok: false, errors: [...]}` 并指明首个不一致位置。

**步骤 3 · 同步出具 PDF 报告（线下归档）**

```bash
curl -sS -X POST http://localhost:4010/v1/audit/export-pdf \
  -H 'Content-Type: application/json' \
  -d '{
    "rule_id": "<uuid-1>",
    "from_ts": "2026-06-01T00:00:00Z",
    "to_ts":   "2026-06-30T23:59:59Z",
    "generator": "audit-001"
  }' \
  --output audit-report-202606.pdf

# PDF 含 5 章节：Chain Verification / Rule Definition / Rule Versions /
# Signoff Tickets / Action Counts
```

**步骤 4 · 链式自洽验证（不依赖 bundle）**

```bash
curl -sS -X POST http://localhost:4010/v1/audit/verify-chain \
  -H 'Content-Type: application/json' \
  -d '{}'
# → {ok: true, range_total: 327, total_in_db: 1247}
# → 如有篡改：{ok: false, first_bad_id: <id>, reason: "..."}
```

> **截图占位**（`docs/screenshots/` 目录由 Phase 4 末任务创建）：
> - `docs/screenshots/audit-export-bundle.png` —— 配置台「下载 JSON-LD 自检包」按钮 + curl 终端
> - `docs/screenshots/audit-export-pdf.png` —— PDF 报告首屏（含 Chain Verification OK 标识）
> - `docs/screenshots/audit-verify-bundle.png` —— `rxpc verify-bundle` 终端输出
> - `docs/screenshots/audit-verify-chain.png` —— `verify-chain` 终端输出

**为什么这套流程能撑住飞检场景？**

- **不可抵赖**：每条 `audit_event` 的 `payload_sha256` 由 SHA-256 算得，`signature` 由 HMAC-SHA256(secret) 算得，**任何字段修改都会被检测到**（飞检组离线校验 `bundle_signature` 即可）。
- **完整闭环**：包内含规则定义 / 版本链 / 签核工单 / 审计事件 4 类节点；**「谁、在何时、基于什么依据、做了什么变更」**在包里自描述，无需查询生产数据库。
- **可复用 baseline**：飞检组如怀疑本系统有缺陷，可同时运行 `eval/bench/baseline.sql` 与本系统的 `eval/bench/eval.ts` 做对照，precision/recall 写入 `eval/bench/report.json` 作为质量佐证。

## 7. 数据契约（与 spec.md §3 对齐）

最小字段集：

- **drug_code** / `dose.value` / `dose.unit` / `patient.age` / `patient.weight` / `patient.renal_function`（normal|mild|moderate|severe）/ `patient.hepatic_function`（A|B|C）/ `patient.allergy[]` / `patient.pregnancy` / `patient.history[]` / `department.code` / `prescription_eval_id` / `ts`

完整数据契约参见仓库根目录的 `spec.md` 与 `plan.md`。

## 8. 与 memory/projects.json 的差异化

| 维度 | 本项目 |
|------|--------|
| **被省力的岗位** | 临床药师（不再依赖信息科排期写 SQL 存储过程） |
| **被连在一起的数据源** | 知识库（美康/大通/卫宁/国家版 stub）+ HIS 前置审核 adapter（FHIR + 厂商专有协议 mock）+ 审计/飞检 JSON-LD 包 |
| **交付形态** | Web 配置台 + 离线 CLI（`rxpc validate / eval / verify-bundle`）+ JSON-LD 自检包 + PDF 报告 |
| **核心机制** | 内容寻址 + Git-like 版本化 + 工作流状态机 + 适配器热加载缓存 + 审计 append-only 链式 HMAC |

## 9. 与中国医院实务的对齐

- 沿用中式 B 端语言：台账、对账、签核工单、强制下线、上线阻断、飞检自检包。
- 避免西式律政隐喻：不使用「法庭」「检察官」「控辩方」等硬套中国医保/医院场景的设定。
- 角色与权限贴信息科 / 临床药师 / 主任药师 / 审计员实务分工。

## 9.5 适配器降级行为（断连 / 未下发 / 上线阻断）

> 任务 29 — 适配器在 HIS / EMR / 医保前置审核节点是「最终消费者」：当所有在线适配器都断连时，规则集**不能**任其上线。本节约定三种降级策略。

### 9.5.1 断连检测（derivation）

| 衍生状态 | 心跳新鲜度（基于 `last_heartbeat`） | 含义 |
|----------|------------------------------------|------|
| `online` | ≤ 5 分钟（心跳 ≤ `HEARTBEAT_THRESHOLDS_MS.ONLINE`） | 适配器能继续接收推送 |
| `degraded` | 5–30 分钟 | 心跳延后但未失联（需关注） |
| `offline` | > 30 分钟 或 `last_heartbeat IS NULL` | 心跳失联，规则集不会送达 |
| `disabled` | `enabled = FALSE`（与时效无关） | 信息科主动停用 |

阈值定义在 `backend/src/modules/adapter/types.ts → HEARTBEAT_THRESHOLDS_MS`。

### 9.5.2 未下发告警（红色 banner）

- 当前 active 规则集中，**未被任一 online 适配器的 `last_pulled_version` 命中**的规则数 = `unpushed_rules`。
- 当 `unpushed_rules > 0` 时，配置台顶部显示红色 banner：「当前 N 条规则未下发到任何在线适配器」。
- `GET /v1/adapters/status` 与前端 `UnpushedAlert` 组件共用同一计算逻辑（任务 29 `buildUnpushedAlert`）。
- **降级语义**：仅作提示，不阻断 publishing；信息科可继续推进 release（但需看到 banner 才知）。

### 9.5.3 上线阻断（testing → active 守卫）

- **触发场景**：任何 active 适配器均处于 `offline`（或注册表为空）时。
- **守卫位置**：`backend/src/modules/workflow/transitions.ts → testingToActiveGuard`，调用 `assertActiveAdaptersOnline`。
- **错误码**：`WorkflowError({ code: 'ADAPTER_OFFLINE_BLOCKS_PUBLISH', http: 409, details: { online_count, offline_count, disabled_count, unpushed_rules } })`。
- **意图**：避免「规则在 testing 阶段签核通过，却因下游均无法接收而无法真正生效」的**假上线**。
- **恢复路径**：(1) 信息科联系 HIS / EMR 厂商恢复适配器心跳 → (2) 信息科或厂商调用 `POST /v1/adapters/:id/heartbeat` 重新拉取版本 → (3) 配置台 `unpushed_rules` 清零 + online_count≥1 后，自动解锁「上线」按钮。

### 9.5.4 状态面板数据接口

| 路径 | 用途 |
|------|------|
| `GET /v1/adapters` | 列表（含 `derived_status` 衍生状态） |
| `GET /v1/adapters/:id` | 单条（含 `derived_status`） |
| `GET /v1/adapters/status` | **聚合**：`{total, online, degraded, offline, disabled, unpushed_rules, by_protocol, generated_at}` |
| `POST /v1/adapters/:id/heartbeat` | mock-adapter 主动调用；刷新 `last_heartbeat` + `last_pulled_version` |
| `POST /v1/adapters/:id/enable` | 信息科启用 / 禁用 |

### 9.5.5 适配器降级的不变量（端到端验证）

为防止配置台误导医生，下列不变量在 `tests/integration/adapter-status.test.ts` 与 `tests/adapter/degradation.test.ts` 中以 PGlite + Fastify 真实链路验证：

1. `summarizeStatus(c, rows, now)` 输出与 `statusCounts(rows, now)` 一致（同事务、同行集合）。
2. `unpushed_rules` 随 `last_pulled_version` 更新单调下降（命中越多越接近 0）。
3. `testing→active` 失败时 `WorkflowError.code === 'ADAPTER_OFFLINE_BLOCKS_PUBLISH'`，且 `details.online_count === 0`。
4. 审计链 `verify_chain` 包含 `adapter.registered` / `adapter.heartbeat` 两类事件，可被飞检审计员复算。

## 10. 样例数据（`data/samples/`）

> 用途：评估、benchmark、回归测试与端到端 demo 的统一数据底座。

### 10.1 内容与字段（与 spec.md §3 对齐）

| 文件 | 条数 | 关键字段（节选） |
|------|------|------------------|
| `drugs.json` | 30 | `drug_code`、`name`、`category`、`atc_prefix`、`severity`、`default_dose_unit`、`max_single_dose` |
| `departments.json` | 10 | `department_code`、`name`、`category` |
| `rules.json` | 50 | `id`、`name`、`category`、`severity`、`expression_json`、`target_codes[]`、`target_departments[]`、`effective_from/to`、`requires_signoff`、`knowledge_source`、`knowledge_version` |
| `orders.json` | 200 | `order_id`、`patient_hash`（脱敏 HMAC 指纹）、`drug_code`、`dose`、`unit`、`department_code`、`renal_function`、`hepatic_function`、`age`、`weight`、`serum_creatinine`、`pregnancy`、`allergy[]`、`history[]`、`expected_verdict`、`triggering_rule_ids[]` |
| `ground_truth.csv` | 200 行 | 表头 `order_id,expected_verdict,triggering_rule_ids,reason`，与 `orders.json` 1-1 对齐 |

### 10.2 规则分类覆盖（5 类，每类 10 条）

- **antibiotic_tier**：抗菌药分级使用（特殊使用级 / 限制级 / 非限制）
- **solvent**：溶媒配伍禁忌（左氧氟沙星 × 葡萄糖、万古霉素 × 乳酸林格等）
- **dose_limit**：单次剂量上限（对乙酰氨基酚 500 mg、头孢哌酮 4 g 等）
- **special_population**：特殊人群（肝功能不全、肾功能严重不全、妊娠期、儿童、老年、青霉素过敏）
- **insurance_restriction**：医保限制使用（限级 / 限病种 / 限医院级别）

### 10.3 正例率与脱敏

- **约 15% (30 条) 应触发 block / warn**：25 条 `block`（严重剂量、肝功能不全+头孢、妊娠+华法林、青霉素过敏、溶媒禁忌等）+ 5 条 `warn`（剂量超限、老年用药、肝功能不全慎用等）；170 条 `pass`。
- **脱敏**：所有 `patient_hash` = `HMAC-SHA256(seed|salt).slice(0,16)`；无 `patient_name` / `patient_id` / `inpatient_no` / 真实住院号。

### 10.4 生成与校验

```bash
# 重新生成（确定性 seed=42）
npm run samples:generate

# 校验：数量、字段、外键、CSV 一致性、正例率、脱敏合规
npm run samples:verify
```

> 期望输出：5 个文件齐备 + 各 30/10/50/200 配额 + 5 类规则全覆盖 + 0 个外键错误 + 0 个警告。

### 10.5 数据来源声明（脱敏）

- 所有药品名为真实临床常见品种（如头孢哌酮钠舒巴坦钠、左氧氟沙星、华法林钠、对乙酰氨基酚、二甲双胍片等），用于**仿真**；不引用任何**真实**批号 / 效期 / 住院号 / 患者信息。
- 规则来源：drug.severity / restricted 等字段映射到美康 / 大通 / 卫宁 / 国家版知识库的**接口约定**（具体内容由 `data/knowledge/{source}/` stub 提供）；本样例**不复制任何真实知识库原文**。
- 医嘱与 ground_truth 由 `scripts/generate-samples.ts` 用确定性 PRNG（Mulberry32, seed=42）生成，便于**跨人 / 跨机复现**。

### 10.6 外部知识库对接（`data/knowledge/` + `/v1/knowledge/*`）

> **范围声明**：本产品**不**重做合理用药知识库内容；美康 / 大通 / 卫宁 / 国家版均视为**外部数据源**。`data/knowledge/<source>/` 仅提供**接口约定 + 样例数据**，便于联调与单元测试；真实接入需替换为厂商授权的 API / 离线 LIB 包，并按院方采购合同处理凭证。

| Source | 中文标签 | 协议（真实接入） | 凭证 | 缓存 | 字段侧重 |
|--------|----------|------------------|------|------|----------|
| `meikang` | 美康合理用药 | HTTPS REST (JSON) | `vault://meikang/api-token` | 24h | 剂量、肾功能调整、肝功能调整、妊娠分级、黑框警告 |
| `datong` | 大通合理用药 | HTTPS REST / 离线 LIB | `vault://datong/license-key` | 12h | 同上 + DDI（药物-药物相互作用） |
| `winning` | 卫宁合理用药 | WebService(SOAP) / REST | `vault://winning/app-secret` | 24h | 同上 + 医保限用（限级 / 限病种 / 限医院级别） |
| `national` | 国家版 | HTTPS REST (公开) | 无 | 7d | YPID 编码 + 医保甲乙类 + 适应症摘要 |

#### 目录约定

```
data/knowledge/
├── meikang/
│   ├── README.md       # 字段说明 + 真实接入方式（占位描述）
│   └── sample.json     # ≥ 5 个药品条目 + 配伍示例
├── datong/             # 同上结构
├── winning/            # 同上结构（含 payer_restriction 字段）
└── national/           # 同上结构（无 compat 字段）
```

#### REST 端点（任务 16，OpenAPI `knowledge` tag）

```bash
# 列出已注册 source
curl -sS http://localhost:4010/v1/knowledge/sources

# 查某 source 下某 drug_code 的元数据
curl -sS 'http://localhost:4010/v1/knowledge/drug?source=meikang&code=D001'

# 列出某 source 全部 DrugMeta（供规则预审 / 配置台使用）
curl -sS 'http://localhost:4010/v1/knowledge/drugs?source=datong'

# 查 (a, b) 之间的配伍 / 相互作用条目（对称匹配）
curl -sS 'http://localhost:4010/v1/knowledge/compat?source=meikang&a=D001&b=D-AMIO'

# 列出某 source 全部 compat 条目（debug / 配置台）
curl -sS 'http://localhost:4010/v1/knowledge/compat/all?source=winning'
```

#### 错误码

| HTTP | code | 含义 |
|------|------|------|
| 400 | `KNOWN_SOURCE_NOT_REGISTERED` | `source` 不在白名单（仅 meikang / datong / winning / national） |
| 400 | `KNOWN_SOURCE_PAYLOAD_INVALID` | 必填参数缺失或类型错误 |
| 404 | `KNOWN_SOURCE_DRUG_NOT_FOUND` | 找不到该 `drug_code` |
| 404 | `KNOWN_SOURCE_COMPAT_NOT_FOUND` | 找不到该配伍条目 |
| 404 | `KNOWN_SOURCE_NOT_FOUND` | sample.json 物理缺失（生产应 5xx 告警） |
| 500 | `KNOWN_SOURCE_INTERNAL` | 未捕获异常（I/O / 解析失败） |

#### 缓存策略

- 内置 24h TTL 内存缓存（key = `source`），重复查询命中缓存；测试可通过 `clearKnowledgeCache()` 重置。
- 真实接入可在本层替换为 `fetch(...)` + Redis；接口契约（`fetchDrugMeta` / `fetchCompat` / `listAllDrugs`）保持不变。
- 默认数据根为 `<repo>/data/knowledge`；可通过环境变量 `RXPS_DATA_ROOT` 覆盖。

### 10.7 适配器注册与凭证管理（`/v1/adapters/*`）

> **范围声明**：本产品**不**内置与真实 HIS / EMR / 医保前置审核的厂商 SDK；`mock-adapter`（FHIR MedicationRequest + 厂商专有协议 mock）用于**自包含端到端**。真实接入需 HIS 厂商按其协议自行实现，**仅**需调用本节列出的 REST 端点。

#### 数据契约

`adapter_registration` 行（`backend/migrations/001_init.sql`）：

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | uuid | 主键 |
| `vendor` | text | 厂商标识（美康 / 卫宁 / 创业 / 东华 / 自研等） |
| `protocol` | enum | `fhir` \| `proprietary` \| `hl7v2` \| `webhook` |
| `endpoint` | text | adapter 调用 backend 的反向拉取 / 上报端点（http(s)） |
| `credentials_ref` | text | **仅存引用**（如 `vault://his/app-secret` / `env:HIS_TOKEN`），**绝不存明文** |
| `last_heartbeat` | timestamptz | 适配器最近一次心跳时间 |
| `last_pulled_version` | text | 适配器声明的最近一次拉取规则集 version_hash（用于未下发计算） |
| `status` | enum | DB 列（`offline` / `disabled`）；运行态由 `status.ts` 派生 |
| `enabled` | bool | 启用开关（false → 拒绝心跳 + 标记 disabled） |

**唯一约束** `(vendor, protocol, endpoint)`：防止重复注册同厂商同协议同端点。

#### 状态聚合（任务 26 衍生，源自 `status.ts`）

| 衍生 status | 触发条件 |
|------------|----------|
| `online` | `enabled=true` 且 `last_heartbeat` 在 **5 分钟**内（`<= 5min`） |
| `degraded` | `enabled=true` 且 `last_heartbeat` 在 5–30 分钟 |
| `offline` | `enabled=true` 且 `last_heartbeat` 缺失 / 解析失败 / > 30 分钟 |
| `disabled` | `enabled=false`（不参与时效聚合） |

阈值常量 `HEARTBEAT_THRESHOLDS_MS = { ONLINE: 5*60_000, DEGRADED: 30*60_000 }` 来自 `src/modules/adapter/types.ts`。

#### REST 端点（OpenAPI `adapters` tag）

```bash
# 1) 注册（信息科角色）
curl -sS -X POST http://localhost:4010/v1/adapters \
  -H 'Content-Type: application/json' \
  -d '{
    "vendor": "winning-his",
    "protocol": "fhir",
    "endpoint": "http://10.0.0.5:8080/fhir",
    "credentials_ref": "env:HIS_TOKEN",
    "actor": "info-001"
  }'
# → 201 { adapter: { id, ..., derived_status: "offline" } }

# 2) 列表（可按 protocol / enabled 过滤）
curl -sS 'http://localhost:4010/v1/adapters?protocol=fhir&enabled=true'

# 3) 单条
curl -sS http://localhost:4010/v1/adapters/<id>

# 4) 注销（DELETE + 审计）
curl -sS -X DELETE http://localhost:4010/v1/adapters/<id> \
  -H 'Content-Type: application/json' -d '{"actor":"info-001"}'

# 5) 心跳（适配器主动调用，建议每 60s）
curl -sS -X POST http://localhost:4010/v1/adapters/<id>/heartbeat \
  -H 'Content-Type: application/json' \
  -d '{"last_pulled_version":"<ruleset_hash>","meta":{"node":"his-01"},"actor":"his-adapter"}'

# 6) 启用 / 禁用
curl -sS -X POST http://localhost:4010/v1/adapters/<id>/enable \
  -H 'Content-Type: application/json' \
  -d '{"enabled":false,"actor":"info-001"}'

# 7) 状态面板聚合（online/degraded/offline/disabled + 未下发规则数 + by_protocol）
curl -sS http://localhost:4010/v1/adapters/status

# 8) 拉取当前 active 规则集（mock-adapter hot-reload 端点，30s TTL）
curl -sS http://localhost:4010/v1/rules/active
```

#### 错误码

| HTTP | code | 含义 |
|------|------|------|
| 400 | `INVALID_ADAPTER` | 入参非法（vendor 为空 / protocol 不在白名单 / endpoint 非 http(s)） |
| 404 | `ADAPTER_NOT_FOUND` | 指定 id 不存在 |
| 409 | `ADAPTER_EXISTS` | 重复注册（vendor, protocol, endpoint） |
| 409 | `ADAPTER_DISABLED` | 心跳时该 adapter 已被禁用 |

#### 凭证管理

- **绝不存明文**：`credentials_ref` 字段只接受 **路径 / URI 引用**（如 `vault://his/app-secret`、`env:HIS_TOKEN`、`/etc/his-credentials.json`）；后端不会读取或回显实际值。
- **真实凭证管理**：建议由 HashiCorp Vault / 云 KMS / 院方 KSM 维护；本产品不接触明文。`bin/rxpc` 与 mock-adapter 启动时可读 `process.env`，但**不**将明文写入任何 audit_event.payload。
- **凭证轮转**：HIS 厂商更新密钥后，**仅需更新 vault / .env**，无需重新注册 adapter（id 不变）。
- **审计可追溯**：每次注册 / 心跳 / 注销均追加 `adapter.registered` / `adapter.heartbeat` / `adapter.offline` 到 `audit_event`，可与 JSON-LD 自检包一并导出。

#### 上线阻断联动（任务 21/29）

- 任何 `active` 适配器处于 `offline` 状态时，**阻断** `testing → active` 转换（状态机守卫）；
- `unpushed_rules > 0` 时，配置台适配器页显示**红色告警 banner**，提示信息科排查；
- 断连的适配器**不会**自动重启，需信息科手工确认网络 / 凭证 / 端点后触发心跳恢复。

### 10.8 适配器插件开发指南（如何写一个 HIS 厂商适配器）

本产品**不**绑定单一协议。FHIR MedicationRequest 子集与厂商专有 JSON mock 协议
共享同一套 `AdapterPlugin` 接口（`backend/src/modules/adapter/plugins/base.ts`），
新协议（HL7v2 / 医院私有 SOAP / 自定义二进制 / webhook 等）只需按本节 4 步接入。

#### 步骤 1 · 实现 AdapterPlugin

在 `backend/src/modules/adapter/plugins/<your-protocol>.ts` 实现：

```ts
import type {
  AdapterPlugin,
  PrescriptionEvalResult,
  PrescriptionOrder,
} from './base';

export const yourProtocolPlugin: AdapterPlugin = {
  protocol: 'your_protocol',         // 与 SQL adapter_protocol enum 同步新增
  name: 'Your Protocol Name',
  routePrefix: '/your-protocol',     // mock-adapter 端路由前缀（与其它插件不冲突）

  // 把入站 body 归一化为内部 PrescriptionOrder
  decode(rawBody: unknown, contentType: string | undefined): PrescriptionOrder {
    // TODO: 解析你的协议字段
    return {
      patient_hash: ...,
      drug_code: ...,
      department_code: ...,
      // 其余字段可选
    };
  },

  // 把评估结果序列化为你的协议响应
  encode(result: PrescriptionEvalResult): { body: unknown; contentType: string } {
    return { body: { /* 你的协议形态 */ }, contentType: 'application/json' };
  },
};
```

`PrescriptionOrder` 字段约束参见 [§7 数据契约](#7-数据契约与-specmd-3-对齐)。
`AdapterPluginRegistry` 拒绝重复 `protocol` 注册——任一协议加载失败不污染其它。

#### 步骤 2 · 注册到 defaultRegistry

修改 `backend/src/modules/adapter/loader.ts`：

```ts
import { yourProtocolPlugin } from './plugins/your-protocol';

export function loadBuiltinPlugins(): void {
  if (!defaultRegistry.has(fhirPlugin.protocol)) defaultRegistry.register(fhirPlugin);
  if (!defaultRegistry.has(proprietaryMockPlugin.protocol)) defaultRegistry.register(proprietaryMockPlugin);
  // 新协议
  if (!defaultRegistry.has(yourProtocolPlugin.protocol)) defaultRegistry.register(yourProtocolPlugin);
}
```

`defaultRegistry` 是 module-level 单例，进程启动时由 `server.ts` 调
`loadBuiltinPlugins()` 一次性加载。重复加载**幂等**——`has()` 守卫确保无副作用。

#### 步骤 3 · mock-adapter 端路由

**模式 A · 接入主服务（多协议并存，单进程）**

在 `mock-adapter/src/server.ts` 注册你的协议路由，复用同一 `RulesetCache`：

```ts
import { yourProtocolPlugin } from '../your-protocol';

app.post(`${yourProtocolPlugin.routePrefix}/order`, async (req, reply) => {
  // 1) decode
  const order = yourProtocolPlugin.decode(req.body, req.headers['content-type']);
  // 2) 取快照 + 预筛选 + 评估（与 FHIR/proprietary 同样的 4 步）
  // 3) encode
  const result = yourProtocolPlugin.encode(evalResult);
  return reply.header('Content-Type', result.contentType).send(result.body);
});
```

**模式 B · 独立进程（单协议部署）**

参考 `mock-adapter/src/proprietary/server.ts` 起一份新的 Fastify 服务（端口 4012），
**完全独立**的 `RulesetCache` + 计数器；与主服务（4011）解耦，便于真实 HIS 厂商
在客户机房只部署自有协议适配器。`mock-adapter/package.json` 已加
`dev:proprietary` / `start:proprietary` 两个脚本作为模板。

#### 步骤 4 · SQL enum 同步

在 `backend/migrations/<NNN>_add_<your_protocol>.sql` 追加：

```sql
ALTER TYPE adapter_protocol ADD VALUE 'your_protocol';
```

PostgreSQL 9.1+ 支持 `ALTER TYPE ... ADD VALUE`（事务内不可，单独 SQL 文件）。

#### 验证清单

完成上述 4 步后，运行：

```bash
cd backend && npx vitest run tests/adapter/plugins.test.ts --pool=forks
# 期望：你的协议 + fhir + proprietary 三方并存，无冲突

npx tsx -e "
import { listRegisteredProtocols } from './src/modules/adapter/loader';
loadBuiltinPlugins();
console.log(listRegisteredProtocols());
"
# 期望输出：['fhir', 'proprietary', 'your_protocol']
```

`plugins.test.ts` 的 `plugins: multi-protocol coexistence` 用例组
（19 tests）覆盖：插件加载 / 注册表 / 协议分派 / encode 内容类型差异 /
decode 归一化 / 协议共存不串扰——任何协议接入须保证这些断言通过。

#### 与 spec.md 的关系

- 数据契约：`PrescriptionOrder` 与 `PrescriptionEvalResult` 与 `spec.md §3` 严格对齐
- 路由前缀：`routePrefix` 与 `mock-adapter` 实际 HTTP 路径一一对应
- 协议枚举：`protocol` 字段与 `adapter_protocol` SQL enum 一一对应
- 凭证管理：`credentials_ref`（步骤 3 注册时传入）**仅存路径/URI**，绝不存明文（参见 §10.7）

## 10.9 表达式构造器（`ExpressionBuilder`）使用指引

> 任务 33 交付。临床药师在 `/rules/:id/edit` 页右侧看到的就是本组件。

### 10.9.1 它能做什么 / 不能做什么

| 能 | 不能 |
|----|------|
| 在白名单内**拖拽式 / 嵌套式**构造 when 表达式 | 任意输入操作符（`eval` / `script` / `Function` 等）|
| 在白名单内挑选变量路径（`drug.code` / `patient.renal_function` …）| 访问 `process.env` / `globalThis` / `__proto__` 等越权路径 |
| 在白名单内调用函数（`has_allergy` / `creatinine_clearance` / `is_liver_compromised` …）| 调用白名单外的函数（`shell` / `child_process` 等）|
| 通过「+ 参数」按钮增加 and/or/== 的参数列表 | 把非 JSONLogic 形态的表达式塞进 AST |
| 「重置」一键把当前节点变回 `literal` | 重置时丢失兄弟节点（仅重置当前节点）|
| 只读模式（`readOnly`）渲染 AST 缩进大纲 | 在只读模式下编辑任何节点 |

### 10.9.2 工作流（典型临床药师 30 秒故事线）

1. 进入「规则编辑」页，**右侧**面板即是 `ExpressionBuilder`。
2. 根节点下拉选择白名单操作符（默认 `and`）→ 自动获得 2 个 `literal` 占位参数。
3. 在第 1 个参数行选择「操作符 = `==`」→ 选「变量 = `drug.code`」→ 选「常量 = `CEFOP_1G`」。
4. 在第 2 个参数行选择「操作符 = `call`」→ 选「函数 = `has_allergy`」→ 参数 1 选择「变量 = `patient.allergy`」。
5. 点击底部的「+ 参数」可继续添加复合条件。
6. 底部 Lint 面板会**防抖 300ms** 后调用 `POST /v1/dsl/validate`：
   - 客户端先做白名单静态校验（`validateRuleLocally`）
   - 通过后再请求后端 `/v1/dsl/validate`（含 `unify` 推导 + 边界拒绝）
   - 后端不可达时降级为本地校验 + `DSL_BACKEND_UNREACHABLE` 提示
7. 点击 Lint 错误项可跳转到对应表单字段（高亮 1.5s）。

### 10.9.3 三类下拉都是白名单的——证明

- 操作符下拉：`DSL_OPERATORS`（`==` / `!=` / `>` / `>=` / `<` / `<=` / `in` / `!in` / `and` / `or` / `not` / `+` / `-` / `cat` / `coalesce`），**任何** `option.value` 不在该数组中的元素均不会出现。`tests/expression-builder.test.tsx` 的「renders only whitelisted operators in the root select」用 `new Set(opts) === new Set(DSL_OPERATORS)` 做严格相等性断言。
- 变量下拉：`DSL_VARIABLES`（14 条 drug / dose / department / patient 路径），断言同样的「严格相等 + 拒绝 `process.env` / `constructor` / `__proto__`」。
- 函数下拉：`DSL_FUNCTIONS`（10 条白名单函数），断言严格相等 + 拒绝 `eval` / `require` / `Function` / `shell` / `child_process`。
- **没有自由文本输入**：除了 `literal` 节点的字面值输入框，**不存在**让临床药师直接键入 op/var/function 名的输入控件。`tests/expression-builder.test.tsx` 的「does not expose a free-text input for op / var / function selection」专门锁定此不变量。

### 10.9.4 屏幕截图 / GIF 占位

> 真实截图待人工补录（开发期只渲染占位框，README 仓库**不会**含真实截图）。

```
┌─ 表达式构造器 (ExpressionBuilder) ─────────────────────────┐
│                                                              │
│  [操作符 ▼]  and                                            │
│  ┌─ #1 ──────────────────────┐                              │
│  │ [操作符 ▼]  ==            │  [×]                         │
│  │  └─ [变量 ▼] drug.code    │                              │
│  │  └─ [常量 ] CEFOP_1G      │                              │
│  └───────────────────────────┘                              │
│  ┌─ #2 ──────────────────────┐                              │
│  │ [操作符 ▼]  call          │  [×]                         │
│  │  └─ [函数 ▼] has_allergy  │                              │
│  │  └─ [变量 ▼] patient.allergy │                           │
│  └───────────────────────────┘                              │
│  [+ 参数]  [重置]                                            │
└──────────────────────────────────────────────────────────────┘
```

> 截图 / GIF 替换位：`docs/screenshots/expression-builder.png`（待录），
> 可在 `npm run dev` 启动后访问 `http://localhost:4012/rules/<id>/edit` 截屏。

### 10.9.5 与白名单元数据 API 的契约

`frontend/src/api/dsl.ts` 暴露 `getWhitelistMetadata()` 返回 `{ operators, functions, variables, counts }`：

```ts
const meta = await getWhitelistMetadata();
console.log(meta.operators.length); // 15
console.log(meta.functions.length);  // 10
console.log(meta.variables.length);  // 14
```

未来若需由后端下发白名单（任务 33 的「白名单元数据拉取」伏笔），仅需把
`getWhitelistMetadata` 内的同步常量替换为 `apiRequest('/dsl/whitelist')`，
调用方无感知。

### 10.9.6 防抖 300ms 调 `/v1/dsl/validate`

`frontend/src/api/dsl.ts` 暴露 `debouncedValidate(body, delayMs?, onResult?)`
（`DebouncedValidateHandle`：含 `cancel()` / `flush()`）。`RuleEditorPage`
（任务 32）在用户每次编辑后 300ms 内**只**触发最后一次 `validateRule`，
避免快速键入时打爆后端 / 列表页。`flush()` 允许在「保存草稿」前立即拉取一次最新结果。

### 10.9.7 测试覆盖

- `src/components/__tests__/expression-builder.test.tsx` — 15 个用例：
  操作符 / 变量 / 函数下拉严格白名单、`+ 参数` / `×` 增删、literal 数值与布尔自动转换、
  read-only 模式无交互、嵌套递归渲染深度、防御性「无自由文本输入」断言。
- `src/api/__tests__/dsl.test.ts` — 新增 `getWhitelistMetadata`（含缓存幂等性） +
  `debouncedValidate`（含 `cancel()` 不触发 + 防抖合并）。

## 11. 风险与缓解

| 风险 | 缓解 |
|------|------|
| 真实知识库 API 不可达 | `data/knowledge/{meikang,datong,winning,national}/` 提供 stub 离线查询 |
| 真实 HIS adapter 不可达 | `mock-adapter` 独立进程 + FHIR MedicationRequest 子集端到端可跑 |
| LLM 不可用 | 任务 20/23 留 `LLM_PROVIDER=stub|openai|claude` 可拔插接口，MVP 仅 stub |
| 规则复杂度爆炸 | DSL AST 深度类型系统 + 6+ 边界用例 + mutation testing |
| 审计链断裂 | HMAC-SHA256 + 链式 prev_hash + verify_chain() + JSON-LD 自检 |

## 12. 许可

MIT

---

## 支持作者

如果您觉得这个项目对您有帮助，欢迎打赏支持！
Wechat:gdgdmp
![Buy Me a Coffee](buymeacoffee.png)

**Buy me a coffee (crypto)**

| 币种 | 地址 |
|------|------|
| BTC | `bc1qc0f5tv577z7yt59tw8sqaq3tey98xehy32frzd` |
| ETH / USDT | `0x3b7b6c47491e4778157f0756102f134d05070704` |
| SOL | `6Xuk373zc6x6XWcAAuqvbWW92zabJdCmN3CSwpsVM6sd` |
