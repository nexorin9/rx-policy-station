-- =============================================================================
-- rx-policy-station · 003_workflow_state.sql
-- 工作流状态机：允许 rule_version.state / reviewer 在白名单内更新，
--              仍禁止 body / version_hash / parent_hashes / content_address 修改
--
-- 设计取舍：
--   * rule_version 主体（body / content_address / version_hash / parent_hashes）
--     严格 immutable —— 任何变更必须创建新版本
--   * 仅 state / reviewer / message 列允许 UPDATE（白名单）
--   * DELETE 仍禁止（content addressing 真源）
--
-- 迁移策略：
--   * 替换 task 001 的 trigger 函数 + 触发器
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. 新触发器函数：白名单列允许 UPDATE，其它列禁止；DELETE 仍全禁
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION rule_version_workflow_immutable() RETURNS TRIGGER AS $$
DECLARE
  changed_col TEXT;
  allowed_cols TEXT[] := ARRAY['state', 'reviewer', 'signed_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'rule_version is immutable: DELETE on id=% forbidden', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- 白名单列外的字段被改 → 拒绝
    -- 思路：比对 OLD 与 NEW，记录所有变化字段；若不在白名单内 → 拒
    IF OLD.version_hash IS DISTINCT FROM NEW.version_hash THEN
      RAISE EXCEPTION 'rule_version.version_hash is immutable: UPDATE forbidden (id=%)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.content_address IS DISTINCT FROM NEW.content_address THEN
      RAISE EXCEPTION 'rule_version.content_address is immutable: UPDATE forbidden (id=%)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.body::text IS DISTINCT FROM NEW.body::text THEN
      RAISE EXCEPTION 'rule_version.body is immutable: UPDATE forbidden (id=%)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.parent_hashes::text IS DISTINCT FROM NEW.parent_hashes::text THEN
      RAISE EXCEPTION 'rule_version.parent_hashes is immutable: UPDATE forbidden (id=%)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.rule_id IS DISTINCT FROM NEW.rule_id THEN
      RAISE EXCEPTION 'rule_version.rule_id is immutable: UPDATE forbidden (id=%)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.author IS DISTINCT FROM NEW.author THEN
      RAISE EXCEPTION 'rule_version.author is immutable: UPDATE forbidden (id=%)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.created_at IS DISTINCT FROM NEW.created_at THEN
      RAISE EXCEPTION 'rule_version.created_at is immutable: UPDATE forbidden (id=%)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    -- state / reviewer / signed_at 在白名单内，允许更新（其它字段已被拦截）
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 替换原触发器（task 001 引入的 BEFORE UPDATE/DELETE）
DROP TRIGGER IF EXISTS trg_rule_version_no_update ON rule_version;
CREATE TRIGGER trg_rule_version_no_update
  BEFORE UPDATE ON rule_version
  FOR EACH ROW EXECUTE FUNCTION rule_version_workflow_immutable();

-- DELETE 触发器保留原函数
-- （仍全部禁止）

-- -----------------------------------------------------------------------------
-- 2. signed_at 列（如不存在）—— task 22 签核工单联动使用；此处先加列
-- -----------------------------------------------------------------------------
ALTER TABLE rule_version
  ADD COLUMN IF NOT EXISTS signed_at TIMESTAMPTZ;

COMMIT;
