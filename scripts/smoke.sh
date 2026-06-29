#!/usr/bin/env bash
# rx-policy-station · 本地端到端 smoke test
# 起 backend / mock-adapter / frontend（Docker 不可用环境下的等价 docker compose up）
# 校验 /health / /docs / /docs/json / mock-adapter /medication-request
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT=$(pwd)
mkdir -p logs

PORT_BACKEND=${BACKEND_PORT:-4010}
PORT_ADAPTER=${ADAPTER_PORT:-4011}
PORT_FRONTEND=${FRONTEND_PORT:-4012}

cleanup() {
  echo ">> cleanup: stop background services"
  [[ -n "${BACKEND_PID:-}" ]] && kill "$BACKEND_PID" 2>/dev/null || true
  [[ -n "${ADAPTER_PID:-}" ]] && kill "$ADAPTER_PID" 2>/dev/null || true
  [[ -n "${FRONTEND_PID:-}" ]] && kill "$FRONTEND_PID" 2>/dev/null || true
  sleep 1
  pkill -f "tsx.*backend/src/server" 2>/dev/null || true
  pkill -f "tsx.*mock-adapter/src/server" 2>/dev/null || true
  pkill -f "vite --host 0.0.0.0 --port 4012" 2>/dev/null || true
}
trap cleanup EXIT

start_wait() {
  local name=$1 url=$2
  for i in $(seq 1 30); do
    if curl -sS -o /dev/null -w "%{http_code}" "$url" 2>/dev/null | grep -qE '^(200|301|302)$'; then
      echo ">> $name up: $url"
      return 0
    fi
    sleep 1
  done
  echo "!! $name 未在 30s 内启动: $url"
  return 1
}

echo "== 1. 校验 compose 语法 =="
node scripts/validate-compose.js

echo "== 2. 起 backend (port $PORT_BACKEND) =="
nohup npx tsx backend/src/server.ts > logs/backend.log 2>&1 &
BACKEND_PID=$!
start_wait "backend" "http://127.0.0.1:$PORT_BACKEND/health"

echo "== 3. 起 mock-adapter (port $PORT_ADAPTER) =="
nohup npx tsx mock-adapter/src/server.ts > logs/mock-adapter.log 2>&1 &
ADAPTER_PID=$!
start_wait "mock-adapter" "http://127.0.0.1:$PORT_ADAPTER/health"

echo "== 4. 起 frontend (port $PORT_FRONTEND) =="
(cd frontend && nohup npx vite --host 0.0.0.0 --port $PORT_FRONTEND > ../logs/frontend.log 2>&1) &
FRONTEND_PID=$!
start_wait "frontend" "http://127.0.0.1:$PORT_FRONTEND/"

echo ""
echo "== 5. 端到端断言 =="

assert_status() {
  local name=$1 url=$2 expected=$3
  local actual
  actual=$(curl -sS -o /dev/null -w "%{http_code}" "$url")
  if [[ "$actual" != "$expected" ]]; then
    echo "  FAIL: $name 期望 $expected 实际 $actual"
    exit 1
  fi
  echo "  OK:   $name $expected"
}

assert_status "backend /health"        "http://127.0.0.1:$PORT_BACKEND/health"      "200"
assert_status "backend /docs (UI)"     "http://127.0.0.1:$PORT_BACKEND/docs"        "200"
assert_status "backend /docs/json"     "http://127.0.0.1:$PORT_BACKEND/docs/json"  "200"
assert_status "mock-adapter /health"   "http://127.0.0.1:$PORT_ADAPTER/health"     "200"
assert_status "frontend /"             "http://127.0.0.1:$PORT_FRONTEND/"          "200"

# /health JSON 形态
HEALTH_BODY=$(curl -sS "http://127.0.0.1:$PORT_BACKEND/health")
echo "  backend /health body: $HEALTH_BODY"
echo "$HEALTH_BODY" | jq -e '.status == "ok" and .service == "rxps-backend"' >/dev/null \
  && echo "  OK:   /health JSON 形态正确" \
  || { echo "  FAIL: /health JSON 形态"; exit 1; }

# OpenAPI 3.0 校验
OPENAPI=$(curl -sS "http://127.0.0.1:$PORT_BACKEND/docs/json")
echo "$OPENAPI" | jq -e '.openapi | startswith("3.")' >/dev/null \
  && echo "  OK:   OpenAPI 3.x" \
  || { echo "  FAIL: OpenAPI 版本"; exit 1; }
echo "$OPENAPI" | jq -e '.paths["/health"]' >/dev/null \
  && echo "  OK:   OpenAPI 含 /health" \
  || { echo "  FAIL: OpenAPI 缺 /health"; exit 1; }

# mock-adapter 鉴权
NO_AUTH=$(curl -sS -X POST -H "Content-Type: application/json" \
  -d '{"patient_hash":"abc","drug_code":"X1","dose_value":2,"dose_unit":"g","department_code":"D1"}' \
  "http://127.0.0.1:$PORT_ADAPTER/medication-request")
echo "  no-auth body: $NO_AUTH"
echo "$NO_AUTH" | jq -e '.error == "unauthorized"' >/dev/null \
  && echo "  OK:   mock-adapter 未鉴权被拒" \
  || { echo "  FAIL: mock-adapter 鉴权"; exit 1; }

WITH_AUTH=$(curl -sS -X POST -H "Content-Type: application/json" -H "X-Adapter-Token: stub" \
  -d '{"patient_hash":"abc","drug_code":"X1","dose_value":2,"dose_unit":"g","department_code":"D1"}' \
  "http://127.0.0.1:$PORT_ADAPTER/medication-request")
echo "  with-auth body: $WITH_AUTH"
echo "$WITH_AUTH" | jq -e '.accepted == true' >/dev/null \
  && echo "  OK:   mock-adapter 鉴权通过 + 业务回执" \
  || { echo "  FAIL: mock-adapter 业务回执"; exit 1; }

# frontend 含项目名
FRONT_BODY=$(curl -sS "http://127.0.0.1:$PORT_FRONTEND/")
echo "$FRONT_BODY" | grep -q "rx-policy-station" \
  && echo "  OK:   frontend 含 'rx-policy-station'" \
  || { echo "  FAIL: frontend 标题缺失"; exit 1; }

echo ""
echo "✅ rx-policy-station smoke test 通过（compose 语法 + 4 service 端到端）"
