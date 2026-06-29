/**
 * rx-policy-station · backend/modules/knowledge · barrel
 *
 * 外部知识库适配器（任务 16）：
 *  - 美康 / 大通 / 卫宁 / 国家版 4 家外部数据源占位
 *  - 数据契约：DrugMeta / CompatEntry（统一内部契约）
 *  - 接口：fetchDrugMeta / fetchCompat / listAllDrugs
 *  - 错误码：KNOWN_SOURCE_NOT_REGISTERED / NOT_FOUND / PAYLOAD_INVALID / INTERNAL
 *  - 缓存：24h TTL 内存缓存（生产可换 Redis）
 */
export * from './types';
export * from './sources';
export * from './adapter';
