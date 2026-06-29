/**
 * rx-policy-station · backend/modules/adapter · loader
 *
 * 插件加载器：把 plugins/ 下的所有 AdapterPlugin 注册到默认注册表。
 *
 * 当前内置插件（task 10/28）：
 *   - fhir                : FHIR R4 MedicationRequest 子集
 *   - proprietary-mock    : 厂商专有 JSON-over-HTTP mock（演示协议可替换性）
 *
 * 多协议并存保证：
 *   - AdapterPluginRegistry 用 protocol 作为 key；register() 检测重复 key
 *   - 每次 register 调用前显式 has() 守卫；任一协议加载失败不污染其它
 *   - defaultRegistry 是 module-level 单例，与 mock-adapter 端协议解耦
 *
 * 扩展新协议（开发指南见 README §10.7）：
 *   1. 在 plugins/<your-protocol>.ts 实现 AdapterPlugin
 *   2. 在本文件追加 import + register
 *   3. 在 mock-adapter 端新建路由（可独立进程）
 *   4. 在 db.adapter_protocol enum 同步新增（migration 001）
 */

import { defaultRegistry } from './plugins/base';
import { fhirPlugin } from './plugins/fhir';
import { proprietaryMockPlugin } from './plugins/proprietary-mock';

/** 加载所有内置插件到 defaultRegistry（幂等：重复调用 noop） */
export function loadBuiltinPlugins(): void {
  // FHIR：先于 proprietary 注册，与 SQL adapter_protocol enum 顺序对齐
  if (!defaultRegistry.has(fhirPlugin.protocol)) {
    defaultRegistry.register(fhirPlugin);
  }
  // proprietary mock
  if (!defaultRegistry.has(proprietaryMockPlugin.protocol)) {
    defaultRegistry.register(proprietaryMockPlugin);
  }
}

/** 返回默认注册表（懒加载：第一次调用时 loadBuiltinPlugins） */
export function getDefaultRegistry() {
  if (defaultRegistry.list().length === 0) {
    loadBuiltinPlugins();
  }
  return defaultRegistry;
}

/** 列出当前已注册协议（debug / 状态面板用） */
export function listRegisteredProtocols(): string[] {
  return getDefaultRegistry()
    .list()
    .map((p) => p.protocol);
}