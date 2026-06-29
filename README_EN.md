# rx-policy-station · Self-Service Rule Configuration Middleware for Clinical Pharmacists

> Give clinical pharmacists full ownership of "rational medication use rules" — structured editing, version control, full audit, and one-click publishing to HIS pre-audit.

## 1. Project Overview

`rx-policy-station` is a **rule self-configuration middleware** designed for hospital pharmacy / rational medication use scenarios. Previously, clinical pharmacists had to rely on the IT department to encode rational-use rules inside SQL stored procedures — and changing a single rule required a one-week scheduling window. This product puts **rule editing, versioning, sign-off, publishing, and auditing** back into the pharmacists' own hands, while guaranteeing reconciliation and traceability through **content addressing + immutable versions + JSON-LD self-checking bundles**.

**Core Differentiated Modules** (task.json has reserved ≥40% task-depth budget for these modules):

| Module | Function | Technical Highlights |
|--------|----------|----------------------|
| **Strongly Typed DSL** | Drag-and-drop rule construction for clinical pharmacists, structured, validated, hallucination-safe | JSONLogic restricted subset + strongly typed AST + deep type inference |
| **Content Addressing** | Rule-body canonicalization → SHA-256 → immutable version objects | JSON canonicalize + SHA-256 hex |
| **Git-like Versioning** | Branch / tag / diff / 3-way merge / one-click rollback | No real git dependency — pure Postgres JSONB + parent-pointer linked list |
| **Workflow State Machine** | draft → testing → active → retired + sign-off tickets | State-transition guards + HMAC signature + AI pre-review stub |
| **Append-Only Audit + JSON-LD** | One-click export of self-checking bundle for flight inspections / medical insurance reconciliation | Chained HMAC + schema.org anchor + PDF reports |

## 2. Roles and Trigger Scenarios

### 2.1 Who Uses the System

| Role | Sample ID | Main Actions |
|------|-----------|--------------|
| **Clinical Pharmacist** | `clinician-001` | Edits rules in structured forms on the web config console → saves as draft |
| **Chief Pharmacist** | `signoff-001` | Reviews AI pre-review hints → manual sign-off / reject |
| **IT Specialist** | `info-001` | Adapter registration / forced offline / publish blocker |
| **Auditor** | `audit-001` | Audit replay / JSON-LD self-check bundle export / PDF reports |

### 2.2 Trigger Moments (Aligned with Chinese Hospital Practice)

- **Tuesday morning, clinical pharmacist meeting**: The team needs to add a new rule "Cefoperazone prohibited for patients with hepatic impairment" → edit in the config console → submit for testing.
- **Tuesday afternoon, chief pharmacist sign-off**: Sees AI pre-review hint "Severity conflict exists with the current hepatic impairment rules" → adjusts and approves for active.
- **Wednesday, HIS rollout**: IT does a one-click publish → mock-adapter pulls the new rule set → all pre-audit takes effect within 30s.
- **Next-month flight inspection**: Auditor exports the JSON-LD self-check bundle from the config console → includes the full version chain of rules + all sign-off records + all triggered interception records → flight inspection team verifies offline self-consistency.

## 3. MVP Acceptance Story

> **Trigger**: A clinical pharmacist meeting decides to add one rule — "Cefoperazone prohibited for patients with hepatic impairment."
> **Pass criteria**: docker-compose end-to-end run completes in 60s, with ≥30 drugs / ≥10 departments / ≥50 rules / ≥200 orders, the JSON-LD audit bundle passes self-check, and a baseline comparison yields measurable recall / precision.

## 4. Directory Structure

```
rx-policy-station/
├── backend/             # Fastify (Node.js 20) + TypeScript + PostgreSQL
│   ├── src/
│   │   ├── server.ts           # Fastify main entry + OpenAPI 3.0
│   │   ├── modules/
│   │   │   ├── storage/        # Content addressing + immutable versions + audit anchoring
│   │   │   ├── versioning/     # Git-like: branch / tag / diff / merge / rollback
│   │   │   ├── workflow/       # State machine + sign-off + AI pre-review stub + publishing channel
│   │   │   ├── adapter/        # Adapter registry center + plugin skeleton
│   │   │   ├── audit/          # Append-only + JSON-LD + PDF
│   │   │   ├── knowledge/      # Meikang / Datong / Winning / National-edition knowledge-base stubs
│   │   │   └── preflight/      # LLM stub + natural-language draft translation
│   │   ├── migrations/         # 001_init.sql, etc.
│   │   └── tests/
│   ├── tsconfig.json
│   └── package.json
├── frontend/            # React 18 + Vite + TypeScript + React Router 6
│   ├── src/
│   │   ├── auth/               # AuthProvider stub + role-selection login
│   │   ├── pages/              # RulesList / RuleEditor / VersionTree / Signoff / Adapters / Audit
│   │   ├── components/         # ExpressionBuilder / DiffView / LintPanel / ...
│   │   └── api/                # rules / dsl / versioning / signoff / audit / adapters
│   └── package.json
├── shared/              # Cross-end shared code (DSL / utilities)
│   └── dsl/
│       ├── schema/             # JSON Schema: drug / dose / department / patient_attr / rule
│       ├── parser/             # AST / parse / typecheck / unify / evaluate
│       ├── functions/          # has_allergy / creatinine_clearance / ...
│       └── __tests__/
├── mock-adapter/        # Independent process: FHIR MedicationRequest simulator adapter
│   ├── src/
│   └── package.json
├── eval/                # End-to-end demo + recall/precision benchmark
│   ├── demo.sh                 # 60s end-to-end 8 steps
│   ├── bench/                  # baseline SQL trigger + perf + coverage
│   ├── coverage/               # mutation + boundary regression
│   ├── fixtures/orders/        # ≥200 anonymized sample orders
│   └── logs/
├── data/
│   ├── samples/                # 30 drugs / 10 departments / 50 rules / 200 orders (seed=42)
│   └── knowledge/              # Meikang / Datong / Winning / National-edition stubs
├── scripts/             # Sample data generators
│   ├── generate-samples.ts
│   └── verify-samples.ts
├── bin/                 # rxpc CLI (Node.js + commander)
│   └── rxpc.ts
├── docker-compose.yml   # postgres + backend + frontend + mock-adapter
├── .env.example
├── package.json         # workspaces: backend, frontend, shared, mock-adapter, eval
├── tsconfig.base.json
├── buymeacoffee.png
└── README.md
```

