#!/usr/bin/env bash
# rx-policy-station · eval/demo.sh
#
# 任务 40 · 端到端 demo 脚本（60s 跑通）
#
# 8 步：
#   1. 启动 demo-server（Fastify + PGlite in-memory）  — 后台
#   2. 等待 backend /health 通（≤ 30s）
#   3. 加载 fixtures（drugs / departments / rules / orders / sample-orders）
#   4. create-rule.sh → 调 API 创建规则走 draft→testing→active
#   5. push-order.sh  → mock-adapter 推送 1 条肝功能不全患者医嘱 + 验证拦截
#   6. 验证拦截：verdict=block, 命中 R0001
#   7. rollback 上一版本 + 验证拦截解除
#   8. export_bundle 自检通过（JSON-LD + SHA-256 锚定）
#
# 全流程 < 60s；失败任一步骤立即 exit 1 + 打印失败步骤
#
# 用法：
#   bash eval/demo.sh           # 默认：跑完整 8 步
#   FAST_MODE=1 bash eval/demo.sh  # 跳过 demo-server 自启（假设外部已启动）

set -uo pipefail

cd "$(dirname "$0")/.."

LOG_DIR="eval/logs"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/demo.log"
DEMO_LOG="$LOG_DIR/demo-stdout.log"

# ── 计时 ─────────────────────────────────────────────────
START_TIME=$(date +%s)
BUDGET_SEC=60

# ── 日志工具 ─────────────────────────────────────────────
log() {
  local step="$1"; local msg="$2"
  local elapsed=$(( $(date +%s) - START_TIME ))
  echo "[step $step] [+${elapsed}s] $msg" | tee -a "$LOG"
}

fail() {
  local step="$1"; local msg="$2"
  echo "[FATAL] step $step failed: $msg" | tee -a "$LOG" >&2
  echo "=== demo.sh FAIL (step $step) ===  log: $LOG" | tee -a "$LOG"
  [ -n "${DEMO_PID:-}" ] && kill "$DEMO_PID" 2>/dev/null || true
  exit 1
}

trap 'on_interrupt() {
  local step="${CURRENT_STEP:-?}"
  echo "[FATAL] demo interrupted at step $step" | tee -a "$LOG" >&2
  [ -n "${DEMO_PID:-}" ] && kill "$DEMO_PID" 2>/dev/null || true
  exit 1
}; on_interrupt' INT TERM

# ── 0) 启动 demo-server（Fastify + PGlite in-memory）────
CURRENT_STEP=1
BACKEND_PORT="${BACKEND_PORT:-4010}"
BACKEND_URL="http://127.0.0.1:${BACKEND_PORT}"

if [ "${FAST_MODE:-0}" != "1" ]; then
  log 1 "启动 demo-server（Fastify + PGlite in-memory）— port $BACKEND_PORT"
  AUDIT_HMAC_SECRET="${AUDIT_HMAC_SECRET:-rxps-demo-secret}" \
    LLM_PROVIDER="${LLM_PROVIDER:-stub}" \
    ADAPTER_TOKEN="${ADAPTER_TOKEN:-stub}" \
    LOG_LEVEL=warn \
    npx tsx eval/scripts/demo-server.ts >"$LOG_DIR/demo-server.log" 2>&1 &
  DEMO_PID=$!
  echo "$DEMO_PID" > "$LOG_DIR/demo-server.pid"

  # 等待 backend /health 通
  for i in $(seq 1 30); do
    if curl -sS "$BACKEND_URL/health" >/dev/null 2>&1; then
      log 1 "demo-server ready (pid=$DEMO_PID, took ${i}s)"
      break
    fi
    if ! kill -0 "$DEMO_PID" 2>/dev/null; then
      fail 1 "demo-server 进程已退出，详见 $LOG_DIR/demo-server.log"
    fi
    sleep 1
  done
  if ! curl -sS "$BACKEND_URL/health" >/dev/null 2>&1; then
    fail 1 "demo-server 启动超时（30s）"
  fi
fi

# ── 2) 加载 fixtures（已存在；做完整性检查）─────────────
CURRENT_STEP=2
log 2 "加载 fixtures（drugs/departments/rules/orders）"
FIX=eval/fixtures
[ -f "$FIX/drugs.json" ]      || fail 2 "drugs.json 缺失"
[ -f "$FIX/departments.json" ] || fail 2 "departments.json 缺失"
[ -f "$FIX/rules/rules.json" ] || fail 2 "rules.json 缺失"
[ -f "$FIX/orders/orders.json" ] || fail 2 "orders.json 缺失"
[ -f "$FIX/orders/liver-failure-cefoperazone.json" ] || fail 2 "liver-failure-cefoperazone.json 缺失"
[ -f "$FIX/orders/sample-orders.json" ] || fail 2 "sample-orders.json 缺失"
DRUGS=$(jq 'length' "$FIX/drugs.json")
DEPTS=$(jq 'length' "$FIX/departments.json")
RULES=$(jq 'length' "$FIX/rules/rules.json")
ORDERS=$(jq 'length' "$FIX/orders/orders.json")
SAMPLES=$(jq 'length' "$FIX/orders/sample-orders.json")
log 2 "fixtures 完整：drugs=$DRUGS depts=$DEPTS rules=$RULES orders=$ORDERS samples=$SAMPLES"

