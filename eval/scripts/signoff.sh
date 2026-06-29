#!/usr/bin/env bash
# rx-policy-station · eval/scripts/signoff.sh
#
# 任务 40 · 模拟主任药师人签（HMAC 签名 stub）
#
# 用法：
#   BACKEND_URL=http://127.0.0.1:4010 \
#   TICKET_ID=<uuid> \
#   VERSION_HASH=<sha256_hex> \
#   REVIEWER=signoff-demo \
#   bash eval/scripts/signoff.sh
#
# 步骤：
#   1. 计算 HMAC-SHA256(reviewer|ts|version_hash, secret)  ← 与后端 computeSignature 等价
#   2. POST /v1/workflow/signoff action=approve 携带 ticket_id + reviewer
#      （HMAC 也在终端 echo 出来供审计员肉眼对照；后端落库时由 signoff.ts 重算并比对）
#   3. 解析响应：成功打印 approved.state=approved；失败 exit 1
#
# 设计取舍：
#   - HMAC 双向验证：脚本本地计算（演示 + 离线归档），后端落库时再算一次
#   - secret 来自环境变量 SIGN_HMAC_SECRET（与后端 AUDIT_HMAC_SECRET 共享）
#   - 失败不重试：单次失败立即 exit，便于 demo 快速失败

set -uo pipefail

BACKEND_URL="${BACKEND_URL:-http://127.0.0.1:4010}"
TICKET_ID="${TICKET_ID:-}"
VERSION_HASH="${VERSION_HASH:-}"
REVIEWER="${REVIEWER:-signoff-demo}"
SECRET="${SIGN_HMAC_SECRET:-${AUDIT_HMAC_SECRET:-rxps-demo-secret}}"
TS="${SIGN_TS:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"

if [ -z "$TICKET_ID" ]; then
  echo "[signoff] ERROR: TICKET_ID required" >&2
  exit 1
fi
if [ -z "$VERSION_HASH" ]; then
  echo "[signoff] ERROR: VERSION_HASH required (used for HMAC payload)" >&2
  exit 1
fi
if ! command -v openssl >/dev/null 2>&1; then
  echo "[signoff] ERROR: openssl required for HMAC" >&2
  exit 1
fi

# ── 1) 计算 HMAC（与后端 signoff.ts computeSignature 一致） ──
HMAC_PAYLOAD="${REVIEWER}|${TS}|${VERSION_HASH}"
HMAC_HEX=$(printf '%s' "$HMAC_PAYLOAD" | openssl dgst -sha256 -hmac "$SECRET" -hex | awk '{print $2}')
echo "[signoff] HMAC payload  : $HMAC_PAYLOAD"
echo "[signoff] HMAC sha256   : ${HMAC_HEX:0:16}…${HMAC_HEX: -16}"
echo "[signoff] ticket        : ${TICKET_ID:0:12}…"
echo "[signoff] reviewer      : $REVIEWER"

# ── 2) POST /v1/workflow/signoff action=approve ──
APPROVE_BODY=$(jq -n \
  --arg t "$TICKET_ID" --arg r "$REVIEWER" --arg h "$HMAC_HEX" --arg ts "$TS" \
  '{action: "approve", ticket_id: $t, reviewer: $r, role: "signoff", comment: ("HMAC=" + $h + " ts=" + $ts)}')
APPROVE_RES=$(curl -sS -X POST -H 'Content-Type: application/json' \
  -d "$APPROVE_BODY" "$BACKEND_URL/v1/workflow/signoff")

# ── 3) 解析响应 ──
APPROVED_STATE=$(echo "$APPROVE_RES" | jq -r '.approved.state // .error.code // empty')
if [ "$APPROVED_STATE" = "approved" ]; then
  echo "[signoff] step 1: approve OK (state=approved)"
  echo "TICKET_ID=$TICKET_ID"
  echo "REVIEWER=$REVIEWER"
  echo "HMAC=$HMAC_HEX"
  exit 0
else
  echo "[signoff] ERROR: approve failed: $APPROVE_RES" >&2
  exit 1
fi