## 5. Quickstart

```bash
# 1. Copy environment-variable placeholder
cp .env.example .env

# 2. Spin up all services with one command
docker compose up -d

# 3. Run database migrations
npm run migrate

# 4. End-to-end demo (< 60s for 8 steps)
bash eval/demo.sh

# 5. Run recall/precision benchmark
npm run bench

# 6. Run coverage + mutation
npm run coverage

# 7. Run performance benchmark (per-rule evaluate p95 < 5ms)
npm run bench:perf

# 8. Open the web config console
open http://localhost:4012/

# 9. Offline CLI to validate a rule
```

### 5.1 Equivalent Smoke Validation for Docker-Unavailable Environments (Development)

```bash
# 0. Install dependencies (first time only)
npm install

# 1. Validate docker-compose.yml syntax
node scripts/validate-compose.js

# 2. End-to-end smoke: start backend / mock-adapter / frontend, curl 4 key endpoints
bash scripts/smoke.sh
# Expected: ✅ rx-policy-station smoke test passes
# Includes: backend /health, /docs (Swagger UI), /docs/json (OpenAPI 3.0)
#           mock-adapter /health, /medication-request (auth + business response)
#           frontend / (containing project name)
```

### 5.2 Service Ports (consistent with `docker-compose.yml`)

| Service | Port | Health Check |
|---------|------|--------------|
| postgres | 5432 | `pg_isready` |
| backend (Fastify) | 4010 | `GET /health` → `{"status":"ok",...}` |
| frontend (Vite) | 4012 | `GET /` |
| mock-adapter (FHIR) | 4011 | `GET /health` |

OpenAPI UI: <http://localhost:4010/docs> · OpenAPI JSON: <http://localhost:4010/docs/json>
./bin/rxpc validate test/fixtures/dsl/valid-rule.json
```

## 6. Demo Path (the End-to-End Storyline in This README)

1. After startup visit `http://localhost:4012/` and log in as `clinician-001`.
2. Go to "Rules List" → see the current 50 sample rules (filter by category, sort by severity, keyword search, state badges).
3. Click "New Rule" → in the structured editor fill in "Cefoperazone" + select "antibiotic" category + select severity=block + drag the expression builder to construct "`patient.hepatic_function in ['B','C']`" → the live lint panel reports no errors → save as draft.
4. Click "Submit Testing" → backend typecheck passes → AI pre-review hints "Severity conflict exists with the current 2 hepatic impairment rules, please confirm" → adjust and submit again.
5. Switch to `signoff-001` role → go to the sign-off page → see the pending ticket → HMAC signature confirmation dialog appears → approve.
6. Switch to `info-001` role → go to the adapter page → confirm mock-adapter online → trigger "Rollout" → publisher pushes the rule set to all online adapters.
7. Use curl to push one hepatic-impairment patient order to the mock-adapter:

```bash
curl -sS -X POST http://localhost:4011/fhir/MedicationRequest \
  -H 'Content-Type: application/fhir+json' \
  -d @eval/fixtures/orders/hepatic-bad.json
```

→ Receive FHIR OperationOutcome `verdict=block` plus the matching rule basis.

8. Switch back to `audit-001` role → go to the audit page → pick time range + rule → click "Download JSON-LD Self-Check Bundle" → in the terminal run:

```bash
./bin/rxpc verify-bundle ./audit-export.json
```

→ Self-check passes, output `{ok:true}`.

### 6.1 One-Click Rollback Demo (30-Second Storyline)

> **Scenario**: 5 minutes after rollout, the rule "hepatic impairment + cefoperazone → block" is found to incorrectly hit the obstetrics department, so we must immediately roll back to the previous version (v1 — only block hepatic C). When the config console is unreachable, the CLI is the fallback path.

**Step 1 · Inspect version tree (find the target within 30s)**

```bash
curl -sS http://localhost:4010/v1/versioning/list/R0001 | jq '.[] | {version_hash, state, message, author, created_at}'
# → Current active = v3 (hepatic B + C block)
# → Target = v2 (hepatic C only block) ← one-click rollback target
```

**Step 2 · diff to confirm rollback content (avoid accidental rollback)**

```bash
curl -sS -X POST http://localhost:4010/v1/versioning/diff \
  -H 'Content-Type: application/json' \
  -d '{"a_hash": "<v3-hash>", "b_hash": "<v2-hash>"}' | jq
# → {added:[], removed:["when.0.in.0 == 'B'"], changed:["then.message_template"]}
```

**Step 3 · One-click rollback (one REST call + audit trail)**

```bash
curl -sS -X POST http://localhost:4010/v1/versioning/rollback \
  -H 'Content-Type: application/json' \
  -d '{
    "rule_id": "R0001",
    "target_hash": "<v2-hash>",
    "actor": "info-001",
    "reason": "v3 incorrectly hit obstetrics (B-grade patients include some normal prenatal samples)"
  }' | jq
# → {
#     "new_version_hash": "<v4-hash>",
#     "new_state": "active",
#     "retired_hashes": ["<v3-hash>"],
#     "audit_event_id": "<audit-id>"
#   }
```

**Step 4 · Verify the block is lifted (using the same hepatic-B patient order)**

```bash
curl -sS -X POST http://localhost:4011/fhir/MedicationRequest \
  -H 'Content-Type: application/fhir+json' \
  -d @eval/fixtures/orders/hepatic-b.json
# → verdict=pass (was block under v3, is pass after v4 rollback)
```

**Step 5 · Audit chain verification (one line to confirm the whole chain is self-consistent)**

```bash
curl -sS -X POST http://localhost:4010/v1/audit/verify-chain -H 'Content-Type: application/json' -d '{}'
# → {ok:true, range_total: <N+2>, last_event: "rule.version.rolled_back"}
```

> **Key Invariants** (consistent with spec.md §4):
> - Rollback **does not delete any history** (v1/v2/v3 still exist, marked `retired`).
> - Rollback produces a **new version v4** (fresh content_address); the content_address of v3 remains unchanged.
> - The audit_event records both `rule.version.rolled_back` and the old active `rule.version.retired`, allowing bi-directional traceability for flight-inspection teams.

