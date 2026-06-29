#!/usr/bin/env node
/**
 * rx-policy-station · 离线 DSL 校验 / 求值 CLI（task 8）
 *
 * 暴露：
 *   rxpc validate <rule.json> [options]
 *
 * 工作流：
 *   1. 读取 rule.json（顶层 rule_definition 形态）
 *   2. 调 shared/src/dsl/validator 做 JSON Schema 校验
 *   3. 调 parser.parseExpr 解析 rule.when
 *   4. 调 typecheck 做静态类型检查
 *   5. 调 evaluate 在 ctx 上求值
 *   6. 输出 JSON {ok, errors[], result:{verdict, reason, elapsed_ms}}
 *
 * 输入文件：
 *   rule.json 必填；可为顶层 rule object 或 {rule, ctx} 包裹形态
 *   --ctx <file>  可选；显式提供 eval ctx（drug/dose/department/patient/order）
 *
 * 退出码：
 *   0 校验通过 + evaluate 成功
 *   1 校验失败 / typecheck 错误 / evaluate 错误
 *   2 文件 I/O 错误
 *
 * 运行：
 *   npx tsx bin/rxpc.ts validate test/fixtures/dsl/valid-rule.json
 *   npx tsx bin/rxpc.ts validate test/fixtures/dsl/valid-rule.json --ctx test/fixtures/dsl/sample-ctx.json
 *   npx tsx bin/rxpc.ts validate test/fixtures/dsl/invalid-rule.json
 */

