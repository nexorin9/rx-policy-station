/**
 * rx-policy-station · /v1/adapters/*
 *
 * 适配器 REST 端点（任务 10）：
 *   POST   /v1/adapters                    注册适配器（vendor + protocol + endpoint + credentials_ref）
 *   GET    /v1/adapters                    列出适配器（可按 protocol / enabled 过滤）
 *   GET    /v1/adapters/:id                读取单个适配器
 *   DELETE /v1/adapters/:id                注销适配器
 *   POST   /v1/adapters/:id/heartbeat      心跳（mock-adapter 主动调用）
 *   POST   /v1/adapters/:id/enable         启用 / 禁用
 *   GET    /v1/adapters/status             状态面板聚合（online/degraded/offline/disabled + 未下发规则数）
 *
 * mock-adapter 拉取规则集（任务 10/24）：
 *   GET    /v1/rules/active                当前 active 规则集快照（含 ruleset_version 指纹）
 *
 * 设计要点：
 *   - 所有写操作走 tx()，保证「注册 + 审计」原子
 *   - GET /v1/adapters 返回的行包含运行态 status（由 status.ts 派生）
 *   - /v1/rules/active 是 mock-adapter hot-reload 的关键端点
 */

import { FastifyInstance } from 'fastify';
import { tx, withClient } from '../modules/storage/db';
import {
  registerAdapter,
  getAdapter,
  listAdapters,
  deleteAdapter,
  heartbeat,
  setEnabled,
  deriveStatus,
  summarizeStatus,
  loadActiveRuleset,
} from '../modules/adapter';
import type {
  AdapterProtocol,
  AdapterStatus,
  RegisterAdapterInput,
  HeartbeatInput,
} from '../modules/adapter/types';

function err(reply: any, status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return reply.status(status).send({ error: { code, message, ...extra } });
}

function parseActor(body: any): string {
  return String(body.actor ?? body.registered_by ?? body.adapter_id ?? 'unknown');
}

