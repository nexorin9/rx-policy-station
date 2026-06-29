/**
 * /health · liveness + readiness 占位
 * 后续任务会加入 DB ping / adapter 状态聚合 / 未下发规则数
 */
import { FastifyInstance } from 'fastify';

export async function registerHealthRoutes(app: FastifyInstance) {
  app.get(
    '/health',
    {
      schema: {
        tags: ['health'],
        summary: '健康检查',
        response: {
          200: {
            type: 'object',
            properties: {
              status: { type: 'string', example: 'ok' },
              ts: { type: 'string', format: 'date-time' },
              service: { type: 'string', example: 'rxps-backend' },
              version: { type: 'string', example: '0.1.0' },
            },
            required: ['status', 'ts', 'service', 'version'],
          },
        },
      },
    },
    async () => ({
      status: 'ok' as const,
      ts: new Date().toISOString(),
      service: 'rxps-backend',
      version: '0.1.0',
    }),
  );
}