import { readFileSync, existsSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { Command } from 'commander';

import {
  RXPS_VERSION,
  validateRule,
  parseExpr,
  parseExprSafe,
  typecheck,
  typecheckBaseOnly,
  typecheckDeep,
  evaluate,
  evaluateRuleCondition,
  EvalError,
  createBuiltinRegistry,
  type EvalContext,
} from '@rxps/shared';

interface CliOutput {
  ok: boolean;
  errors: Array<{
    stage: 'load' | 'schema' | 'parse' | 'typecheck' | 'evaluate';
    code: string;
    path?: string;
    message: string;
  }>;
  result: {
    verdict: 'pass' | 'warn' | 'block' | 'info' | null;
    reason: string | null;
    ast_shape?: string;
    elapsed_ms: number;
  } | null;
  meta: {
    version: string;
    service: string;
    input: string;
    ctx_file: string | null;
    strict: boolean;
    ts: string;
  };
}

const program = new Command();

program
  .name('rxpc')
  .description('rx-policy-station · 离线 DSL 校验 / 求值 CLI')
  .version(RXPS_VERSION);

program
  .command('validate')
  .description('校验 rule.json 的 DSL 语法 + 类型 + 在样例 ctx 上求值')
  .argument('<file>', 'rule.json 路径（顶层 rule 或 {rule, ctx} 包裹）')
  .option('--ctx <file>', '可选：独立 ctx JSON 文件路径（drug/dose/department/patient/order）')
  .option('--strict', 'typecheck / 任何错误均视为校验失败（默认已为失败）', false)
  .option('--verbose', '打印 AST 形状 + 各阶段耗时', false)
  .option('--quiet', '仅打印最终 ok 行', false)
  .action((fileArg: string, opts: { ctx?: string; strict?: boolean; verbose?: boolean; quiet?: boolean }) => {
    const startedAt = Date.now();
    const meta: CliOutput['meta'] = {
      version: RXPS_VERSION,
      service: 'rxpc',
      input: fileArg,
      ctx_file: opts.ctx ?? null,
      strict: Boolean(opts.strict),
      ts: new Date(startedAt).toISOString(),
    };

    const out: CliOutput = {
      ok: false,
      errors: [],
      result: null,
      meta,
    };

    // -------- 1. 读取 rule 文件 --------
    const rulePath = resolvePath(process.cwd(), fileArg);
    if (!existsSync(rulePath)) {
      out.errors.push({
        stage: 'load',
        code: 'RXPC_FILE_NOT_FOUND',
        message: `rule file not found: ${rulePath}`,
      });
      finish(out, 2, opts);
      return;
    }
    let parsed: unknown;
    try {
      const text = readFileSync(rulePath, 'utf8');
      parsed = JSON.parse(text);
    } catch (e) {
      out.errors.push({
        stage: 'load',
        code: 'RXPC_FILE_INVALID_JSON',
        message: `failed to read/parse JSON: ${(e as Error).message}`,
      });
      finish(out, 2, opts);
      return;
    }

    // 兼容 {rule, ctx} 包裹 vs 顶层 rule 两种形态
    let ruleJson: unknown;
    let embeddedCtx: unknown;
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      'rule' in (parsed as Record<string, unknown>) &&
      Object.keys(parsed as Record<string, unknown>).length <= 2
    ) {
      ruleJson = (parsed as { rule: unknown }).rule;
      embeddedCtx = (parsed as { ctx?: unknown }).ctx;
    } else {
      ruleJson = parsed;
    }

    // 顶层 __ctx__ 字段仅供 rxpc 取走做求值，不属于 rule schema —— 校验前剔除
    if (
      ruleJson !== null &&
      typeof ruleJson === 'object' &&
      !Array.isArray(ruleJson) &&
      '__ctx__' in (ruleJson as Record<string, unknown>)
    ) {
      const copy = { ...(ruleJson as Record<string, unknown>) };
      embeddedCtx = (copy as Record<string, unknown>).__ctx__;
      delete (copy as Record<string, unknown>).__ctx__;
      ruleJson = copy;
    }

    // -------- 2. JSON Schema 校验 --------
    const schemaRes = validateRule(ruleJson);
    if (!schemaRes.ok) {
      for (const e of schemaRes.errors) {
        out.errors.push({
          stage: 'schema',
          code: e.code,
          path: e.path,
          message: e.message,
        });
      }
      finish(out, 1, opts);
      return;
    }
    const rule = schemaRes.data as { when?: unknown; then?: { verdict?: string; message_template?: string } };

    // -------- 3. 解析 DSL when 表达式 --------
    const parseStageStart = Date.now();
    const safe = parseExprSafe(rule.when);
    if (!safe.ok) {
      for (const e of safe.errors) {
        out.errors.push({
          stage: 'parse',
          code: e.code,
          path: e.path,
          message: e.message,
        });
      }
      finish(out, 1, opts);
      return;
    }
    const ast = safe.value;
    const parseElapsed = Date.now() - parseStageStart;

    // -------- 4. 类型检查（基础 + 深度 unify，task 17） --------
    const tcStageStart = Date.now();
    // 基础 typecheck：task 7 既有检查（变量 / 函数签名 / 操作符类型）
    const baseErrors = typecheckBaseOnly(ast);
    // 深度 unify：task 17 新增（unification / 剂量单位 / 循环引用 / 编码缺失 / 空规则体）
    // 仅在基础 typecheck 通过时运行（避免重复报错）
    const deepErrors = baseErrors.length === 0 ? typecheckDeep(ast) : [];
    const tcErrors = [...baseErrors, ...deepErrors];
    const tcElapsed = Date.now() - tcStageStart;
    for (const e of baseErrors) {
      out.errors.push({
        stage: 'typecheck-base',
        code: e.code,
        path: e.path,
        message: e.message,
      });
    }
    for (const e of deepErrors) {
      out.errors.push({
        stage: 'typecheck-deep',
        code: e.code,
        path: e.path,
        message: e.message,
      });
    }
    if (tcErrors.length > 0) {
      // typecheck 任一阶段（base / deep）失败都视作整体失败 → exit 1
      // --strict 模式下还会把基础 typecheck 阶段每个错误都打印到 stderr（默认已打印）
      if (opts.strict) {
        process.stderr.write(
          `[rxpc] --strict: typecheck failed (${tcErrors.length} errors; base=${baseErrors.length} deep=${deepErrors.length})\n`,
        );
      }
      finish(out, 1, opts);
      return;
    }

    // -------- 5. 求值 --------
    const evalStageStart = Date.now();
    const ctx = resolveCtx(opts.ctx, embeddedCtx);
    const reg = createBuiltinRegistry();
    let conditionResult: boolean;
    try {
      conditionResult = evaluateRuleCondition(ast, ctx, reg);
    } catch (e) {
      const err = e as EvalError;
      out.errors.push({
        stage: 'evaluate',
        code: err.code ?? 'RXPC_EVAL_UNKNOWN',
        path: err.path,
        message: err.message ?? String(e),
      });
      finish(out, 1, opts);
      return;
    }
    const evalElapsed = Date.now() - evalStageStart;
    const elapsed = Date.now() - startedAt;

    // 推断 verdict：rule.then.verdict 是规则声明的最终输出，condition 是触发器
    const declaredVerdict = (rule.then?.verdict ?? null) as
      | 'pass' | 'info' | 'warn' | 'block' | null;
    const verdict: 'pass' | 'info' | 'warn' | 'block' = conditionResult
      ? (declaredVerdict ?? 'pass')
      : 'pass';
    const reason = conditionResult
      ? (rule.then?.message_template ?? 'rule condition matched; no message template provided')
      : 'rule condition not matched (no verdict applied)';

    out.ok = true;
    out.result = {
      verdict,
      reason,
      ...(opts.verbose ? { ast_shape: describeAst(ast) } : {}),
      elapsed_ms: Number(elapsed.toFixed(3)),
    };
    if (opts.verbose) {
      // 静默地把分阶段耗时打到 stderr（不污染 stdout JSON）
      process.stderr.write(
        `[rxpc] stages: parse=${parseElapsed}ms typecheck=${tcElapsed}ms evaluate=${evalElapsed}ms total=${elapsed}ms\n`,
      );
    }
    finish(out, 0, opts);
  });

