-- =============================================================================
-- rx-policy-station · 002_branch_tag.sql
-- Git-like 版本化支持表：rule_branch / rule_tag / rule_active_pointer
--
-- 设计要点：
--   * rule_branch : 命名分支，指向某 version_hash（mutable head，可前进）
--   * rule_tag    : 不可变命名标签，指向某 version_hash（创建后不可改）
--   * rule_active_pointer : 某 rule 的「操作性 active」指针
--       —— rule_version 不可变（DB 触发器禁止 UPDATE/DELETE），所以「上线 / 下线」
--          不能改 state 列，而由本表覆盖；getActiveVersion 仍按 state='active' 倒序
--          取最新一条（向后兼容 task 4），本表是「运行态」真源
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. rule_branch：命名分支（指向某 version_hash，head 可前进）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rule_branch (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id         UUID NOT NULL REFERENCES rule_definition(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,                                   -- main / dev / feature-x 等
  version_hash    TEXT NOT NULL,                                   -- 指向某个 rule_version
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_rule_branch_rule_name UNIQUE (rule_id, name)
);

CREATE INDEX IF NOT EXISTS idx_rule_branch_rule_id ON rule_branch(rule_id);
CREATE INDEX IF NOT EXISTS idx_rule_branch_version_hash ON rule_branch(version_hash);

-- updated_at 自动维护
DROP TRIGGER IF EXISTS trg_rule_branch_updated_at ON rule_branch;
CREATE TRIGGER trg_rule_branch_updated_at
  BEFORE UPDATE ON rule_branch
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- -----------------------------------------------------------------------------
-- 2. rule_tag：不可变命名标签（指向某 version_hash）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rule_tag (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id         UUID NOT NULL REFERENCES rule_definition(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,                                   -- v1.0.0 / release-2026q3 等
  version_hash    TEXT NOT NULL,
  is_immutable    BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_rule_tag_rule_name UNIQUE (rule_id, name)
);

CREATE INDEX IF NOT EXISTS idx_rule_tag_rule_id ON rule_tag(rule_id);
CREATE INDEX IF NOT EXISTS idx_rule_tag_version_hash ON rule_tag(version_hash);

-- -----------------------------------------------------------------------------
-- 3. rule_active_pointer：运行态 active 指针（rule_version 不可变，故单独记录）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rule_active_pointer (
  rule_id             UUID PRIMARY KEY REFERENCES rule_definition(id) ON DELETE CASCADE,
  version_hash        TEXT NOT NULL,
  set_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  set_by              TEXT NOT NULL,
  prev_version_hash   TEXT
);

CREATE INDEX IF NOT EXISTS idx_rule_active_pointer_version_hash ON rule_active_pointer(version_hash);

COMMIT;