export async function registerAdapterRoutes(app: FastifyInstance): Promise<void> {
  // ============================================================
  // POST /v1/adapters
  // ============================================================
  app.post(
    '/v1/adapters',
    {
      schema: {
        tags: ['adapters'],
        summary: '注册适配器（HIS / EMR / 医保前置审核等下游）',
        body: {
          type: 'object',
          required: ['vendor', 'protocol', 'endpoint'],
          properties: {
            vendor: { type: 'string', minLength: 1 },
            protocol: { type: 'string', enum: ['fhir', 'proprietary', 'hl7v2', 'webhook'] },
            endpoint: { type: 'string', minLength: 1 },
            credentials_ref: { type: 'string' },
            enabled: { type: 'boolean', default: true },
            actor: { type: 'string' },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as RegisterAdapterInput & { actor?: string };
      const actor = parseActor(body);
      try {
        const row = await tx((c) => registerAdapter(c, body, { actor }));
        return reply.status(201).send({ adapter: { ...row, derived_status: deriveStatus(row) } });
      } catch (e: any) {
        const msg = e?.message ?? String(e);
        if (msg.includes('duplicate key') || msg.includes('uq_adapter_vendor_protocol')) {
          return err(reply, 409, 'ADAPTER_EXISTS', 'adapter with same (vendor, protocol, endpoint) already exists', {
            vendor: body.vendor,
            protocol: body.protocol,
            endpoint: body.endpoint,
          });
        }
        if (msg.includes('invalid adapter registration')) {
          return err(reply, 400, 'INVALID_ADAPTER', msg);
        }
        return err(reply, 500, 'INTERNAL', msg);
      }
    },
  );

  // ============================================================
  // GET /v1/adapters
  // ============================================================
  app.get(
    '/v1/adapters',
    {
      schema: {
        tags: ['adapters'],
        summary: '列出适配器（可按 protocol / enabled 过滤）',
        querystring: {
          type: 'object',
          properties: {
            protocol: { type: 'string', enum: ['fhir', 'proprietary', 'hl7v2', 'webhook'] },
            enabled: { type: 'boolean' },
          },
        },
      },
    },
    async (req) => {
      const q = req.query as { protocol?: AdapterProtocol; enabled?: boolean };
      const rows = await withClient((c) => listAdapters(c, { protocol: q.protocol, enabled: q.enabled }));
      return {
        adapters: rows.map((r) => ({ ...r, derived_status: deriveStatus(r) })),
      };
    },
  );

  // ============================================================
  // GET /v1/adapters/:id
  // ============================================================
  app.get(
    '/v1/adapters/:id',
    {
      schema: {
        tags: ['adapters'],
        summary: '读取单个适配器',
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string' } },
        },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const row = await withClient((c) => getAdapter(c, id));
      if (!row) return err(reply, 404, 'ADAPTER_NOT_FOUND', `adapter not found: ${id}`);
      return { adapter: { ...row, derived_status: deriveStatus(row) } };
    },
  );

  // ============================================================
  // DELETE /v1/adapters/:id
  // ============================================================
  app.delete(
    '/v1/adapters/:id',
    {
      schema: {
        tags: ['adapters'],
        summary: '注销适配器（删除注册记录 + 审计）',
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string' } },
        },
        body: {
          type: 'object',
          properties: { actor: { type: 'string' } },
        },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = (req.body ?? {}) as { actor?: string };
      const actor = parseActor({ actor: body.actor, adapter_id: id });
      const ok = await tx((c) => deleteAdapter(c, id, { actor }));
      if (!ok) return err(reply, 404, 'ADAPTER_NOT_FOUND', `adapter not found: ${id}`);
      return { deleted: true, adapter_id: id };
    },
  );

  // ============================================================
  // POST /v1/adapters/:id/heartbeat
  // ============================================================
  app.post(
    '/v1/adapters/:id/heartbeat',
    {
      schema: {
        tags: ['adapters'],
        summary: '心跳：刷新 last_heartbeat + last_pulled_version',
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string' } },
        },
        body: {
          type: 'object',
          properties: {
            last_pulled_version: { type: 'string' },
            meta: { type: 'object' },
            actor: { type: 'string' },
          },
        },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = (req.body ?? {}) as HeartbeatInput & { actor?: string };
      const actor = parseActor({ actor: body.actor, adapter_id: id });
      try {
        const row = await tx((c) => heartbeat(c, id, body, { actor }));
        if (!row) return err(reply, 404, 'ADAPTER_NOT_FOUND', `adapter not found: ${id}`);
        return { adapter: { ...row, derived_status: deriveStatus(row) } };
      } catch (e: any) {
        const msg = e?.message ?? String(e);
        if (msg.includes('disabled')) {
          return err(reply, 409, 'ADAPTER_DISABLED', msg, { adapter_id: id });
        }
        return err(reply, 500, 'INTERNAL', msg);
      }
    },
  );

  // ============================================================
  // POST /v1/adapters/:id/enable
  // ============================================================
  app.post(
    '/v1/adapters/:id/enable',
    {
      schema: {
        tags: ['adapters'],
        summary: '启用 / 禁用适配器',
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string' } },
        },
        body: {
          type: 'object',
          required: ['enabled'],
          properties: {
            enabled: { type: 'boolean' },
            actor: { type: 'string' },
          },
        },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = req.body as { enabled: boolean; actor?: string };
      const actor = parseActor({ actor: body.actor, adapter_id: id });
      const row = await tx((c) => setEnabled(c, id, body.enabled, { actor }));
      if (!row) return err(reply, 404, 'ADAPTER_NOT_FOUND', `adapter not found: ${id}`);
      return { adapter: { ...row, derived_status: deriveStatus(row) } };
    },
  );

  // ============================================================
  // GET /v1/adapters/status
  // ============================================================
  app.get(
    '/v1/adapters/status',
    {
      schema: {
        tags: ['adapters'],
        summary: '状态面板聚合（online/degraded/offline/disabled + 未下发规则数）',
      },
    },
    async () => {
      return await withClient(async (c) => {
        const rows = await listAdapters(c, {});
        const summary = await summarizeStatus(c, rows);
        return { status: summary };
      });
    },
  );

  // ============================================================
  // GET /v1/rules/active（mock-adapter 拉取端点）
  // ============================================================
  app.get(
    '/v1/rules/active',
    {
      schema: {
        tags: ['adapters'],
        summary: '拉取当前运行态 active 规则集（mock-adapter hot-reload 端点）',
        querystring: {
          type: 'object',
          properties: { limit: { type: 'integer', minimum: 1, maximum: 5000, default: 1000 } },
        },
      },
    },
    async (req) => {
      const q = req.query as { limit?: number };
      return await withClient(async (c) => {
        const snapshot = await loadActiveRuleset(c, q.limit ?? 1000);
        return snapshot;
      });
    },
  );
}