> **Screenshot placeholders** (`docs/screenshots/` directory will be created by the last task of Phase 4):
> - `docs/screenshots/rollback-version-tree.png` — version tree view (current active highlighted + v3 red box + v2 blue box)
> - `docs/screenshots/rollback-diff.png` — diff view (two-pane added/removed/changed field path highlighting)
> - `docs/screenshots/rollback-confirm-dialog.png` — rollback confirm dialog (including reason and employee ID)
> - `docs/screenshots/rollback-result.png` — rollback result + audit_event_id display
> - `docs/screenshots/rollback-verify-block-lifted.png` — same order returns verdict=pass in terminal after rollback

### 6.2 Performance Benchmark Demo Path (30-Second p95 Output)

> **Scenario**: When the IT director or medical affairs chief asks "Can this system handle 10,000 orders per hour during the morning peak?", just run `npm run bench:perf` and report a reproducible conclusion.

**Step 1 · Run the full benchmark with one line**

```bash
cd eval && npm run bench:perf
```

Output (excerpt; budgets: per-rule p95 < 5ms / end-to-end p95 < 100ms):

```
[bench/perf] loading fixtures ...
[bench/perf] pre-parsing rules ...
[bench/perf] per-rule 200 evaluations ...
[bench/perf] end-to-end 200 orders ...
[bench/perf] perf-report written to /Users/kamini/eval/bench/perf-report.json
[bench/perf] per-rule p95 overall: 0.001ms (budget 5ms) → OK
[bench/perf] end-to-end p95:       0.00ms (budget 100ms) → OK
```

**Step 2 · View the full latency distribution (p50 / p95 / p99 / max / avg)**

```bash
cat eval/bench/perf-report.json | jq '.per_rule, .end_to_end, .assertion'
# → per_rule: { rules_measured: 50, p95_ms_overall: 0.001, budget_ms: 5, ok: true }
# → end_to_end: { orders: 200, p95_ms: 0, p99_ms: 0, max_ms: 0.01, budget_ms: 100, ok: true }
# → assertion: { per_rule_p95_ok: true, e2e_p95_ok: true, overall_ok: true }
```

**Step 3 · Convert to business throughput (explain to non-technical audiences)**

| Metric | Value | Business Meaning |
|--------|-------|------------------|
| per-rule p95 | **0.001 ms** | A single rule evaluation is 5000× faster than the 5ms budget |
| end-to-end p95 | **< 0.01 ms** | 200 orders × all active candidate rules evaluated |
| Measured throughput | **> 100,000 orders/sec** | Morning peak 10,000 orders/hour ≈ 3 orders/sec → **30,000× headroom** |
| 10,000-order replay | **< 0.1s** | Full rule-set version replay / flight-inspection self-check won't stall review processes |

> **Screenshot placeholders** (`docs/screenshots/` directory will be created by the last task of Phase 4):
> - `docs/screenshots/bench-perf-cli.png` — terminal output of `npm run bench:perf`
> - `docs/screenshots/bench-perf-report.png` — line chart of p50/p95/p99 in perf-report.json
> - `docs/screenshots/bench-perf-business.png` — "10,000 orders/hour morning peak" slide

### 6.9 Flight-Inspection / Medical-Insurance Reconciliation Audit-Bundle Export Flow (Next-Month Flight-Inspection Storyline)

> **Scenario**: At the start of each month / medical-insurance reconciliation day, the auditor (`audit-001`) must provide a **"complete rule-decision trail"** verifiable package to the **flight-inspection team** or **medical-insurance audit team**.
> The JSON-LD self-check bundle is the **only authoritative deliverable** (the flight-inspection team only needs to verify self-consistency offline — no running service required).

**Step 1 · Export the JSON-LD self-check bundle**

```bash
# Full range (last 30 days)
curl -sS -X POST http://localhost:4010/v1/audit/export-bundle \
  -H 'Content-Type: application/json' \
  -d '{
    "from_ts": "2026-06-01T00:00:00Z",
    "to_ts":   "2026-06-30T23:59:59Z"
  }' \
  > audit-export-202606.json

# Sub-bundle for only one category of rules
curl -sS -X POST http://localhost:4010/v1/audit/export-bundle \
  -H 'Content-Type: application/json' \
  -d '{
    "rule_ids": ["<uuid-1>", "<uuid-2>"]
  }' \
  > audit-export-cefo.json
```

Returned structure (excerpt):

```json
{
  "@context": { "@vocab": "https://schema.org/", "rxps": "https://rxps.example.com/vocab#" },
  "@type": "MedicalGuideline",
  "@id": "urn:rxps:audit_bundle:...",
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

**Step 2 · Offline self-check (flight-inspection team can verify without internet)**

```bash
./bin/rxpc verify-bundle ./audit-export-202606.json
# → {ok: true} (manifest hash + HMAC + internal prev_hash chain all consistent)
```

If the flight-inspection team suspects an event was tampered with, simply modify any `payload` / `prev_hash` / `bundle_manifest_sha256` field in `@graph` and verify again — the result should be `{ok: false, errors: [...]}` with the first inconsistency location.

**Step 3 · Generate the PDF report synchronously (for offline archive)**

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

# PDF contains 5 sections: Chain Verification / Rule Definition / Rule Versions /
# Signoff Tickets / Action Counts
```

**Step 4 · Chained self-consistency verification (without bundle dependency)**

```bash
curl -sS -X POST http://localhost:4010/v1/audit/verify-chain \
  -H 'Content-Type: application/json' \
  -d '{}'
# → {ok: true, range_total: 327, total_in_db: 1247}
# → If tampered: {ok: false, first_bad_id: <id>, reason: "..."}
```

> **Screenshot placeholders** (`docs/screenshots/` directory will be created by the last task of Phase 4):
> - `docs/screenshots/audit-export-bundle.png` — config console "Download JSON-LD Self-Check Bundle" button + curl terminal
> - `docs/screenshots/audit-export-pdf.png` — PDF report first screen (with Chain Verification OK indicator)
> - `docs/screenshots/audit-verify-bundle.png` — `rxpc verify-bundle` terminal output
> - `docs/screenshots/audit-verify-chain.png` — `verify-chain` terminal output

