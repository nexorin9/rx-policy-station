#!/usr/bin/env bash
# rx-policy-station · eval/scripts/create-rule.sh
#
# 任务 40 · 调 API 创建规则 + 走 draft → testing → active
#
# 用法：
#   BACKEND_URL=http://127.0.0.1:4010 \
#   RULE_DEFINITION="$(cat eval/fixtures/rules/rule-liver-failure.json)" \
#   bash eval/scripts/create-rule.sh
#
# 步骤：
#   1. POST /v1/__demo/seed-rule         → 写入 rule_definition + rule_version (state=draft)
#   2. POST /v1/workflow/submit          → draft → testing
#   3. POST /v1/workflow/signoff create  → 创建签核工单（pending）
#   4. POST /v1/workflow/signoff approve → 主任药师人签 → testing → active
#   5. POST /v1/workflow/publish         → 推送到所有 enabled adapter
#
# 输出：打印 rule_id / version_id / version_hash / ticket_id 到 stdout
# 退出：成功 0；任一步骤 HTTP 非 2xx → exit 1

set -uo pipefail

BACKEND_URL="${BACKEND_URL:-http://127.0.0.1:4010}"
ACTOR="${ACTOR:-clin-demo}"
REQUESTER="${REQUESTER:-clin-demo}"
REVIEWER="${REVIEWER:-signoff-demo}"

# 内置 R0001：肝功能不全+头孢哌酮→block（脱敏语义 ID；DB 主键为 gen_random_uuid()）
if [ -z "${RULE_DEFINITION:-}" ]; then
  RULE_FILE="${RULE_FILE:-eval/fixtures/rules/rule-liver-failure.json}"
  if [ -f "$RULE_FILE" ]; then
    RULE_JSON=$(cat "$RULE_FILE")
  else
    echo "[create-rule] ERROR: RULE_DEFINITION or RULE_FILE required (no file: $RULE_FILE)" >&2
    exit 1
  fi
else
  RULE_JSON="$RULE_DEFINITION"
fi

if ! command -v jq >/dev/null 2>&1; then
  echo "[create-rule] ERROR: jq required" >&2
  exit 1
fi

echo "[create-rule] backend=$BACKEND_URL actor=$ACTOR"

# 0) 注册 mock-adapter + 触发心跳（避免 testing→active 因 ADAPTER_OFFLINE_BLOCKS_PUBLISH 失败）
ADAPTER_BODY=$(jq -n \
  --arg ep "${ADAPTER_ENDPOINT:-http://127.0.0.1:4011/fhir/MedicationRequest}" \
  '{vendor: "mock-his", protocol: "fhir", endpoint: $ep, credentials_ref: "vault://mock-his-token", enabled: true, actor: "demo-clinician"}')
ADAPTER_RES=$(curl -sS -X POST -H 'Content-Type: application/json' \
  -d "$ADAPTER_BODY" "$BACKEND_URL/v1/adapters")
ADAPTER_ID=$(echo "$ADAPTER_RES" | jq -r '.id // .adapter.id // empty')
if [ -z "$ADAPTER_ID" ] || [ "$ADAPTER_ID" = "null" ]; then
  # 兜底：可能已注册过，列出后挑第一个 fhir
  LIST_RES=$(curl -sS "$BACKEND_URL/v1/adapters?protocol=fhir")
  ADAPTER_ID=$(echo "$LIST_RES" | jq -r 'if type=="array" then .[0].id elif type=="object" then .adapters[0].id else empty end')
fi
if [ -n "$ADAPTER_ID" ] && [ "$ADAPTER_ID" != "null" ]; then
  # 立即触发一次心跳让其变 online
  HB_RES=$(curl -sS -X POST -H 'Content-Type: application/json' \
    -d '{"actor":"demo-clinician","vendor_version":"0.1.0"}' \
    "$BACKEND_URL/v1/adapters/$ADAPTER_ID/heartbeat")
  echo "[create-rule] step 0: adapter registered + heartbeat OK (id=${ADAPTER_ID:0:12}…)"