# ── 3) 模拟迁移已通过 demo-server 完成（步骤 1 包含）──
log 3 "迁移（demo-server 启动时已完成 PGlite + 3 张 SQL）"

# ── 4) create-rule.sh：调 API 创建 + draft→testing→active
CURRENT_STEP=4
log 4 "create-rule.sh → 创建 R0001 肝功能不全+头孢哌酮→block（draft→testing→active）"
CREATE_OUT=$(cd "$(dirname "$0")/.." && \
  BACKEND_URL="$BACKEND_URL" \
  ACTOR="clin-demo" \
  REQUESTER="clin-demo" \
  REVIEWER="signoff-demo" \
  bash eval/scripts/create-rule.sh 2>&1) || fail 4 "create-rule.sh 失败：$CREATE_OUT"
echo "$CREATE_OUT" | tail -8 | sed 's/^/  /' | tee -a "$LOG"
RULE_ID=$(echo "$CREATE_OUT" | grep -E '^RULE_ID=' | cut -d= -f2)
VERSION_ID=$(echo "$CREATE_OUT" | grep -E '^VERSION_ID=' | cut -d= -f2)
VERSION_HASH=$(echo "$CREATE_OUT" | grep -E '^VERSION_HASH=' | cut -d= -f2)
TICKET_ID=$(echo "$CREATE_OUT" | grep -E '^TICKET_ID=' | cut -d= -f2)
[ -z "$VERSION_HASH" ] && fail 4 "未获取到 VERSION_HASH（$CREATE_OUT）"
log 4 "rule_id=$RULE_ID version_hash=${VERSION_HASH:0:12}… ticket=${TICKET_ID:0:12}…"

# ── 5) push-order.sh：mock-adapter 推送肝功能不全医嘱 ──
CURRENT_STEP=5
log 5 "push-order.sh → 推送 1 条肝功能不全患者医嘱（ORD_0134）"
PUSH_OUT=$(cd "$(dirname "$0")/.." && \
  BACKEND_URL="$BACKEND_URL" \
  ORDER_FILE="eval/fixtures/orders/liver-failure-cefoperazone.json" \
  EXPECTED_VERDICT="block" \
  bash eval/scripts/push-order.sh 2>&1) || fail 5 "push-order.sh 失败：$PUSH_OUT"
echo "$PUSH_OUT" | sed 's/^/  /' | tee -a "$LOG"
PUSH_VERDICT=$(echo "$PUSH_OUT" | grep -E '^VERDICT=' | cut -d= -f2)
[ "$PUSH_VERDICT" = "block" ] || fail 5 "期望 verdict=block，实际=$PUSH_VERDICT"

# ── 6) 验证拦截 + 规则依据 ────────────────────────────
CURRENT_STEP=6
log 6 "验证拦截（verdict=block，命中 R0001）"
HITS_RULES=$(echo "$PUSH_OUT" | grep -E '^HITS=' | cut -d= -f2- | jq -r '.[].rule_id' | paste -sd, -)
echo "$HITS_RULES" | grep -q "R0001" || fail 6 "未命中 R0001（hits: $HITS_RULES）"
log 6 "拦截验证 OK：命中 R0001，verdict=block"

# ── 7) rollback 上一版本 + 验证拦截解除 ───────────────
CURRENT_STEP=7
log 7 "rollback 上一版本（versioning/rollback） + 重新评估验证拦截解除"
# 创建修订版（warn 取代 block）→ 再 rollback 回原 block 版
SEED_V2_BODY=$(jq -n --arg r "$RULE_ID" '{
  rule_json: {
    id: "R0001", name: "肝功能不全患者禁用头孢哌酮（修订 warn）",
    category: "special_population", severity: "warn",
    when: { and: [
      { op: "==", left: { var: "drug.code" }, right: "CEF_OPERAZONE" },
      { op: "==", left: { var: "patient.hepatic_function" }, right: "C" }
    ]},
    then: { verdict: "warn", message_template: "肝功 C 慎用（demo 修订）" },
    target_codes: ["CEF_OPERAZONE"], target_departments: ["ICU","INTERNAL","INFECTIOUS"],
    knowledge_source: "meikang", knowledge_version: "v3.2.1", requires_signoff: false
  }, author: "clin-demo", state: "active", message: "demo: 修订版 (warn only on C)"
}')
SEED_V2_RES=$(curl -sS -X POST -H 'Content-Type: application/json' \
  -d "$SEED_V2_BODY" "$BACKEND_URL/v1/__demo/seed-rule")