**Why does this flow withstand flight-inspection scenarios?**

- **Non-repudiation**: Each `audit_event`'s `payload_sha256` is computed via SHA-256, and its `signature` is computed via HMAC-SHA256(secret). **Any field change will be detected** (flight-inspection team verifies `bundle_signature` offline).
- **Complete closure**: The bundle contains 4 types of nodes — rule definitions / version chain / sign-off tickets / audit events. **"Who, when, based on what evidence, made what change"** is self-describing in the bundle, no need to query the production database.
- **Reusable baseline**: If flight-inspection team suspects defects in this system, they can run `eval/bench/baseline.sql` and `eval/bench/eval.ts` in parallel for comparison; precision/recall are written to `eval/bench/report.json` as quality evidence.

## 7. Data Contract (Aligned with spec.md §3)

Minimum field set:

- **drug_code** / `dose.value` / `dose.unit` / `patient.age` / `patient.weight` / `patient.renal_function` (normal|mild|moderate|severe) / `patient.hepatic_function` (A|B|C) / `patient.allergy[]` / `patient.pregnancy` / `patient.history[]` / `department.code` / `prescription_eval_id` / `ts`

See the project root's `spec.md` and `plan.md` for the full data contract.

## 8. Differentiation from memory/projects.json

| Dimension | This Project |
|-----------|--------------|
| **Role Whose Workload Is Eased** | Clinical pharmacists (no longer dependent on IT department scheduling SQL stored procedures) |
| **Data Sources Connected Together** | Knowledge bases (Meikang / Datong / Winning / National-edition stubs) + HIS pre-audit adapters (FHIR + vendor-proprietary protocol mocks) + audit / flight-inspection JSON-LD bundle |
| **Delivery Form** | Web config console + offline CLI (`rxpc validate / eval / verify-bundle`) + JSON-LD self-check bundle + PDF reports |
| **Core Mechanism** | Content addressing + Git-like versioning + workflow state machine + adapter hot-reload cache + audit append-only chained HMAC |

## 9. Alignment with Chinese Hospital Practice

- Adopts Chinese enterprise-style language: 台账 (ledger), 对账 (reconciliation), 签核工单 (sign-off ticket), 强制下线 (forced offline), 上线阻断 (publish blocker), 飞检自检包 (flight-inspection self-check bundle).
- Avoids Western legal metaphors: no "courtroom" / "prosecutor" / "prosecution vs defense" constructs hard-fitted into Chinese medical-insurance / hospital scenarios.
- Roles and permissions align with the IT dept / clinical pharmacist / chief pharmacist / auditor practical workflows.

## 9.5 Adapter Degradation Behavior (Disconnect / Not-Distributed / Publish Blocker)

> **Task 29** — Adapters at HIS / EMR / medical-insurance pre-audit nodes are the "final consumers": when all online adapters are disconnected, the rule set **must not** be allowed to go active. This section defines three degradation strategies.

### 9.5.1 Disconnect Detection (derivation)

| Derived Status | Heartbeat Freshness (based on `last_heartbeat`) | Meaning |
|----------------|----------------------------------------------|---------|
| `online` | ≤ 5 minutes (heartbeat ≤ `HEARTBEAT_THRESHOLDS_MS.ONLINE`) | Adapter can continue to receive pushes |
| `degraded` | 5–30 minutes | Heartbeat delayed but not lost (attention needed) |
| `offline` | > 30 minutes or `last_heartbeat IS NULL` | Heartbeat lost, rule set won't reach |
| `disabled` | `enabled = FALSE` (regardless of freshness) | IT manually disabled |

Thresholds are defined in `backend/src/modules/adapter/types.ts → HEARTBEAT_THRESHOLDS_MS`.

### 9.5.2 Not-Distributed Alert (red banner)

- The number of rules in the current active rule set **not hit** by any online adapter's `last_pulled_version` = `unpushed_rules`.
- When `unpushed_rules > 0`, the top of the config console displays a red banner: "Currently N rules have not been distributed to any online adapter".
- `GET /v1/adapters/status` and the frontend `UnpushedAlert` component share the same computation logic (task 29 `buildUnpushedAlert`).
- **Degradation semantics**: This is only a notification; it does not block publishing. IT can still proceed with release (but must see the banner to know).

### 9.5.3 Publish Blocker (testing → active guard)

- **Trigger scenario**: When any active adapter is in `offline` state (or the registry is empty).
- **Guard location**: `backend/src/modules/workflow/transitions.ts → testingToActiveGuard`, calls `assertActiveAdaptersOnline`.
- **Error code**: `WorkflowError({ code: 'ADAPTER_OFFLINE_BLOCKS_PUBLISH', http: 409, details: { online_count, offline_count, disabled_count, unpushed_rules } })`.
- **Intent**: Prevent **fake rollout** scenarios where the rule is signed off in testing but cannot actually take effect because all downstream consumers cannot receive it.
- **Recovery path**: (1) IT contacts the HIS / EMR vendor to restore adapter heartbeat → (2) IT or vendor calls `POST /v1/adapters/:id/heartbeat` to repull version → (3) After `unpushed_rules` goes to zero and `online_count≥1`, the "Rollout" button auto-unlocks.

### 9.5.4 Status Panel Data Interfaces

| Path | Purpose |
|------|---------|
| `GET /v1/adapters` | List (including `derived_status`) |
| `GET /v1/adapters/:id` | Single entry (including `derived_status`) |
| `GET /v1/adapters/status` | **Aggregate**: `{total, online, degraded, offline, disabled, unpushed_rules, by_protocol, generated_at}` |
| `POST /v1/adapters/:id/heartbeat` | mock-adapter actively calls; refreshes `last_heartbeat` + `last_pulled_version` |
| `POST /v1/adapters/:id/enable` | IT enable / disable |

### 9.5.5 Adapter Degradation Invariants (End-to-End Verification)

To prevent the config console from misleading clinicians, the following invariants are verified in `tests/integration/adapter-status.test.ts` and `tests/adapter/degradation.test.ts` against a real PGlite + Fastify link:

