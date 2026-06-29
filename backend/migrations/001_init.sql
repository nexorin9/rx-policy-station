-- =============================================================================
-- rx-policy-station · 001_init.sql
-- Initial schema: rule / rule_version / adapter_registration /
--                 signoff_ticket / audit_event
-- =============================================================================
-- 设计要点：
--   * rule_definition：逻辑规则名（人类可读），不直接对外发布
--   * rule_version  ：每次规则变更创建一个新版本，immutable（不可 UPDATE/DELETE）
--   * adapter_registration：HIS / EMR / 医保前置审核等下游适配器注册表
--   * signoff_ticket：版本签核工单，每张工单可独立 approve / reject / force_retire
--   * audit_event   ：append-only 审计链，prev_hash + payload_sha256 + HMAC
-- 所有表带 created_at / updated_at；状态使用 enum 类型；版本与审计触发器禁止修改。
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. 枚举类型
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'rule_state') THEN
    CREATE TYPE rule_state AS ENUM ('draft', 'testing', 'active', 'retired');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'adapter_protocol') THEN
    CREATE TYPE adapter_protocol AS ENUM ('fhir', 'proprietary', 'hl7v2', 'webhook');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'adapter_status') THEN
    CREATE TYPE adapter_status AS ENUM ('online', 'degraded', 'offline', 'disabled');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'signoff_state') THEN
    CREATE TYPE signoff_state AS ENUM ('pending', 'approved', 'rejected', 'forced_retired');
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. rule_definition：规则定义（逻辑名 / 分类 / 严重度 / 适用编码 / 知识源）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rule_definition (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                 TEXT NOT NULL,
  category             TEXT NOT NULL,                              -- 抗菌药 / 溶媒 / 剂量上限 / 特殊人群 / 医保限制
  severity             TEXT NOT NULL CHECK (severity IN ('block', 'warn', 'info', 'pass')),
  target_codes         JSONB NOT NULL DEFAULT '[]'::jsonb,         -- 适用药品编码（ATC / 本院）
  target_departments   JSONB NOT NULL DEFAULT '[]'::jsonb,         -- 适用科室编码
  effective_from       DATE,
  effective_to         DATE,
  requires_signoff     BOOLEAN NOT NULL DEFAULT TRUE,
  knowledge_source     TEXT,                                       -- 'meikang' / 'datong' / 'winning' / 'national'
  knowledge_version    TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rule_definition_category ON rule_definition(category);
CREATE INDEX IF NOT EXISTS idx_rule_definition_severity ON rule_definition(severity);
CREATE INDEX IF NOT EXISTS idx_rule_definition_target_codes_gin ON rule_definition USING GIN (target_codes);
CREATE INDEX IF NOT EXISTS idx_rule_definition_target_departments_gin ON rule_definition USING GIN (target_departments);

-- updated_at 自动维护
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_rule_definition_updated_at ON rule_definition;
CREATE TRIGGER trg_rule_definition_updated_at
  BEFORE UPDATE ON rule_definition
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- -----------------------------------------------------------------------------
-- 3. rule_version：规则的不可变版本（content addressing + 父指针）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rule_version (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id         UUID NOT NULL REFERENCES rule_definition(id) ON DELETE CASCADE,
  version_hash    TEXT NOT NULL,                                  -- SHA-256 hex（content address）
  content_address TEXT NOT NULL,                                  -- SHA-256 hex（与 body 内容绑定）
  parent_hashes   JSONB NOT NULL DEFAULT '[]'::jsonb,             -- 父版本哈希数组（支持 merge / fork）
  body            JSONB NOT NULL,                                 -- 规则体（DSL JSON / 字段）
  state           rule_state NOT NULL DEFAULT 'draft',
  author          TEXT NOT NULL,                                  -- 工号 / 角色
  reviewer        TEXT,                                           -- 主任药师工号
  message         TEXT,                                           -- 提交说明
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_rule_version_rule_hash UNIQUE (rule_id, version_hash)
);

CREATE INDEX IF NOT EXISTS idx_rule_version_rule_id ON rule_version(rule_id);
CREATE INDEX IF NOT EXISTS idx_rule_version_state ON rule_version(state);
CREATE INDEX IF NOT EXISTS idx_rule_version_content_address ON rule_version(content_address);

-- rule_version 上禁止 UPDATE / DELETE：每次规则变更都创建新行（content addressing）
CREATE OR REPLACE FUNCTION rule_version_immutable() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'rule_version is immutable: UPDATE on id=% forbidden', OLD.id
      USING ERRCODE = 'check_violation';
  ELSIF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'rule_version is immutable: DELETE on id=% forbidden', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_rule_version_no_update ON rule_version;
CREATE TRIGGER trg_rule_version_no_update
  BEFORE UPDATE ON rule_version
  FOR EACH ROW EXECUTE FUNCTION rule_version_immutable();

DROP TRIGGER IF EXISTS trg_rule_version_no_delete ON rule_version;
CREATE TRIGGER trg_rule_version_no_delete
  BEFORE DELETE ON rule_version
  FOR EACH ROW EXECUTE FUNCTION rule_version_immutable();

-- -----------------------------------------------------------------------------
-- 4. adapter_registration：下游适配器注册表（FHIR / 厂商专有 / HL7v2 / webhook）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS adapter_registration (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor               TEXT NOT NULL,
  protocol             adapter_protocol NOT NULL,
  endpoint             TEXT NOT NULL,
  credentials_ref      TEXT,                                       -- 仅存路径/URI（.env / vault），不存明文
  last_heartbeat       TIMESTAMPTZ,
  last_pulled_version  TEXT,                                       -- 适配器最后拉取到的 version_hash
  status               adapter_status NOT NULL DEFAULT 'offline',
  enabled              BOOLEAN NOT NULL DEFAULT TRUE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_adapter_vendor_protocol UNIQUE (vendor, protocol, endpoint)
);

CREATE INDEX IF NOT EXISTS idx_adapter_registration_status ON adapter_registration(status);
CREATE INDEX IF NOT EXISTS idx_adapter_registration_protocol ON adapter_registration(protocol);
CREATE INDEX IF NOT EXISTS idx_adapter_registration_last_heartbeat ON adapter_registration(last_heartbeat);

DROP TRIGGER IF EXISTS trg_adapter_registration_updated_at ON adapter_registration;
CREATE TRIGGER trg_adapter_registration_updated_at
  BEFORE UPDATE ON adapter_registration
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- -----------------------------------------------------------------------------
-- 5. signoff_ticket：签核工单（每个 version_id 至多 1 个 pending，但允许多张历史）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS signoff_ticket (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id     UUID NOT NULL REFERENCES rule_version(id) ON DELETE CASCADE,
  requester      TEXT NOT NULL,                                    -- 申请人（临床药师 / 信息科）
  reviewer       TEXT,                                             -- 主任药师工号（实际签核人）
  state          signoff_state NOT NULL DEFAULT 'pending',
  comment        TEXT,
  signed_at      TIMESTAMPTZ,
  signature_hmac TEXT,                                             -- HMAC-SHA256(signer + ts + version_hash)
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_signoff_ticket_version_id ON signoff_ticket(version_id);
CREATE INDEX IF NOT EXISTS idx_signoff_ticket_state ON signoff_ticket(state);

-- 每个 version_id 至多 1 个 pending 工单（部分唯一索引）
CREATE UNIQUE INDEX IF NOT EXISTS uq_signoff_ticket_one_pending
  ON signoff_ticket(version_id)
  WHERE state = 'pending';

DROP TRIGGER IF EXISTS trg_signoff_ticket_updated_at ON signoff_ticket;
CREATE TRIGGER trg_signoff_ticket_updated_at
  BEFORE UPDATE ON signoff_ticket
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- -----------------------------------------------------------------------------
-- 6. audit_event：append-only 审计链
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_event (
  id              BIGSERIAL PRIMARY KEY,
  ts              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor           TEXT NOT NULL,                                   -- 触发动作的角色 / 工号
  action          TEXT NOT NULL,                                   -- 枚举字符串：rule.version.created / signoff.approved / ...
  rule_id         UUID,
  version_hash    TEXT,
  prev_hash       TEXT,                                            -- 上一条 audit_event 的 SHA-256
  payload_sha256  TEXT NOT NULL,                                   -- 本条 payload 的 SHA-256
  signature       TEXT NOT NULL,                                   -- HMAC-SHA256(payload_sha256, AUDIT_HMAC_SECRET)
  payload         JSONB NOT NULL,                                  -- 结构化事件体
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_event_ts ON audit_event(ts DESC);
CREATE INDEX IF NOT EXISTS idx_audit_event_action ON audit_event(action);
CREATE INDEX IF NOT EXISTS idx_audit_event_rule_id ON audit_event(rule_id);
CREATE INDEX IF NOT EXISTS idx_audit_event_version_hash ON audit_event(version_hash);

-- audit_event 严格 append-only
CREATE OR REPLACE FUNCTION audit_event_immutable() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'audit_event is append-only: UPDATE on id=% forbidden', OLD.id
      USING ERRCODE = 'check_violation';
  ELSIF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'audit_event is append-only: DELETE on id=% forbidden', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_event_no_update ON audit_event;
CREATE TRIGGER trg_audit_event_no_update
  BEFORE UPDATE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION audit_event_immutable();

DROP TRIGGER IF EXISTS trg_audit_event_no_delete ON audit_event;
CREATE TRIGGER trg_audit_event_no_delete
  BEFORE DELETE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION audit_event_immutable();

-- -----------------------------------------------------------------------------
-- 7. 迁移元数据表（追踪已执行的迁移）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schema_migrations (
  filename    TEXT PRIMARY KEY,
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  checksum    TEXT
);

COMMIT;
