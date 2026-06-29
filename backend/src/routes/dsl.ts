/**
 * rx-policy-station · /v1/dsl/*
 *
 * DSL REST 端点（任务 20）：
 *   POST /v1/dsl/nl-draft    自然语言草稿 → 结构化 DSL JSON
 *
 * 设计取舍：
 *   - 仅在 llm_provider=stub 时给出 dsl 字段；真实 LLM 不可用时降级
 *   - 错误统一走 NlDraftError，由 statusForNlError(code) 映射到 HTTP
 *   - 强类型校验（validateRule + typecheck）由 nl-draft.ts 内部完成
 */
import { FastifyInstance } from 'fastify';
import {
  nlDraftToDsl,
  NlDraftError,
  type NlDraftErrorCode,
  type LlmProviderName,
} from '../modules/preflight';

/** 错误码 → HTTP 状态码 */
function statusForNlError(code: NlDraftErrorCode): number {
  switch (code) {
    case 'NL_DRAFT_EMPTY':
    case 'NL_DRAFT_NO_KEYWORD':
    case 'NL_DRAFT_AMBIGUOUS':
      return 400;
    case 'NL_DRAFT_UNPARSEABLE':
      return 422;
    case 'NL_DRAFT_TYPE_FAILED':
    case 'NL_DRAFT_VALIDATION_FAILED':
      return 422;
    default:
      return 500;
  }
}

const VALID_LLM_PROVIDERS: LlmProviderName[] = ['stub', 'openai', 'claude'];

const nlDraftBodySchema = {
  type: 'object',
  required: ['text'],
  properties: {
    text: { type: 'string', minLength: 1, maxLength: 1024 },
    rule_id: { type: 'string', pattern: '^R[0-9]{3,8}$' },
    target_departments: {
      type: 'array',
      items: { type: 'string', pattern: '^[A-Z0-9_-]{2,32}$' },
      maxItems: 32,
    },
    knowledge_source: { type: 'string' },
    knowledge_version: { type: 'string' },
    requires_signoff: { type: 'boolean' },
    llm_provider: { type: 'string', enum: VALID_LLM_PROVIDERS },
  },
  additionalProperties: false,
} as const;

export async function registerDslRoutes(app: FastifyInstance): Promise<void> {
  // ============================================================
  // POST /v1/dsl/nl-draft
  // ============================================================
  app.post(
    '/v1/dsl/nl-draft',
    {
      schema: {
        tags: ['dsl'],
        summary: '自然语言草稿 → 结构化 DSL JSON（任务 20）',
        description:
          'MVP 用本地确定性模板 + 关键词提取实现，可拔插 LLM 走 stub 占位。' +
          '输出经 validateRule (JSON Schema) + typecheck (AST) 双重校验；' +
          '校验失败时回显 original_text + 错误码，便于前端提示用户改写。',
        body: nlDraftBodySchema,
      },
    },
    async (req, reply) => {
      const body = req.body as {
        text: string;
        rule_id?: string;
        target_departments?: string[];
        knowledge_source?: string;
        knowledge_version?: string;
        requires_signoff?: boolean;
        llm_provider?: LlmProviderName;
      };

      try {
        const out = nlDraftToDsl(body);
        return reply.send({
          ok: out.ok,
          dsl: out.dsl ?? null,
          hints: out.hints,
          errors: out.errors,
          llm_provider: out.llm_provider,
          llm_degraded: out.llm_degraded,
          template_used: out.template_used,
          original_text: out.original_text,
        });
      } catch (e) {
        if (e instanceof NlDraftError) {
          const status = statusForNlError(e.code);
          return reply.status(status).send({
            ok: false,
            errors: [{ code: e.code, path: '/', message: e.message, ...(e.errors.length > 0 ? { details: e.errors } : {}) }],
            original_text: body.text,
          });
        }
        return reply.status(500).send({
          ok: false,
          errors: [{ code: 'NL_DRAFT_INTERNAL', path: '/', message: (e as Error).message }],
        });
      }
    },
  );
}