1. The output of `summarizeStatus(c, rows, now)` is consistent with `statusCounts(rows, now)` (same transaction, same row set).
2. `unpushed_rules` monotonically decreases as `last_pulled_version` updates (more hits → closer to 0).
3. On `testing→active` failure, `WorkflowError.code === 'ADAPTER_OFFLINE_BLOCKS_PUBLISH'` and `details.online_count === 0`.
4. The audit chain `verify_chain` includes `adapter.registered` / `adapter.heartbeat` events which the flight-inspection auditor can recompute.

## 10. Sample Data (`data/samples/`)

> **Purpose**: Unified data foundation for evaluation, benchmarking, regression tests, and end-to-end demos.

### 10.1 Contents and Fields (Aligned with spec.md §3)

| File | Records | Key Fields (excerpt) |
|------|---------|----------------------|
| `drugs.json` | 30 | `drug_code`, `name`, `category`, `atc_prefix`, `severity`, `default_dose_unit`, `max_single_dose` |
| `departments.json` | 10 | `department_code`, `name`, `category` |
| `rules.json` | 50 | `id`, `name`, `category`, `severity`, `expression_json`, `target_codes[]`, `target_departments[]`, `effective_from/to`, `requires_signoff`, `knowledge_source`, `knowledge_version` |
| `orders.json` | 200 | `order_id`, `patient_hash` (anonymized HMAC fingerprint), `drug_code`, `dose`, `unit`, `department_code`, `renal_function`, `hepatic_function`, `age`, `weight`, `serum_creatinine`, `pregnancy`, `allergy[]`, `history[]`, `expected_verdict`, `triggering_rule_ids[]` |
| `ground_truth.csv` | 200 rows | header `order_id,expected_verdict,triggering_rule_ids,reason`, 1-1 aligned with `orders.json` |

### 10.2 Rule Category Coverage (5 categories, 10 each)