// ============================================================
// rxpc eval <rule.json> <order.json>  —— task 18
//
// 单条规则 × 单条医嘱 evaluate，返回 {verdict, reason, hits[], elapsed_ms}。
// 与 validate 不同：eval 不跑 schema/typecheck（order 不属于 rule schema），
// 仅在 rule.json 体内解析 when 表达式，在 order.json 上 evaluate。
// 适用：mock-adapter 实时拦截 demo / perf 工具调用。
//
// 输入：
//   rule.json  顶层 rule 对象（含 when + then.verdict + then.message_template + target_codes + target_departments）
//   order.json 顶层 order 对象（含 drug_code / dose / department_code / patient / ...）
//
// 输出（stdout JSON）：
//   {
//     ok: boolean,
//     verdict: 'pass' | 'info' | 'warn' | 'block' | null,
//     reason: string | null,
//     hits: Array<{ rule_id, severity, message_template, target_codes }>,
//     elapsed_ms: number,
//     meta: { rule, order, ts, ... }
//   }
//
// 退出码：
//   0  evaluate 成功（rule.when condition true 或 false 都算成功）
//   1  parse / evaluate 错误
//   2  文件 I/O 错误
// ============================================================
program
  .command('eval')
  .description('在一条医嘱上 evaluate 单条规则的 when 表达式')
  .argument('<rule.json>', 'rule.json 路径（顶层 rule 对象）')
  .argument('<order.json>', 'order.json 路径（顶层 order 对象）')
  .option('--budget-ms <n>', 'per-rule evaluate 硬性时间预算（ms）；默认 50', '50')
  .option('--verbose', '打印分阶段耗时', false)
  .action((ruleFile: string, orderFile: string, opts: { budgetMs?: string; verbose?: boolean }) => {
    const startedAt = Date.now();
    const budgetMs = Number(opts.budgetMs ?? '50');

    const out = {
      ok: false as boolean,
      verdict: null as 'pass' | 'info' | 'warn' | 'block' | null,
      reason: null as string | null,
      hits: [] as Array<{ rule_id: string; severity: string; message_template: string | null; target_codes: readonly string[] }>,
      elapsed_ms: 0,
      meta: {
        rule: ruleFile,
        order: orderFile,
        budget_ms: budgetMs,
        ts: new Date(startedAt).toISOString(),
      },
      errors: [] as Array<{ stage: string; code: string; message: string }>,
    };

    // 1. 读 rule.json
    const rulePath = resolvePath(process.cwd(), ruleFile);
    if (!existsSync(rulePath)) {
      out.errors.push({ stage: 'load', code: 'RXPC_FILE_NOT_FOUND', message: `rule file not found: ${rulePath}` });
      finish(out as unknown as CliOutput, 2, { quiet: false });
      return;
    }
    let ruleJson: unknown;
    try {
      ruleJson = JSON.parse(readFileSync(rulePath, 'utf8'));
    } catch (e) {
      out.errors.push({ stage: 'load', code: 'RXPC_FILE_INVALID_JSON', message: (e as Error).message });
      finish(out as unknown as CliOutput, 2, { quiet: false });
      return;
    }

    // 2. 读 order.json
    const orderPath = resolvePath(process.cwd(), orderFile);
    if (!existsSync(orderPath)) {
      out.errors.push({ stage: 'load', code: 'RXPC_FILE_NOT_FOUND', message: `order file not found: ${orderPath}` });
      finish(out as unknown as CliOutput, 2, { quiet: false });
      return;
    }
    let orderJson: unknown;
    try {
      orderJson = JSON.parse(readFileSync(orderPath, 'utf8'));
    } catch (e) {
      out.errors.push({ stage: 'load', code: 'RXPC_FILE_INVALID_JSON', message: (e as Error).message });
      finish(out as unknown as CliOutput, 2, { quiet: false });
      return;
    }

    const rule = ruleJson as {
      id?: string;
      when?: unknown;
      then?: { verdict?: 'pass' | 'info' | 'warn' | 'block'; message_template?: string };
      severity?: 'pass' | 'info' | 'warn' | 'block';
      target_codes?: readonly string[];
      target_departments?: readonly string[];
    };
    const order = orderJson as {
      drug_code?: string;
      dose?: number | { value: number; unit: string; per?: string };
      unit?: string;
      department_code?: string;
      age?: number;
      weight?: number;
      serum_creatinine?: number;
      renal_function?: string;
      hepatic_function?: string;
      pregnancy?: boolean;
      allergy?: readonly string[];
      history?: readonly string[];
    };

    // 3. 构造 EvalContext（兼容 order 的「扁平 dose」与「嵌套 dose」两种形态）
    const doseObj = (() => {
      if (typeof order.dose === 'number') {
        return { value: order.dose, unit: order.unit ?? 'mg', per: 'dose' as const };
      }
      if (order.dose && typeof order.dose === 'object') {
        return { value: order.dose.value, unit: order.dose.unit, per: order.dose.per ?? 'dose' as const };
      }
      return null;
    })();

    const ctx: EvalContext = {
      drug: order.drug_code ? { code: order.drug_code } : null,
      dose: doseObj,
      department: order.department_code ? { code: order.department_code } : null,
      patient: {
        age: order.age,
        weight_kg: order.weight,
        serum_creatinine_mg_dl: order.serum_creatinine,
        renal_function: order.renal_function,
        hepatic_function: order.hepatic_function,
        pregnancy: order.pregnancy,
        allergy: order.allergy,
        history: order.history,
      },
      order: { drug_code: order.drug_code, department_code: order.department_code },
    };

    // 4. 解析 rule.when
    const parseStart = Date.now();
    const safe = parseExprSafe(rule.when);
    const parseElapsed = Date.now() - parseStart;
    if (!safe.ok) {
      for (const e of safe.errors) {
        out.errors.push({ stage: 'parse', code: e.code, message: e.message });
      }
      finish(out as unknown as CliOutput, 1, { quiet: false });
      return;
    }
    const ast = safe.value;

    // 5. evaluate（含 budgetMs hard cap）
    const evalStart = Date.now();
    const reg = createBuiltinRegistry();
    let triggered = false;
    try {
      triggered = evaluateRuleCondition(ast, ctx, reg, { budgetMs });
    } catch (e) {
      const err = e as EvalError;
      out.errors.push({ stage: 'evaluate', code: err.code ?? 'RXPC_EVAL_UNKNOWN', message: err.message ?? String(e) });
      out.elapsed_ms = Number((Date.now() - startedAt).toFixed(3));
      finish(out as unknown as CliOutput, 1, { quiet: false });
      return;
    }
    const evalElapsed = Date.now() - evalStart;
    const totalElapsed = Date.now() - startedAt;

    const declaredVerdict = rule.then?.verdict ?? rule.severity ?? 'info';
    const verdict = triggered ? declaredVerdict : 'pass';
    const reason = triggered
      ? (rule.then?.message_template ?? `rule ${rule.id ?? ''} condition matched`)
      : `rule ${rule.id ?? ''} condition not matched`;

    out.ok = true;
    out.verdict = verdict;
    out.reason = reason;
    if (triggered) {
      out.hits.push({
        rule_id: rule.id ?? '',
        severity: declaredVerdict,
        message_template: rule.then?.message_template ?? null,
        target_codes: rule.target_codes ?? [],
      });
    }
    out.elapsed_ms = Number(totalElapsed.toFixed(3));

    if (opts.verbose) {
      process.stderr.write(`[rxpc eval] parse=${parseElapsed}ms evaluate=${evalElapsed}ms total=${totalElapsed}ms triggered=${triggered} verdict=${verdict}\n`);
    }
    finish(out as unknown as CliOutput, 0, { quiet: false });
  });

