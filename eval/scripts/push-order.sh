#!/usr/bin/env bash
# rx-policy-station · eval/scripts/push-order.sh
#
# 任务 40 · mock-adapter 推送医嘱 + 验证拦截回执
#
# 用法：
#   BACKEND_URL=http://127.0.0.1:4010 \
#   ADAPTER_URL=http://127.0.0.1:4011 \
#   ORDER_FILE=eval/fixtures/orders/liver-failure-cefoperazone.json \
#   bash eval/scripts/push-order.sh
#
# 步骤：
#   1. 读取医嘱 JSON（脱敏样例表）
#   2. POST /v1/__demo/eval-order  → 后端按当前 active 规则集评估
#   3. 解析 verdict + hits[]
#   4. 断言：verdict == expected（默认 block；肝功能不全 + 头孢哌酮 应触发 R0001）
#
# 设计取舍：
#   - 直接调后端 /v1/__demo/eval-order 走「pull 路径」等价于「mock-adapter 推 FHIR →
#     拉 /v1/rules/active → 求值」，绕过真实 FHIR 适配器（demo 简洁性）
#   - 若 mock-adapter 真实运行，eval/demo.sh 也可切到 FHIR 路径

set -uo pipefail

BACKEND_URL="${BACKEND_URL:-http://127.0.0.1:4010}"
ADAPTER_URL="${ADAPTER_URL:-http://127.0.0.1:4011}"
ORDER_FILE="${ORDER_FILE:-eval/fixtures/orders/liver-failure-cefoperazone.json}"
EXPECTED_VERDICT="${EXPECTED_VERDICT:-block}"

if [ ! -f "$ORDER_FILE" ]; then
  echo "[push-order] ERROR: ORDER_FILE not found: $ORDER_FILE" >&2
  exit 1
fi
if ! command -v jq >/dev/null 2>&1; then
  echo "[push-order] ERROR: jq required" >&2
  exit 1
fi

# 1) 读取医嘱
ORDER_JSON=$(cat "$ORDER_FILE")
ORDER_ID=$(echo "$ORDER_JSON" | jq -r '.id // "unknown"')
DRUG=$(echo "$ORDER_JSON" | jq -r '.drug_code // "unknown"')
DEPT=$(echo "$ORDER_JSON" | jq -r '.department // "unknown"')
HEPATIC=$(echo "$ORDER_JSON" | jq -r '.patient_ctx.hepatic_function // "unknown"')
echo "[push-order] order_id=$ORDER_ID drug=$DRUG dept=$DEPT hepatic=$HEPATIC (expected=$EXPECTED_VERDICT)"

# 2) 评估
EVAL_BODY=$(jq -n --argjson o "$ORDER_JSON" '{order: $o}')
EVAL_RES=$(curl -sS -X POST -H 'Content-Type: application/json' \
  -d "$EVAL_BODY" "$BACKEND_URL/v1/__demo/eval-order")
EVAL_VERDICT=$(echo "$EVAL_RES" | jq -r '.verdict // .error.code // empty')
HITS_COUNT=$(echo "$EVAL_RES" | jq -r '.hits | length // 0')
HITS_JSON=$(echo "$EVAL_RES" | jq -c '.hits // []')

if [ -z "$EVAL_VERDICT" ]; then
  echo "[push-order] ERROR: eval failed: $EVAL_RES" >&2
  exit 1
fi
echo "[push-order] step 1: eval verdict=$EVAL_VERDICT hits=$HITS_COUNT rules=$(echo "$HITS_JSON" | jq -r '.[].rule_id' | paste -sd, -)"

# 3) 断言
if [ "$EVAL_VERDICT" != "$EXPECTED_VERDICT" ]; then
  echo "[push-order] ERROR: expected verdict=$EXPECTED_VERDICT got=$EVAL_VERDICT" >&2
  exit 1
fi
echo "[push-order] step 2: verdict 匹配 ($EVAL_VERDICT == $EXPECTED_VERDICT)"

# 4) 可选：推 FHIR 到真实 mock-adapter（若运行中）
if curl -sS -o /dev/null -w '%{http_code}' "$ADAPTER_URL/health" | grep -q '200'; then
  FHIR_BUNDLE=$(jq -n --argjson o "$ORDER_JSON" '
    {
      resourceType: "Bundle",
      type: "transaction",
      entry: [{
        resource: {
          resourceType: "MedicationRequest",
          id: $o.id,
          status: "active",
          medicationCodeableConcept: { coding: [{ code: $o.drug_code, display: $o.drug.name }] },
          subject: { reference: ("Patient/" + $o.patient_hash) },
          encounter: { reference: ("Encounter/" + $o.department) },
          dosageInstruction: [{
            doseAndRate: [{ doseQuantity: { value: $o.dose.value, unit: $o.dose.unit } }],
          }],
          extension: [{
            url: "http://rxps.local/fhir/patient-ctx",
            valuePatientCtx: $o.patient_ctx,
          }],
        },
        request: { method: "POST", url: "MedicationRequest" },
      }],
    }')
  FHIR_RES=$(curl -sS -X POST -H 'Content-Type: application/json' \
    -d "$FHIR_BUNDLE" "$ADAPTER_URL/fhir/MedicationRequest")
  FHIR_VERDICT=$(echo "$FHIR_RES" | jq -r '.entry[0].resource.contained[]? | select(.resourceType=="OperationOutcome") | .issue[0].details.text // .verdict // empty' 2>/dev/null || echo "")
  echo "[push-order] step 3: FHIR push to mock-adapter OK${FHIR_VERDICT:+ verdict=$FHIR_VERDICT}"
else
  echo "[push-order] step 3: mock-adapter not running, 跳过 FHIR 推送（仅 backend 评估路径）"
fi

echo "ORDER_ID=$ORDER_ID"
echo "VERDICT=$EVAL_VERDICT"
echo "HITS=$HITS_JSON"
