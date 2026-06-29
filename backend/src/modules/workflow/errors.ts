/**
 * rx-policy-station · workflow 错误类型
 *
 * 工作流 / 签核 / 预审所有抛错统一走 WorkflowError 形态，
 * 路由层用 error.code 映射到 HTTP 状态码。
 */

export interface WorkflowErrorJson {
  code: string;
  message: string;
  from_state?: string;
  to_state?: string;
  reason?: string;
  field_path?: string;
  details?: Record<string, unknown>;
}

export class WorkflowError extends Error {
  public readonly code: string;
  public readonly from_state?: string;
  public readonly to_state?: string;
  public readonly reason?: string;
  public readonly field_path?: string;
  public readonly details?: Record<string, unknown>;

  constructor(args: WorkflowErrorJson) {
    super(args.message);
    this.code = args.code;
    this.from_state = args.from_state;
    this.to_state = args.to_state;
    this.reason = args.reason;
    this.field_path = args.field_path;
    this.details = args.details;
    this.name = 'WorkflowError';
  }

  toJSON(): WorkflowErrorJson {
    return {
      code: this.code,
      message: this.message,
      from_state: this.from_state,
      to_state: this.to_state,
      reason: this.reason,
      field_path: this.field_path,
      details: this.details,
    };
  }
}

/** 把 WorkflowError 映射到 HTTP 状态码（路由层使用） */
export function workflowErrorStatus(code: string): number {
  switch (code) {
    case 'VERSION_NOT_FOUND':
    case 'RULE_NOT_FOUND':
    case 'TICKET_NOT_FOUND':
      return 404;
    case 'TYPECHECK_FAILED':
    case 'INVALID_TRANSITION':
    case 'AUTHOR_REQUIRED':
    case 'INFO_REQUIRED':
    case 'SIGNOFF_REQUIRED':
    case 'GUARD_FAILED':
    case 'INVALID_STATE':
    case 'INVALID_TICKET_STATE':
    case 'INVALID_BODY':
    case 'EXPRESSION_PARSE_FAILED':
    case 'UNKNOWN_RULE_CATEGORY':
      return 400;
    case 'TICKET_PENDING_CONFLICT':
    case 'DUPLICATE_TICKET':
    case 'TRANSITION_LOCKED':
    case 'ADAPTER_OFFLINE_BLOCKS_PUBLISH':
      return 409;
    default:
      return 500;
  }
}
