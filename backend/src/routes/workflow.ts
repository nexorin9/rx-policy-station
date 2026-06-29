/**
 * rx-policy-station · /v1/workflow/*
 *
 * 工作流 REST 端点（任务 9）：
 *   POST   /v1/workflow/submit         触发 version 状态机（draft→testing / testing→active / →retired / →draft）
 *   POST   /v1/workflow/signoff        签核工单动作（create / approve / reject / forceRetire）
 *   POST   /v1/workflow/retire         信息科强制下线（等价于 signoff forceRetire）
 *   GET    /v1/workflow/tickets        列出待签 / 全部工单（?state=pending&...）
 *   POST   /v1/workflow/preflight      单条规则预审（不走状态机，仅提示）
 *
 * 设计取舍：
 *   - 所有写操作走 tx()，保证「状态机 + 审计」原子
 *   - 错误统一走 WorkflowError 形态，由 workflowErrorStatus(code) 映射到 HTTP
 */
import { FastifyInstance } from 'fastify';
import { tx, withClient } from '../modules/storage/db';
import {
  transition,
  type RuleState,
  type ActorContext,
  type SignoffState,
  createTicket,
  approve,
  reject,
  forceRetire,
  listTicketsByState,
  listTicketsForVersion,
  getTicket,
  preflightHintsForRule,
  preflightForVersionHash,
  publishVersion,
  rollbackAndPublish,
  WorkflowError,
  workflowErrorStatus,
  type CandidateRuleSummary,
} from '../modules/workflow';

function err(reply: any, status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return reply.status(status).send({ error: { code, message, ...extra } });
}

/** WorkflowError → HTTP 状态码 */
function replyWithWorkflowError(reply: any, err: WorkflowError) {
  const status = workflowErrorStatus(err.code);
  return reply.status(status).send({
    error: {
      code: err.code,
      message: err.message,
      from_state: err.from_state,
      to_state: err.to_state,
      reason: err.reason,
      field_path: err.field_path,
      ...(err.details ?? {}),
    },
  });
}

function parseActor(body: any): ActorContext {
  return {
    actor: String(body.actor ?? 'unknown'),
    role: (body.role ?? 'author') as ActorContext['role'],
  };
}

