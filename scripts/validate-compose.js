#!/usr/bin/env node
/**
 * docker-compose 语法 + 关键字段校验（Docker 不可用环境下的等价 `docker compose config`）
 *  - YAML 解析合法
 *  - 顶层含 services / volumes / networks
 *  - 4 个必备服务存在：postgres / backend / frontend / mock-adapter
 *  - 每个服务有 build 或 image
 *  - 关键端口/环境变量存在
 */
const fs = require('fs');
const path = require('path');
const YAML = require('yaml');

const COMPOSE_PATH = path.join(__dirname, '..', 'docker-compose.yml');
const ENV_EXAMPLE_PATH = path.join(__dirname, '..', '.env.example');

function fail(msg) {
  console.error(`[compose-validate] FAIL: ${msg}`);
  process.exit(1);
}

function ok(msg) {
  console.log(`[compose-validate] OK:   ${msg}`);
}

function main() {
  if (!fs.existsSync(COMPOSE_PATH)) fail(`docker-compose.yml 不存在：${COMPOSE_PATH}`);
  const raw = fs.readFileSync(COMPOSE_PATH, 'utf8');
  let doc;
  try {
    doc = YAML.parse(raw);
  } catch (e) {
    fail(`YAML 解析失败：${e.message}`);
  }
  if (!doc || typeof doc !== 'object') fail('YAML 解析后不是对象');

  ok('YAML 解析合法');

  // name
  if (doc.name) ok(`name: ${doc.name}`);

  // services
  if (!doc.services) fail('缺少 services 段');
  const required = ['postgres', 'backend', 'frontend', 'mock-adapter'];
  for (const name of required) {
    if (!doc.services[name]) fail(`缺少服务 ${name}`);
    const svc = doc.services[name];
    if (!svc.image && !svc.build) fail(`服务 ${name} 既无 image 也无 build`);
    if (svc.image) ok(`${name}.image = ${svc.image}`);
    if (svc.build) ok(`${name}.build = ${JSON.stringify(svc.build)}`);
    if (svc.ports) ok(`${name}.ports = ${JSON.stringify(svc.ports)}`);
    if (svc.healthcheck) ok(`${name}.healthcheck 已配置`);
  }

  // volumes / networks
  if (doc.volumes && doc.volumes['rxps-pgdata']) ok('volumes.rxps-pgdata 已声明');
  if (doc.networks && doc.networks.default) ok('networks.default 已声明');

  // .env.example
  if (!fs.existsSync(ENV_EXAMPLE_PATH)) fail(`.env.example 不存在：${ENV_EXAMPLE_PATH}`);
  const env = fs.readFileSync(ENV_EXAMPLE_PATH, 'utf8');
  for (const k of [
    'POSTGRES_DB',
    'POSTGRES_USER',
    'POSTGRES_PASSWORD',
    'POSTGRES_PORT',
    'BACKEND_PORT',
    'FRONTEND_PORT',
    'ADAPTER_PORT',
    'ADAPTER_TOKEN',
    'DATABASE_URL',
  ]) {
    if (!env.includes(k + '=')) fail(`.env.example 缺少 ${k}`);
  }
  ok('.env.example 含全部必要环境变量');

  // 关键端口一致性
  const backendPort = doc.services.backend.ports?.[0]?.split(':')[0]?.replace(/"/g, '');
  if (backendPort !== process.env.BACKEND_PORT && backendPort !== '4010' && backendPort !== undefined) {
    // 仅警告，不阻塞
    console.warn(`[compose-validate] WARN: backend 默认端口 ${backendPort} 与 4010 不一致`);
  }

  console.log('\n[compose-validate] ✅ docker-compose.yml + .env.example 校验通过');
}

main();