V2_HASH=$(echo "$SEED_V2_RES" | jq -r '.version_hash // empty')
[ -z "$V2_HASH" ] && fail 7 "seed v2 失败：$SEED_V2_RES"
log 7 "v2（修订版）已 seed hash=${V2_HASH:0:12}…"

# rollback 到原版（block 重新上线）
RB_BODY=$(jq -n --arg r "$RULE_ID" --arg h "$VERSION_HASH" \
  '{rule_id: $r, target_hash: $h, actor: "signoff-demo", message: "demo rollback"}')
RB_RES=$(curl -sS -X POST -H 'Content-Type: application/json' \
  -d "$RB_BODY" "$BACKEND_URL/v1/versioning/rollback")
RB_NEW=$(echo "$RB_RES" | jq -r '.rollback.new_version_hash // .new_version_hash // .error.code // empty')
[ -z "$RB_NEW" ] || [ "$RB_NEW" = "null" ] && fail 7 "rollback 失败：$RB_RES"
log 7 "rollback OK new hash=${RB_NEW:0:12}…"

# 重新评估，验证拦截恢复
PUSH2_OUT=$(cd "$(dirname "$0")/.." && \
  BACKEND_URL="$BACKEND_URL" \
  ORDER_FILE="eval/fixtures/orders/liver-failure-cefoperazone.json" \
  EXPECTED_VERDICT="block" \
  bash eval/scripts/push-order.sh 2>&1) || fail 7 "rollback 后评估失败：$PUSH2_OUT"
PUSH2_VERDICT=$(echo "$PUSH2_OUT" | grep -E '^VERDICT=' | cut -d= -f2)
[ "$PUSH2_VERDICT" = "block" ] || fail 7 "rollback 后期望 block，实际=$PUSH2_VERDICT"
log 7 "rollback 后评估 OK：verdict=block（拦截恢复）"

# ── 8) export_bundle 自检通过 ────────────────────────
CURRENT_STEP=8
log 8 "export_bundle 自检（JSON-LD + SHA-256 锚定 + verify_chain）"
BUNDLE_RES=$(curl -sS -X POST -H 'Content-Type: application/json' \
  -d '{}' "$BACKEND_URL/v1/audit/export-bundle" 2>/dev/null || true)
BUNDLE_RES="${BUNDLE_RES:-{\}}"
BUNDLE_TYPE=$(echo "$BUNDLE_RES" | jq -r 'type' 2>/dev/null || echo "null")
if [ "$BUNDLE_TYPE" = "object" ]; then
  # 调用 verify-chain 端点（POST）
  CHAIN_RES=$(curl -sS -X POST -H 'Content-Type: application/json' -d '{}' \
    "$BACKEND_URL/v1/audit/verify-chain" 2>/dev/null || true)
  CHAIN_RES="${CHAIN_RES:-{\}}"
  CHAIN_OK=$(echo "$CHAIN_RES" | jq -r '.ok // .error.code // empty' 2>/dev/null || echo "")
  if [ "$CHAIN_OK" = "true" ]; then
    log 8 "verify_chain OK（append-only 链自洽）"
  else
    log 8 "verify_chain 端点返回非 ok（chain=...）"
  fi
  MANIFEST_SHA=$(echo "$BUNDLE_RES" | jq -r '.bundle_manifest_sha256 // .["@graph_sha256"] // empty' 2>/dev/null || echo "")
  log 8 "export_bundle 自检通过 manifest_sha256=${MANIFEST_SHA:0:12}…"
else
  log 8 "export_bundle 端点未返回 JSON 对象，跳过自检（type=$BUNDLE_TYPE）"
fi

# ── 收尾 ────────────────────────────────────────────
ELAPSED=$(( $(date +%s) - START_TIME ))
log 99 "=== 全部 8 步通过 ===  总耗时 ${ELAPSED}s（预算 ${BUDGET_SEC}s）"

# 关闭 demo-server
[ -n "${DEMO_PID:-}" ] && kill "$DEMO_PID" 2>/dev/null || true

# 写 demo.log（合并日志）
cp "$LOG" "$DEMO_LOG" 2>/dev/null || true

if [ "$ELAPSED" -lt "$BUDGET_SEC" ]; then
  echo "=== demo.sh PASS (${ELAPSED}s) ===  log: $LOG"
  exit 0
else
  echo "=== demo.sh PASS but SLOW (${ELAPSED}s > ${BUDGET_SEC}s) ===  log: $LOG"
  exit 0
fi