export async function registerWorkflowRoutes(app: FastifyInstance): Promise<void> {
  // ============================================================
  // 1) /v1/workflow/submit：触发 version 状态机
  // ============================================================
  app.post(
    '/v1/workflow/submit',
    {
      schema: {
        tags: ['workflow'],
        summary: '触发规则版本状态机（draft→testing→active→retired / 任意→draft）',
        body: {
          type: 'object',
          required: ['version_id', 'to_state', 'actor'],
          properties: {
            version_id: { type: 'string' },
            to_state: { type: 'string', enum: ['draft', 'testing', 'active', 'retired'] },
            actor: { type: 'string' },
            role: { type: 'string', enum: ['clinician', 'signoff', 'info', 'audit', 'author'] },
            reason: { type: 'string' },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as {
        version_id: string;
        to_state: RuleState;
        actor: string;
        role?: ActorContext['role'];
        reason?: string;
      };
      try {
        const actor: ActorContext = { actor: body.actor, role: body.role ?? 'author' };
        const result = await tx((c) =>
          transition(c, {
            version_id: body.version_id,
            to_state: body.to_state,
            actor,
            reason: body.reason,
          }),
        );
        return reply.status(200).send({ transition: result });
      } catch (e: any) {
        if (e instanceof WorkflowError) return replyWithWorkflowError(reply, e);
        return err(reply, 500, 'INTERNAL', e?.message ?? String(e));
      }
    },
  );

  // ============================================================
  // 2) /v1/workflow/signoff：签核工单动作（按 action 切换）
  // ============================================================
  app.post(
    '/v1/workflow/signoff',
    {
      schema: {
        tags: ['workflow'],
        summary: '签核工单动作：create / approve / reject / forceRetire',
        body: {
          type: 'object',
          required: ['action'],
          properties: {
            action: { type: 'string', enum: ['create', 'approve', 'reject', 'forceRetire'] },
            // create 时必填
            version_id: { type: 'string' },
            requester: { type: 'string' },
            comment_create: { type: 'string' },
            // approve / reject / forceRetire 时必填
            ticket_id: { type: 'string' },
            reviewer: { type: 'string' },
            actor: { type: 'string' },
            role: { type: 'string', enum: ['signoff', 'info'] },
            comment: { type: 'string' },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as {
        action: 'create' | 'approve' | 'reject' | 'forceRetire';
        version_id?: string;
        requester?: string;
        comment_create?: string;
        ticket_id?: string;
        reviewer?: string;
        actor?: string;
        role?: 'signoff' | 'info';
        comment?: string;
      };

      try {
        // 1) create ticket
        if (body.action === 'create') {
          if (!body.version_id || !body.requester) {
            return err(reply, 400, 'INVALID_BODY', 'version_id and requester are required for create');
          }
          const ticket = await tx((c) =>
            createTicket(c, {
              version_id: body.version_id!,
              requester: body.requester!,
              comment: body.comment_create,
            }),
          );
          return reply.status(201).send({ ticket });
        }

        // 2) approve / reject / forceRetire
        if (!body.ticket_id) {
          return err(reply, 400, 'INVALID_BODY', `ticket_id is required for ${body.action}`);
        }
        if (body.action === 'approve') {
          if (!body.reviewer) return err(reply, 400, 'INVALID_BODY', 'reviewer required for approve');
          const r = await tx((c) =>
            approve(c, {
              ticket_id: body.ticket_id!,
              reviewer: body.reviewer!,
              actor_role: body.role,
            }),
          );
          return reply.status(200).send({ approved: r });
        }
        if (body.action === 'reject') {
          if (!body.reviewer) return err(reply, 400, 'INVALID_BODY', 'reviewer required for reject');
          const r = await tx((c) =>
            reject(c, {
              ticket_id: body.ticket_id!,
              reviewer: body.reviewer!,
              comment: body.comment ?? '',
            }),
          );
          return reply.status(200).send({ rejected: r });
        }
        if (body.action === 'forceRetire') {
          if (!body.actor) return err(reply, 400, 'INVALID_BODY', 'actor required for forceRetire');
          const r = await tx((c) =>
            forceRetire(c, {
              ticket_id: body.ticket_id!,
              actor: body.actor!,
              comment: body.comment,
            }),
          );
          return reply.status(200).send({ forced_retired: r });
        }

        return err(reply, 400, 'INVALID_BODY', `unsupported action: ${body.action}`);
      } catch (e: any) {
        if (e instanceof WorkflowError) return replyWithWorkflowError(reply, e);
        return err(reply, 500, 'INTERNAL', e?.message ?? String(e));
      }
    },
  );

  // ============================================================
  // 3) /v1/workflow/retire：信息科强制下线（简化端点，等价于 signoff forceRetire）
  // ============================================================
  app.post(
    '/v1/workflow/retire',
    {
      schema: {
        tags: ['workflow'],
        summary: '信息科强制下线：version → retired（不走工单）',
        body: {
          type: 'object',
          required: ['version_id', 'actor'],
          properties: {
            version_id: { type: 'string' },
            actor: { type: 'string' },
            reason: { type: 'string' },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as { version_id: string; actor: string; reason?: string };
      try {
        const result = await tx((c) =>
          transition(c, {
            version_id: body.version_id,
            to_state: 'retired',
            actor: { actor: body.actor, role: 'info' },
            reason: body.reason ?? 'forced retire by info (direct)',
          }),
        );
        return reply.status(200).send({ retired: result });
      } catch (e: any) {
        if (e instanceof WorkflowError) return replyWithWorkflowError(reply, e);
        return err(reply, 500, 'INTERNAL', e?.message ?? String(e));
      }
    },
  );

  // ============================================================
  // 4) /v1/workflow/tickets：列表 + 查询
  // ============================================================
  app.get(
    '/v1/workflow/tickets',
    {
      schema: {
        tags: ['workflow'],
        summary: '列出某 state 的工单（或按 version_id 查该 version 历史）',
        querystring: {
          type: 'object',
          properties: {
            state: { type: 'string', enum: ['pending', 'approved', 'rejected', 'forced_retired'] },
            version_id: { type: 'string' },
            ticket_id: { type: 'string' },
          },
        },
      },
    },
    async (req, reply) => {
      const q = req.query as { state?: SignoffState; version_id?: string; ticket_id?: string };
      try {
        if (q.ticket_id) {
          const t = await withClient((c) => getTicket(c, q.ticket_id!));
          if (!t) return err(reply, 404, 'TICKET_NOT_FOUND', `ticket not found: ${q.ticket_id}`);
          return { ticket: t };
        }
        if (q.version_id) {
          const rows = await withClient((c) => listTicketsForVersion(c, q.version_id!));
          return { tickets: rows };
        }
        if (q.state) {
          const rows = await withClient((c) => listTicketsByState(c, q.state!));
          return { tickets: rows };
        }
        return err(reply, 400, 'INVALID_BODY', 'one of state / version_id / ticket_id is required');
      } catch (e: any) {
        return err(reply, 500, 'INTERNAL', e?.message ?? String(e));
      }
    },
  );

  // ============================================================
  // 5) /v1/workflow/preflight：单条规则预审
  // ============================================================
  app.post(
    '/v1/workflow/preflight',
    {
      schema: {
        tags: ['workflow'],
        summary: '对候选规则跑预审（冲突 / 覆盖率 / LLM 提示）',
        body: {
          type: 'object',
          properties: {
            version_hash: { type: 'string', description: '已存在 version 的 content_address 形式 hash' },
            candidate: {
              type: 'object',
              description: '手动传入候选规则（不依赖 version_hash 时用）',
              properties: {
                version_hash: { type: 'string' },
                category: { type: 'string' },
                severity: { type: 'string', enum: ['pass', 'info', 'warn', 'block'] },
                target_codes: { type: 'array', items: { type: 'string' } },
                target_departments: { type: 'array', items: { type: 'string' } },
                knowledge_source: { type: 'string' },
                knowledge_version: { type: 'string' },
              },
            },
            existing: {
              type: 'array',
              description: '同 category 现有 active 规则（可选；version_hash 模式自动加载）',
              items: {
                type: 'object',
                properties: {
                  version_hash: { type: 'string' },
                  category: { type: 'string' },
                  severity: { type: 'string' },
                  target_codes: { type: 'array', items: { type: 'string' } },
                },
              },
            },
            llm_provider: { type: 'string' },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as {
        version_hash?: string;
        candidate?: CandidateRuleSummary;
        existing?: CandidateRuleSummary[];
        llm_provider?: string;
      };
      try {
        // 路径 A：根据 version_hash 加载 candidate + 同 category active
        if (body.version_hash) {
          const hints = await withClient((c) =>
            preflightForVersionHash(c, body.version_hash!, { llm_provider: body.llm_provider }),
          );
          return { hints };
        }
        // 路径 B：手动提供 candidate + existing
        if (!body.candidate) {
          return err(reply, 400, 'INVALID_BODY', 'either version_hash or candidate is required');
        }
        const cand: CandidateRuleSummary = {
          version_hash: body.candidate.version_hash ?? 'unknown',
          category: body.candidate.category,
          severity: body.candidate.severity,
          target_codes: body.candidate.target_codes ?? [],
          target_departments: body.candidate.target_departments ?? [],
          knowledge_source: body.candidate.knowledge_source ?? null,
          knowledge_version: body.candidate.knowledge_version ?? null,
        };
        const hints = await preflightHintsForRule({
          candidate: cand,
          existing: body.existing ?? [],
          llm_provider: body.llm_provider,
        });
        return { hints };
      } catch (e: any) {
        if (e instanceof WorkflowError) return replyWithWorkflowError(reply, e);
        return err(reply, 500, 'INTERNAL', e?.message ?? String(e));
      }
    },
  );

  // ============================================================
  // 6) /v1/workflow/publish：版本发布通道（推送至所有 enabled adapter）
  // ============================================================
  app.post(
    '/v1/workflow/publish',
    {
      schema: {
        tags: ['workflow'],
        summary: '发布规则版本到所有 enabled 适配器（push 模式）；失败回滚 state 至 testing',
        body: {
          type: 'object',
          required: ['version_id', 'actor'],
          properties: {
            version_id: { type: 'string' },
            actor: { type: 'string' },
            role: { type: 'string', enum: ['clinician', 'signoff', 'info', 'audit', 'author'] },
            allow_state_transition: { type: 'boolean', default: false },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as {
        version_id: string;
        actor: string;
        role?: ActorContext['role'];
        allow_state_transition?: boolean;
      };
      try {
        const result = await tx((c) =>
          publishVersion(c, {
            version_id: body.version_id,
            actor: { actor: body.actor, role: body.role ?? 'author' },
            allow_state_transition: body.allow_state_transition ?? false,
          }),
        );
        return reply.status(200).send({ publish: result });
      } catch (e: any) {
        if (e instanceof WorkflowError) return replyWithWorkflowError(reply, e);
        return err(reply, 500, 'INTERNAL', e?.message ?? String(e));
      }
    },
  );

  // ============================================================
  // 7) /v1/workflow/rollback-activate：一键回滚 + 联动发布
  // ============================================================
  app.post(
    '/v1/workflow/rollback-activate',
    {
      schema: {
        tags: ['workflow'],
        summary: '回滚到历史 version_hash（创建新 active）+ 推送到所有 enabled adapter',
        body: {
          type: 'object',
          required: ['rule_id', 'target_hash', 'actor'],
          properties: {
            rule_id: { type: 'string' },
            target_hash: { type: 'string' },
            actor: { type: 'string' },
            role: { type: 'string', enum: ['clinician', 'signoff', 'info', 'audit', 'author'] },
            message: { type: 'string' },
          },
        },
      },
    },
    async (req, reply) => {
      const body = req.body as {
        rule_id: string;
        target_hash: string;
        actor: string;
        role?: ActorContext['role'];
        message?: string;
      };
      try {
        const result = await tx((c) =>
          rollbackAndPublish(c, {
            rule_id: body.rule_id,
            target_hash: body.target_hash,
            actor: { actor: body.actor, role: body.role ?? 'author' },
          }),
        );
        return reply.status(200).send(result);
      } catch (e: any) {
        if (e instanceof WorkflowError) return replyWithWorkflowError(reply, e);
        return err(reply, 500, 'INTERNAL', e?.message ?? String(e));
      }
    },
  );
}