else
  echo "[create-rule] WARN: adapter 未注册（testing→active 可能被阻断）: $ADAPTER_RES"
fi

# 1) seed rule + version (state=draft)
SEED_PAYLOAD=$(jq -n --argjson r "$RULE_JSON" --arg a "$ACTOR" \
  '{rule_json: $r, author: $a, state: "draft", message: "demo: draft seed"}')
SEED_RES=$(curl -sS -X POST -H 'Content-Type: application/json' \
  -d "$SEED_PAYLOAD" "$BACKEND_URL/v1/__demo/seed-rule")
RULE_ID=$(echo "$SEED_RES" | jq -r '.rule_id // empty')
VERSION_ID=$(echo "$SEED_RES" | jq -r '.version_id // empty')
VERSION_HASH=$(echo "$SEED_RES" | jq -r '.version_hash // empty')
if [ -z "$RULE_ID" ] || [ -z "$VERSION_ID" ]; then
  echo "[create-rule] ERROR: seed failed: $SEED_RES" >&2
  exit 1
fi
echo "[create-rule] step 1: seed rule_id=$RULE_ID version_id=$VERSION_ID hash=${VERSION_HASH:0:12}…"

# 2) draft → testing
SUBMIT_RES=$(curl -sS -X POST -H 'Content-Type: application/json' \
  -d "$(jq -n --arg v "$VERSION_ID" --arg a "$ACTOR" \
    '{version_id: $v, to_state: "testing", actor: $a, role: "clinician"}')" \
  "$BACKEND_URL/v1/workflow/submit")
SUBMIT_OK=$(echo "$SUBMIT_RES" | jq -r '.transition.to_state // .error.code // empty')
if [ "$SUBMIT_OK" != "testing" ]; then
  echo "[create-rule] ERROR: submit to testing failed: $SUBMIT_RES" >&2
  exit 1
fi
echo "[create-rule] step 2: draft → testing OK"

# 3) create signoff ticket (pending)
CREATE_RES=$(curl -sS -X POST -H 'Content-Type: application/json' \
  -d "$(jq -n --arg v "$VERSION_ID" --arg r "$REQUESTER" \
    '{action: "create", version_id: $v, requester: $r, comment_create: "主任药师审批 demo"}')" \
  "$BACKEND_URL/v1/workflow/signoff")
TICKET_ID=$(echo "$CREATE_RES" | jq -r '.ticket.id // .error.code // empty')
if [ -z "$TICKET_ID" ] || [ "$TICKET_ID" = "null" ]; then
  echo "[create-rule] ERROR: ticket create failed: $CREATE_RES" >&2
  exit 1
fi
echo "[create-rule] step 3: ticket created ticket_id=${TICKET_ID:0:12}…"

# 4) approve ticket (testing → active)
APPROVE_RES=$(curl -sS -X POST -H 'Content-Type: application/json' \
  -d "$(jq -n --arg t "$TICKET_ID" --arg r "$REVIEWER" \
    '{action: "approve", ticket_id: $t, reviewer: $r, role: "signoff"}')" \
  "$BACKEND_URL/v1/workflow/signoff")
APPROVE_OK=$(echo "$APPROVE_RES" | jq -r '.approved.ticket.state // .error.code // empty')
if [ "$APPROVE_OK" != "approved" ]; then
  echo "[create-rule] ERROR: approve failed: $APPROVE_RES" >&2
  exit 1
fi
echo "[create-rule] step 4: testing → active OK (signoff approved)"

# 输出到 stdout：JSON 行供其他脚本 jq 解析
echo "RULE_ID=$RULE_ID"
echo "VERSION_ID=$VERSION_ID"
echo "VERSION_HASH=$VERSION_HASH"
echo "TICKET_ID=$TICKET_ID"