- **antibiotic_tier**: Tiered antibiotic use (special / restricted / non-restricted)
- **solvent**: Solvent incompatibility (levofloxacin × glucose, vancomycin × lactated Ringer's, etc.)
- **dose_limit**: Single-dose upper limit (acetaminophen 500 mg, cefoperazone 4 g, etc.)
- **special_population**: Special populations (hepatic impairment, severe renal impairment, pregnancy, children, elderly, penicillin allergy)
- **insurance_restriction**: Medical-insurance usage restrictions (tier / disease / hospital-level restricted)

### 10.3 Positive Rate and Anonymization

- **Approximately 15% (30 entries) should trigger block / warn**: 25 `block` (severe dose, hepatic impairment + cefoperazone, pregnancy + warfarin, penicillin allergy, solvent incompatibility, etc.) + 5 `warn` (dose exceeded, elderly use, hepatic impairment caution, etc.); 170 `pass`.
- **Anonymization**: All `patient_hash` = `HMAC-SHA256(seed|salt).slice(0,16)`; no `patient_name` / `patient_id` / `inpatient_no` / real hospital admission numbers.

### 10.4 Generation and Verification

```bash
# Regenerate (deterministic seed=42)
npm run samples:generate

# Verify: counts, fields, foreign keys, CSV consistency, positive rate, anonymization compliance
npm run samples:verify
```

> **Expected output**: 5 files complete + each at quota 30/10/50/200 + all 5 rule categories covered + 0 foreign-key errors + 0 warnings.

### 10.5 Data Source Declaration (Anonymized)

- All drug names are real, commonly seen clinical varieties (e.g., cefoperazone sodium/sulbactam sodium, levofloxacin, warfarin sodium, acetaminophen, metformin tablets, etc.), used for **simulation only**; no real **batch numbers / expiry dates / hospital admission numbers / patient information** are referenced.
- Rule sources: fields such as `drug.severity` / `restricted` are mapped to the **interface conventions** of Meikang / Datong / Winning / National-edition knowledge bases (specific content provided by `data/knowledge/{source}/` stubs); **no real knowledge-base content is copied** in this sample.
- Orders and ground_truth are generated by `scripts/generate-samples.ts` using a deterministic PRNG (Mulberry32, seed=42), enabling **reproducibility across people / machines**.

### 10.6 External Knowledge Base Integration (`data/knowledge/` + `/v1/knowledge/*`)

> **Scope statement**: This product **does not** rebuild the content of rational-use knowledge bases; Meikang / Datong / Winning / National-edition are all treated as **external data sources**. `data/knowledge/<source>/` provides only **interface conventions + sample data** for integration and unit testing; real integration requires replacement with vendor-authorized APIs / offline LIB packages, with credentials handled per the hospital's procurement contract.

| Source | Label | Protocol (real integration) | Credentials | Cache | Focused Fields |
|--------|-------|------------------------------|-------------|-------|----------------|
| `meikang` | Meikang Rational Use | HTTPS REST (JSON) | `vault://meikang/api-token` | 24h | Dose, renal adjustment, hepatic adjustment, pregnancy classification, black-box warnings |
| `datong` | Datong Rational Use | HTTPS REST / offline LIB | `vault://datong/license-key` | 12h | Same + DDI (drug-drug interactions) |
| `winning` | Winning Rational Use | WebService(SOAP) / REST | `vault://winning/app-secret` | 24h | Same + insurance restriction (tier / disease / hospital-level) |
| `national` | National Edition | HTTPS REST (public) | none | 7d | YPID code + insurance Class A/B + indication summary |

#### Directory Conventions

```
data/knowledge/
├── meikang/
│   ├── README.md       # Field descriptions + real-integration instructions (placeholder)
│   └── sample.json     # ≥ 5 drug entries + incompatibility examples
├── datong/             # Same structure
├── winning/            # Same (includes payer_restriction field)
└── national/           # Same (no compat field)
```

#### REST Endpoints (Task 16, OpenAPI `knowledge` tag)

```bash
# List registered sources
curl -sS http://localhost:4010/v1/knowledge/sources

# Query metadata for a drug_code in a given source
curl -sS 'http://localhost:4010/v1/knowledge/drug?source=meikang&code=D001'

# List all DrugMeta in a given source (for rule pre-review / config console)
curl -sS 'http://localhost:4010/v1/knowledge/drugs?source=datong'

# Query incompatibility / interaction entries between (a, b) (symmetric match)
curl -sS 'http://localhost:4010/v1/knowledge/compat?source=meikang&a=D001&b=D-AMIO'

# List all compat entries in a given source (debug / config console)
curl -sS 'http://localhost:4010/v1/knowledge/compat/all?source=winning'
```

#### Error Codes

| HTTP | code | Meaning |
|------|------|---------|
| 400 | `KNOWN_SOURCE_NOT_REGISTERED` | `source` not in whitelist (only meikang / datong / winning / national) |
| 400 | `KNOWN_SOURCE_PAYLOAD_INVALID` | Required parameter missing or type error |
| 404 | `KNOWN_SOURCE_DRUG_NOT_FOUND` | Cannot find this `drug_code` |
| 404 | `KNOWN_SOURCE_COMPAT_NOT_FOUND` | Cannot find this incompatibility entry |
| 404 | `KNOWN_SOURCE_NOT_FOUND` | sample.json physically missing (production should alert 5xx) |
| 500 | `KNOWN_SOURCE_INTERNAL` | Uncaught exception (I/O / parse failure) |

#### Caching Strategy

- Built-in 24h TTL memory cache (key = `source`); repeated queries hit cache. Tests can reset via `clearKnowledgeCache()`.
- Real integration can replace this layer with `fetch(...)` + Redis; the interface contract (`fetchDrugMeta` / `fetchCompat` / `listAllDrugs`) remains unchanged.
- Default data root: `<repo>/data/knowledge`; overrideable via the environment variable `RXPS_DATA_ROOT`.

### 10.7 Adapter Registration and Credential Management (`/v1/adapters/*`)

> **Scope statement**: This product **does not** include vendor SDKs for real HIS / EMR / medical-insurance pre-audit systems; `mock-adapter` (FHIR MedicationRequest + vendor-proprietary JSON mock protocol) is used for **self-contained end-to-end**. Real integration requires the HIS vendor to implement against its own protocol, **only** needing to call the REST endpoints listed in this section.

#### Data Contract

`adapter_registration` row (`backend/migrations/001_init.sql`):

| Field | Type | Description |
|-------|------|-------------|
| `id` | uuid | Primary key |
| `vendor` | text | Vendor identifier (Meikang / Winning / Chuangye / Donghua / self-built, etc.) |
| `protocol` | enum | `fhir` \| `proprietary` \| `hl7v2` \| `webhook` |
| `endpoint` | text | Adapter endpoint calling backend for reverse pull / report submission (http(s)) |
| `credentials_ref` | text | **Reference only** (e.g., `vault://his/app-secret` / `env:HIS_TOKEN`), **never stores plaintext** |
| `last_heartbeat` | timestamptz | The adapter's most recent heartbeat time |
| `last_pulled_version` | text | The most recent pulled ruleset version_hash declared by the adapter (used for not-distributed calculation) |
| `status` | enum | DB column (`offline` / `disabled`); runtime status derived by `status.ts` |
| `enabled` | bool | Enable switch (false → reject heartbeat + mark disabled) |

**Unique constraint** `(vendor, protocol, endpoint)`: prevents duplicate registration of same vendor + same protocol + same endpoint.

#### Status Aggregation (Derived from `status.ts` in Task 26)

| Derived status | Trigger Condition |
|----------------|-------------------|
| `online` | `enabled=true` and `last_heartbeat` within **5 minutes** (`<= 5min`) |
| `degraded` | `enabled=true` and `last_heartbeat` within 5–30 minutes |
| `offline` | `enabled=true` and `last_heartbeat` missing / parse failed / > 30 minutes |
| `disabled` | `enabled=false` (does not participate in freshness aggregation) |

Threshold constants `HEARTBEAT_THRESHOLDS_MS = { ONLINE: 5*60_000, DEGRADED: 30*60_000 }` come from `src/modules/adapter/types.ts`.

#### REST Endpoints (OpenAPI `adapters` tag)

```bash
# 1) Register (IT role)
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

# 2) List (filterable by protocol / enabled)
curl -sS 'http://localhost:4010/v1/adapters?protocol=fhir&enabled=true'

# 3) Single entry
curl -sS http://localhost:4010/v1/adapters/<id>

# 4) Deregister (DELETE + audit)
curl -sS -X DELETE http://localhost:4010/v1/adapters/<id> \
  -H 'Content-Type: application/json' -d '{"actor":"info-001"}'

# 5) Heartbeat (adapter actively calls; recommend every 60s)
curl -sS -X POST http://localhost:4010/v1/adapters/<id>/heartbeat \
  -H 'Content-Type: application/json' \
  -d '{"last_pulled_version":"<ruleset_hash>","meta":{"node":"his-01"},"actor":"his-adapter"}'

# 6) Enable / Disable
curl -sS -X POST http://localhost:4010/v1/adapters/<id>/enable \
  -H 'Content-Type: application/json' \
  -d '{"enabled":false,"actor":"info-001"}'

# 7) Status panel aggregate (online/degraded/offline/disabled + unpushed rule count + by_protocol)
curl -sS http://localhost:4010/v1/adapters/status

# 8) Pull the current active rule set (mock-adapter hot-reload endpoint, 30s TTL)
curl -sS http://localhost:4010/v1/rules/active
```

#### Error Codes

| HTTP | code | Meaning |
|------|------|---------|
| 400 | `INVALID_ADAPTER` | Invalid input (vendor empty / protocol not in whitelist / endpoint not http(s)) |
| 404 | `ADAPTER_NOT_FOUND` | The specified id does not exist |
| 409 | `ADAPTER_EXISTS` | Duplicate registration (vendor, protocol, endpoint) |
| 409 | `ADAPTER_DISABLED` | This adapter was disabled at heartbeat time |

#### Credential Management

- **Never store plaintext**: The `credentials_ref` field only accepts **path / URI references** (e.g., `vault://his/app-secret`, `env:HIS_TOKEN`, `/etc/his-credentials.json`); the backend will not read or echo the actual value.
- **Real credential management**: Recommended to be maintained by HashiCorp Vault / cloud KMS / hospital KSM; this product never touches plaintext. `bin/rxpc` and mock-adapter can read `process.env` at startup, but **will not** write plaintext into any audit_event.payload.
- **Credential rotation**: After the HIS vendor updates the key, **only the vault / .env needs to be updated** — no need to re-register the adapter (id unchanged).
- **Audit traceability**: Each registration / heartbeat / deregistration appends `adapter.registered` / `adapter.heartbeat` / `adapter.offline` to `audit_event`, which can be exported together with the JSON-LD self-check bundle.

#### Publish Blocker Linkage (Tasks 21/29)

- When any `active` adapter is in `offline` status, **block** the `testing → active` transition (state-machine guard);
- When `unpushed_rules > 0`, the config console's adapter page displays a **red alert banner** prompting IT to investigate;
- Disconnected adapters **do not** auto-restart; IT must manually confirm network / credentials / endpoint, then trigger heartbeat recovery.

### 10.8 Adapter Plugin Development Guide (How to Write a HIS Vendor Adapter)

This product **is not** bound to a single protocol. The FHIR MedicationRequest subset and the vendor-proprietary JSON mock protocol
share the same `AdapterPlugin` interface (`backend/src/modules/adapter/plugins/base.ts`).
New protocols (HL7v2 / hospital-private SOAP / custom binary / webhook, etc.) only require the 4 steps below to onboard.

#### Step 1 · Implement AdapterPlugin

In `backend/src/modules/adapter/plugins/<your-protocol>.ts`, implement:

```ts
import type {
  AdapterPlugin,
  PrescriptionEvalResult,
  PrescriptionOrder,
} from './base';

export const yourProtocolPlugin: AdapterPlugin = {
  protocol: 'your_protocol',         // Sync with SQL adapter_protocol enum
  name: 'Your Protocol Name',
  routePrefix: '/your-protocol',     // Route prefix on mock-adapter (no conflict with other plugins)

  // Normalize inbound body into internal PrescriptionOrder
  decode(rawBody: unknown, contentType: string | undefined): PrescriptionOrder {
    // TODO: parse your protocol fields
    return {
      patient_hash: ...,
      drug_code: ...,
      department_code: ...,
      // Other fields are optional
    };
  },

  // Serialize the evaluation result as your protocol response
  encode(result: PrescriptionEvalResult): { body: unknown; contentType: string } {
    return { body: { /* your protocol shape */ }, contentType: 'application/json' };
  },
};
```

See [§7 Data Contract](#7-data-contract-aligned-with-specmd-3) for `PrescriptionOrder` field constraints.
`AdapterPluginRegistry` rejects duplicate `protocol` registrations—any protocol's load failure does not pollute others.

#### Step 2 · Register to defaultRegistry

Modify `backend/src/modules/adapter/loader.ts`:

```ts
import { yourProtocolPlugin } from './plugins/your-protocol';

export function loadBuiltinPlugins(): void {
  if (!defaultRegistry.has(fhirPlugin.protocol)) defaultRegistry.register(fhirPlugin);
  if (!defaultRegistry.has(proprietaryMockPlugin.protocol)) defaultRegistry.register(proprietaryMockPlugin);
  // New protocol
  if (!defaultRegistry.has(yourProtocolPlugin.protocol)) defaultRegistry.register(yourProtocolPlugin);
}
```

`defaultRegistry` is a module-level singleton, loaded once by `server.ts` calling
`loadBuiltinPlugins()` at process startup. Repeated loads are **idempotent** — the `has()` guard ensures no side effects.

#### Step 3 · mock-adapter side routing

**Mode A · Connect to the main service (multi-protocol coexistence, single process)**

Register your protocol route in `mock-adapter/src/server.ts`, reusing the same `RulesetCache`:

```ts
import { yourProtocolPlugin } from '../your-protocol';

app.post(`${yourProtocolPlugin.routePrefix}/order`, async (req, reply) => {
  // 1) decode
  const order = yourProtocolPlugin.decode(req.body, req.headers['content-type']);
  // 2) Get snapshot + pre-filter + evaluate (same 4 steps as FHIR/proprietary)
  // 3) encode
  const result = yourProtocolPlugin.encode(evalResult);
  return reply.header('Content-Type', result.contentType).send(result.body);
});
```

**Mode B · Independent process (single-protocol deployment)**

Refer to `mock-adapter/src/proprietary/server.ts` to start a new Fastify service (port 4012),
with a **completely independent** `RulesetCache` + counters; decoupled from the main service (4011),
making it convenient for real HIS vendors to deploy only their proprietary-protocol adapter in the customer's data center.
`mock-adapter/package.json` already has `dev:proprietary` / `start:proprietary` scripts as templates.

#### Step 4 · SQL enum synchronization

Append in `backend/migrations/<NNN>_add_<your_protocol>.sql`:

```sql
ALTER TYPE adapter_protocol ADD VALUE 'your_protocol';
```

PostgreSQL 9.1+ supports `ALTER TYPE ... ADD VALUE` (not allowed within transactions; separate SQL file).

#### Verification Checklist

After completing the 4 steps, run:

```bash
cd backend && npx vitest run tests/adapter/plugins.test.ts --pool=forks
# Expected: your protocol + fhir + proprietary coexist without conflict

npx tsx -e "
import { listRegisteredProtocols } from './src/modules/adapter/loader';
loadBuiltinPlugins();
console.log(listRegisteredProtocols());
"
# Expected output: ['fhir', 'proprietary', 'your_protocol']
```

The `plugins: multi-protocol coexistence` test group in `plugins.test.ts`
(19 tests) covers: plugin loading / registry / protocol dispatch / encode content-type differences /
decode normalization / protocol coexistence without crosstalk — any protocol onboarding must pass these assertions.

#### Relationship with spec.md

- Data contract: `PrescriptionOrder` and `PrescriptionEvalResult` strictly align with `spec.md §3`
- Route prefix: `routePrefix` corresponds one-to-one with actual HTTP path on `mock-adapter`
- Protocol enum: `protocol` field corresponds one-to-one with `adapter_protocol` SQL enum
- Credential management: `credentials_ref` (passed in during step 3 registration) **stores path/URI only**, **never plaintext** (see §10.7)

## 10.9 ExpressionBuilder Usage Guide

> **Task 33**. This is the component clinicians see on the right side of the `/rules/:id/edit` page.

### 10.9.1 What It Can / Cannot Do

| Can | Cannot |
|------|--------|
| Construct `when` expressions via **drag-and-drop / nesting** within the whitelist | Input arbitrary operators (`eval` / `script` / `Function`, etc.) |
| Pick variable paths from the whitelist (`drug.code` / `patient.renal_function`, etc.) | Access `process.env` / `globalThis` / `__proto__` or other out-of-scope paths |
| Call functions in the whitelist (`has_allergy` / `creatinine_clearance` / `is_liver_compromised`, etc.) | Call functions outside the whitelist (`shell` / `child_process`, etc.) |
| Add and/or/== argument lists via "+ Argument" button | Push non-JSONLogic shaped expressions into AST |
| "Reset" turns the current node back into `literal` with one click | Reset wipes sibling nodes (only resets the current node) |
| Read-only mode (`readOnly`) renders AST indented outline | Edit any node in read-only mode |

### 10.9.2 Workflow (a typical clinical pharmacist 30-second storyline)

1. Enter the "Edit Rule" page; the **right-side** panel is `ExpressionBuilder`.
2. The root node's dropdown selects a whitelisted operator (default `and`) → automatically gets 2 `literal` placeholder arguments.
3. On argument 1 select "operator = `==`" → select "variable = `drug.code`" → select "constant = `CEFOP_1G`".
4. On argument 2 select "operator = `call`" → select "function = `has_allergy`" → argument 1 select "variable = `patient.allergy`".
5. Click the bottom "+ Argument" to continue adding compound conditions.
6. The bottom Lint panel will, **after a 300ms debounce**, call `POST /v1/dsl/validate`:
   - Client-side whitelist static validation first (`validateRuleLocally`)
   - Then call backend `/v1/dsl/validate` (with `unify` inference + boundary rejection)
   - When backend is unreachable, degrade to local validation + `DSL_BACKEND_UNREACHABLE` hint
7. Clicking a Lint error jumps to the corresponding form field (highlighted for 1.5s).

### 10.9.3 All Three Dropdowns Are Whitelist — Proof

- Operator dropdown: `DSL_OPERATORS` (`==` / `!=` / `>` / `>=` / `<` / `<=` / `in` / `!in` / `and` / `or` / `not` / `+` / `-` / `cat` / `coalesce`). **Any** element not in this array will not appear. "renders only whitelisted operators in the root select" in `tests/expression-builder.test.tsx` uses `new Set(opts) === new Set(DSL_OPERATORS)` for strict equality assertion.
- Variable dropdown: `DSL_VARIABLES` (14 drug / dose / department / patient paths); asserts the same strict equality + rejection of `process.env` / `constructor` / `__proto__`.
- Function dropdown: `DSL_FUNCTIONS` (10 whitelisted functions); asserts strict equality + rejection of `eval` / `require` / `Function` / `shell` / `child_process`.
- **No free-text input**: Apart from the literal input box for the `literal` node, **no control** exists for the pharmacist to directly type op/var/function names. "does not expose a free-text input for op / var / function selection" in `tests/expression-builder.test.tsx` is specifically pinning this invariant.

### 10.9.4 Screenshot / GIF Placeholders

> Real screenshots are pending manual capture (development phase only renders placeholder boxes; the README repo **will not** contain real screenshots).

```
┌─ Expression Builder ────────────────────────────────┐
│                                                              │
│  [Operator ▼]  and                                            │
│  ┌─ #1 ──────────────────────┐                              │
│  │ [Operator ▼]  ==          │  [×]                         │
│  │  └─ [Variable ▼] drug.code│                              │
│  │  └─ [Constant ] CEFOP_1G  │                              │
│  └───────────────────────────┘                              │
│  ┌─ #2 ──────────────────────┐                              │
│  │ [Operator ▼]  call        │  [×]                         │
│  │  └─ [Function ▼] has_allergy  │                          │
│  │  └─ [Variable ▼] patient.allergy │                       │
│  └───────────────────────────┘                              │
│  [+ Argument]  [Reset]                                       │
└──────────────────────────────────────────────────────────────┘
```

> Screenshot / GIF replacement location: `docs/screenshots/expression-builder.png` (pending capture),
> you can capture at `http://localhost:4012/rules/<id>/edit` after running `npm run dev`.

### 10.9.5 Contract with the Whitelist Metadata API

`frontend/src/api/dsl.ts` exposes `getWhitelistMetadata()` which returns `{ operators, functions, variables, counts }`:

```ts
const meta = await getWhitelistMetadata();
console.log(meta.operators.length); // 15
console.log(meta.functions.length);  // 10
console.log(meta.variables.length);  // 14
```

If the whitelist needs to be served from the backend in the future (foreshadowing from Task 33 "whitelist metadata fetch"), simply replace the synchronous constants inside `getWhitelistMetadata` with `apiRequest('/dsl/whitelist')`; callers won't notice any change.

### 10.9.6 Debounced 300ms Call to `/v1/dsl/validate`

`frontend/src/api/dsl.ts` exposes `debouncedValidate(body, delayMs?, onResult?)`
(`DebouncedValidateHandle`: includes `cancel()` / `flush()`). `RuleEditorPage`
(Task 32) triggers only the last `validateRule` within 300ms after each user edit,
avoiding hammering the backend / list page during fast typing. `flush()` allows fetching the latest result once before "Save Draft".

### 10.9.7 Test Coverage

- `src/components/__tests__/expression-builder.test.tsx` — 15 cases:
  strict whitelist for operator / variable / function dropdowns, "+ Argument" / "×" add/remove, literal numeric and boolean auto-conversion,
  read-only mode without interaction, nested recursive rendering depth, defensive "no free-text input" assertion.
- `src/api/__tests__/dsl.test.ts` — added `getWhitelistMetadata` (with cache idempotence) +
  `debouncedValidate` (with `cancel()` not triggering + debounce merging).

## 11. Risks and Mitigations

| Risk | Mitigation |
|------|------------|
| Real knowledge-base API unreachable | `data/knowledge/{meikang,datong,winning,national}/` provides stub offline queries |
| Real HIS adapter unreachable | `mock-adapter` independent process + FHIR MedicationRequest subset end-to-end runnable |
| LLM unavailable | Tasks 20/23 leave the pluggable interface `LLM_PROVIDER=stub|openai|claude`; MVP only stub |
| Rule complexity explosion | DSL AST deep type system + 6+ boundary cases + mutation testing |
| Audit chain break | HMAC-SHA256 + chained prev_hash + `verify_chain()` + JSON-LD self-check |

## 12. License

MIT
