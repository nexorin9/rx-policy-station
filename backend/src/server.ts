/**
 * rx-policy-station · backend entry (Fastify)
 * Phase 4 · Task 2 占位：
 *  - /health → {status:'ok',ts}
 *  - /docs → Swagger UI (OpenAPI 3.0 自动从路由 schema 生成)
 *  - 后续任务追加 DSL / versioning / workflow / adapter / audit 路由
 */
import 'dotenv/config';
import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { registerHealthRoutes } from './routes/health';
import { registerVersioningRoutes } from './routes/versioning';
import { registerWorkflowRoutes } from './routes/workflow';
import { registerAdapterRoutes } from './routes/adapter';
import { registerAuditRoutes } from './routes/audit';
import { registerKnowledgeRoutes } from './routes/knowledge';
import { registerDslRoutes } from './routes/dsl';
import { loadBuiltinPlugins } from './modules/adapter/loader';

const PORT = Number(process.env.BACKEND_PORT ?? 4010);
const HOST = process.env.BACKEND_HOST ?? '0.0.0.0';

export async function buildServer(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? 'info',
    },
  });

  // 安全 & 跨域
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, { origin: true, credentials: true });

  // OpenAPI 3.0 + Swagger UI（所有后续路由的 schema 自动汇入文档）
  await app.register(swagger, {
    openapi: {
      openapi: '3.0.3',
      info: {
        title: 'rx-policy-station API',
        description:
          '临床药师规则自配置中间件：DSL 强类型 / 内容寻址 / Git-like 版本化 / 工作流状态机 / 审计 append-only + JSON-LD 自检包。',
        version: '0.1.0',
        contact: { name: 'rx-policy-station maintainers' },
        license: { name: 'MIT' },
      },
      servers: [{ url: `http://localhost:${PORT}`, description: 'local' }],
      tags: [
        { name: 'health', description: 'health probes' },
        { name: 'dsl', description: 'DSL 校验 / 求值 / NL 草稿' },
        { name: 'versioning', description: 'Git-like 版本化 API' },
        { name: 'workflow', description: '工作流状态机 / 签核 / 发布' },
        { name: 'adapters', description: '适配器注册 / 心跳 / 状态' },
        { name: 'audit', description: '审计链验证 / JSON-LD 导出 / PDF' },
      ],
      components: {
        securitySchemes: {
          AdapterToken: { type: 'apiKey', in: 'header', name: 'X-Adapter-Token' },
        },
      },
    },
  });
  await app.register(swaggerUi, {
    routePrefix: '/docs',
    uiConfig: { docExpansion: 'list', deepLinking: true },
  });

  // 健康检查
  await registerHealthRoutes(app);

  // Git-like 版本化 API（任务 5：branch / tag / diff / merge / rollback）
  await registerVersioningRoutes(app);

  // 工作流状态机 + 签核 + 预审（任务 9：/v1/workflow/*）
  await registerWorkflowRoutes(app);

  // 适配器注册中心 + 心跳 + 状态聚合 + mock-adapter 拉取端点（任务 10：/v1/adapters/* + /v1/rules/active）
  // 注册内置插件（FHIR + proprietary mock），供下游 mock-adapter 与端到端联调
  loadBuiltinPlugins();
  await registerAdapterRoutes(app);

  // 审计链验证 / JSON-LD 自检包导出 / PDF 报告（任务 13：/v1/audit/*）
  await registerAuditRoutes(app);

  // 外部知识库对接 stub（任务 16：/v1/knowledge/*）
  // 美康 / 大通 / 卫宁 / 国家版 4 家外部数据源占位
  await registerKnowledgeRoutes(app);

  // DSL 强类型校验 / NL 草稿翻译（任务 20：/v1/dsl/*）
  // 自然语言草稿 → 结构化 DSL JSON，stub LLM 占位
  await registerDslRoutes(app);

  return app;
}

async function main() {
  const app = await buildServer();
  try {
    await app.listen({ port: PORT, host: HOST });
    app.log.info(`rx-policy-station backend listening on http://${HOST}:${PORT}`);
    app.log.info(`OpenAPI UI: http://${HOST}:${PORT}/docs`);
    app.log.info(`OpenAPI JSON: http://${HOST}:${PORT}/docs/json`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

// 仅在直接执行（非 import 测试）时启动
if (require.main === module) {
  void main();
}