program.parseAsync(process.argv).catch((e) => {
  // commander 自身错误（如 missing required arg）→ 打印使用信息并退出 2
  process.stderr.write(`rxpc: ${(e as Error).message}\n`);
  process.exit(2);
});

// ----------------- helpers -----------------

function resolveCtx(ctxFile: string | undefined, embedded: unknown): EvalContext {
  let raw: unknown = embedded;
  if (ctxFile) {
    const p = resolvePath(process.cwd(), ctxFile);
    if (!existsSync(p)) {
      throw new Error(`--ctx file not found: ${p}`);
    }
    raw = JSON.parse(readFileSync(p, 'utf8'));
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    // 缺省空 ctx：所有 ctx 字段为 null → 字段访问返回 undefined
    return { drug: null, dose: null, department: null, patient: null, order: null };
  }
  const c = raw as Record<string, unknown>;
  return {
    drug: (c.drug as EvalContext['drug']) ?? null,
    dose: (c.dose as EvalContext['dose']) ?? null,
    department: (c.department as EvalContext['department']) ?? null,
    patient: (c.patient as EvalContext['patient']) ?? null,
    order: (c.order as EvalContext['order']) ?? null,
  };
}

function describeAst(node: import('@rxps/shared').AstNode, depth = 0): string {
  const pad = '  '.repeat(depth);
  switch (node.kind) {
    case 'literal':
      return `${pad}literal(${JSON.stringify(node.value)})`;
    case 'var':
      return `${pad}var(${node.name})`;
    case 'call':
      return `${pad}call(${node.name} [\n${node.args.map((a) => describeAst(a, depth + 1)).join('\n')}\n${pad}])`;
    case 'op':
      return `${pad}op(${node.op} \n${describeAst(node.left, depth + 1)}\n${describeAst(node.right, depth + 1)}\n${pad})`;
    case 'and':
      return `${pad}and([\n${node.children.map((c) => describeAst(c, depth + 1)).join('\n')}\n${pad}])`;
    case 'or':
      return `${pad}or([\n${node.children.map((c) => describeAst(c, depth + 1)).join('\n')}\n${pad}])`;
    case 'not':
      return `${pad}not(\n${describeAst(node.child, depth + 1)}\n${pad})`;
  }
}

function finish(out: CliOutput, code: number, opts: { quiet?: boolean }): void {
  if (opts.quiet) {
    process.stdout.write(out.ok ? 'OK\n' : 'FAIL\n');
  } else {
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  }
  process.exit(code);
}

// 让 lint/IDE 知道本文件是 CLI 入口（不导出任何东西）
export {};
