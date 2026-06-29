-- rx-policy-station · eval/bench/baseline.sql
--
-- baseline = 等价 SQL 触发器（每个规则 1 个 CASE WHEN）
-- 由 eval/bench/eval.ts 调用 PGlite 执行；返回 verdict + rule_id
--
-- 输入参数：
--   p_drug_code          药品编码
--   p_department         科室编码
--   p_age                年龄
--   p_renal_function     肾功能分级
--   p_hepatic_function   肝功能分级（A/B/C，NULL 视作 A）
--   p_pregnancy          是否妊娠
--   p_trimester          妊娠周数
--
-- 输出（JSON 形态）：
--   verdict              block | warn | info | pass
--   rule_id              命中规则 ID（pass 时为 NULL）
--
-- 优先级：block > warn > info（一旦命中更高优先级即返回）

CREATE OR REPLACE FUNCTION rxps_baseline_eval(
  p_drug_code          TEXT,
  p_department         TEXT,
  p_age                INT,
  p_renal_function     TEXT,
  p_hepatic_function   TEXT,
  p_pregnancy          BOOLEAN,
  p_trimester          INT
) RETURNS TABLE(verdict TEXT, rule_id TEXT)
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  v_verdict TEXT := 'pass';
  v_rule_id TEXT := NULL;
  v_hep TEXT := COALESCE(p_hepatic_function, 'A');
BEGIN
  -- block 级别（最高优先级，命中即返回）
  -- R0001 肝功能不全 + 头孢哌酮 → block（限 ICU / INTERNAL / INFECTIOUS）
  IF p_drug_code = 'CEF_OPERAZONE' AND v_hep IN ('B','C')
     AND p_department IN ('ICU','INTERNAL','INFECTIOUS') THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0001'::TEXT; RETURN;
  END IF;

  -- R0003 妊娠 + 阿司匹林 → block（限 OBSTETRICS / INTERNAL）
  IF p_drug_code = 'ASPIRIN_100' AND p_pregnancy = TRUE
     AND p_department IN ('OBSTETRICS','INTERNAL') THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0003'::TEXT; RETURN;
  END IF;

  -- R0004 青霉素过敏 → block（全科室）
  IF p_drug_code = 'PEN_G' THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0004'::TEXT; RETURN;
  END IF;

  -- R0008 妊娠 + 华法林 → block（限 OBSTETRICS / CARDIOLOGY）
  IF p_drug_code = 'WARF_3' AND p_pregnancy = TRUE
     AND p_department IN ('OBSTETRICS','CARDIOLOGY') THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0008'::TEXT; RETURN;
  END IF;

  -- R0012 美罗培南 → block（全科室）
  IF p_drug_code = 'MEROPENEM_500' THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0012'::TEXT; RETURN;
  END IF;

  -- R0013 头孢曲松 + 含钙溶液禁忌 → block
  IF p_drug_code = 'CEFTRIAX_1G'
     AND p_department IN ('ICU','PEDIATRICS','INTERNAL') THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0013'::TEXT; RETURN;
  END IF;

  -- R0014 阿莫西林皮试阳性 → block
  IF p_drug_code = 'AMOX_500' THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0014'::TEXT; RETURN;
  END IF;

  -- R0018 碳青霉烯类需会诊单 → block
  IF p_drug_code = 'MEROPENEM_500'
     AND p_department IN ('SURGERY','EMERGENCY') THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0018'::TEXT; RETURN;
  END IF;

  -- R0021 头孢哌酮不可与乳酸林格配伍 → block（全科室）
  IF p_drug_code = 'CEF_OPERAZONE' THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0021'::TEXT; RETURN;
  END IF;

  -- R0025 胰岛素仅 NS 稀释 → block
  IF p_drug_code = 'INSULIN_REG'
     AND p_department IN ('ICU','EMERGENCY','INTERNAL') THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0025'::TEXT; RETURN;
  END IF;

  -- R0027 碘海醇不可混合 → block
  IF p_drug_code = 'IOHEXOL_100' THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0027'::TEXT; RETURN;
  END IF;

  -- R0031 对乙酰氨基酚日剂量 ≤ 4g → block
  IF p_drug_code = 'PARACET_500' THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0031'::TEXT; RETURN;
  END IF;

  -- R0034 地高辛日剂量 → block
  IF p_drug_code = 'DIGOX_025'
     AND p_department IN ('CARDIOLOGY','ICU') THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0034'::TEXT; RETURN;
  END IF;

  -- R0043 紫杉醇医保限肿瘤 → block
  IF p_drug_code = 'PACLITAX_300' AND p_department = 'ONCOLOGY' THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0043'::TEXT; RETURN;
  END IF;

  -- R0046 他克莫司医保限器官移植 → block
  IF p_drug_code = 'TACRO_1' AND p_department IN ('NEPHROLOGY','SURGERY') THEN
    RETURN QUERY SELECT 'block'::TEXT, 'R0046'::TEXT; RETURN;
  END IF;

  -- warn 级别
  -- R0002 重度肾功能不全 + 万古霉素 → warn
  IF p_drug_code = 'VANCO_1G' AND p_renal_function = 'severe'
     AND p_department IN ('ICU','NEPHROLOGY','INTERNAL') THEN
    v_verdict := 'warn'; v_rule_id := 'R0002';
  -- R0005 重度肾功能不全 + 阿托伐他汀 → warn
  ELSIF p_drug_code = 'ATORVA_20' AND p_renal_function IN ('severe','esrd')
     AND p_department IN ('CARDIOLOGY','INTERNAL','NEPHROLOGY') THEN
    v_verdict := 'warn'; v_rule_id := 'R0005';
  -- R0006 肝功能 C + 顺铂 → warn
  ELSIF p_drug_code = 'CISPLATIN_50' AND v_hep = 'C'
     AND p_department = 'ONCOLOGY' THEN
    v_verdict := 'warn'; v_rule_id := 'R0006';
  -- R0009 妊娠早期 + 甲硝唑 → warn
  ELSIF p_drug_code = 'METRONID_500' AND p_pregnancy = TRUE
     AND COALESCE(p_trimester, 99) <= 1
     AND p_department IN ('OBSTETRICS','INFECTIOUS') THEN
    v_verdict := 'warn'; v_rule_id := 'R0009';
  -- R0010 肝功能 B/C + 环磷酰胺 → warn
  ELSIF p_drug_code = 'CYCLO_500' AND v_hep IN ('B','C')
     AND p_department = 'ONCOLOGY' THEN
    v_verdict := 'warn'; v_rule_id := 'R0010';
  -- R0011 万古霉素限 ICU/感染/肾内 → warn
  ELSIF p_drug_code = 'VANCO_1G'
     AND p_department IN ('ICU','INFECTIOUS','NEPHROLOGY') THEN
    v_verdict := 'warn'; v_rule_id := 'R0011';
  -- R0015 左氧氟沙星 ≥ 65 → warn
  ELSIF p_drug_code = 'LEVOFLOX_500' AND p_age >= 65
     AND p_department IN ('INTERNAL','ICU','INFECTIOUS') THEN
    v_verdict := 'warn'; v_rule_id := 'R0015';
  -- R0016 环丙沙星儿科 → warn
  ELSIF p_drug_code = 'CIPRO_500' AND p_age < 18
     AND p_department = 'PEDIATRICS' THEN
    v_verdict := 'warn'; v_rule_id := 'R0016';
  -- R0022 顺铂溶媒 → warn
  ELSIF p_drug_code = 'CISPLATIN_50' AND p_department = 'ONCOLOGY' THEN
    v_verdict := 'warn'; v_rule_id := 'R0022';
  -- R0023 紫杉醇溶媒 → warn
  ELSIF p_drug_code = 'PACLITAX_300' AND p_department = 'ONCOLOGY' THEN
    v_verdict := 'warn'; v_rule_id := 'R0023';
  -- R0024 多柔比星溶媒 → warn
  ELSIF p_drug_code = 'DOXOR_10' AND p_department = 'ONCOLOGY' THEN
    v_verdict := 'warn'; v_rule_id := 'R0024';
  -- R0026 甲泼尼龙配伍 → warn
  ELSIF p_drug_code = 'METHYL_4' AND p_department IN ('ICU','NEPHROLOGY') THEN
    v_verdict := 'warn'; v_rule_id := 'R0026';
  -- R0028 环磷酰胺溶媒用量 → warn
  ELSIF p_drug_code = 'CYCLO_500' AND p_department = 'ONCOLOGY' THEN
    v_verdict := 'warn'; v_rule_id := 'R0028';
  -- R0032 布洛芬单次 ≤ 800mg → warn
  ELSIF p_drug_code = 'IBUPROFEN_400' THEN
    v_verdict := 'warn'; v_rule_id := 'R0032';
  -- R0033 阿托伐他汀日剂量 ≤ 80mg → warn
  ELSIF p_drug_code = 'ATORVA_20'
     AND p_department IN ('CARDIOLOGY','INTERNAL') THEN
    v_verdict := 'warn'; v_rule_id := 'R0033';
  -- R0036 甲泼尼龙日剂量 ≤ 80mg → warn
  ELSIF p_drug_code = 'METHYL_4' THEN
    v_verdict := 'warn'; v_rule_id := 'R0036';
  -- R0041 万古霉素医保限三级 → warn
  ELSIF p_drug_code = 'VANCO_1G' THEN
    v_verdict := 'warn'; v_rule_id := 'R0041';
  -- R0042 美罗培南医保限细菌培养 → warn
  ELSIF p_drug_code = 'MEROPENEM_500' THEN
    v_verdict := 'warn'; v_rule_id := 'R0042';
  -- R0044 顺铂医保限肿瘤 → warn
  ELSIF p_drug_code = 'CISPLATIN_50' AND p_department = 'ONCOLOGY' THEN
    v_verdict := 'warn'; v_rule_id := 'R0044';
  -- R0045 环磷酰胺医保限肿瘤 → warn
  ELSIF p_drug_code = 'CYCLO_500' AND p_department = 'ONCOLOGY' THEN
    v_verdict := 'warn'; v_rule_id := 'R0045';
  -- R0047 吗替麦考酚酯医保 → warn
  ELSIF p_drug_code = 'MYCOPHEN_500'
     AND p_department IN ('NEPHROLOGY','SURGERY') THEN
    v_verdict := 'warn'; v_rule_id := 'R0047';
  -- R0050 头孢哌酮医保限细菌培养 → warn
  ELSIF p_drug_code = 'CEF_OPERAZONE' THEN
    v_verdict := 'warn'; v_rule_id := 'R0050';

  -- info 级别
  -- R0007 儿童布洛芬 → info
  ELSIF p_drug_code = 'IBUPROFEN_400' AND p_age < 6 AND p_department = 'PEDIATRICS' THEN
    v_verdict := 'info'; v_rule_id := 'R0007';
  -- R0017 阿奇霉素餐前 → info
  ELSIF p_drug_code = 'AZITHRO_500' THEN
    v_verdict := 'info'; v_rule_id := 'R0017';
  -- R0019 万古霉素 TDM → info
  ELSIF p_drug_code = 'VANCO_1G'
     AND p_department IN ('ICU','INFECTIOUS') THEN
    v_verdict := 'info'; v_rule_id := 'R0019';
  -- R0020 甲硝唑避酒 → info
  ELSIF p_drug_code = 'METRONID_500' THEN
    v_verdict := 'info'; v_rule_id := 'R0020';
  -- R0029 阿莫西林温水 → info
  ELSIF p_drug_code = 'AMOX_500' THEN
    v_verdict := 'info'; v_rule_id := 'R0029';
  -- R0030 万古霉素 ≥ 60min 输注 → info
  ELSIF p_drug_code = 'VANCO_1G'
     AND p_department IN ('ICU','INFECTIOUS') THEN
    v_verdict := 'info'; v_rule_id := 'R0030';
  -- R0035 华法林 INR → info
  ELSIF p_drug_code = 'WARF_3'
     AND p_department IN ('CARDIOLOGY','INTERNAL') THEN
    v_verdict := 'info'; v_rule_id := 'R0035';
  -- R0037 泼尼松长期 → info
  ELSIF p_drug_code = 'PREDNIS_5' THEN
    v_verdict := 'info'; v_rule_id := 'R0037';
  -- R0038 吗替麦考酚酯 TDM → info
  ELSIF p_drug_code = 'MYCOPHEN_500'
     AND p_department IN ('NEPHROLOGY','SURGERY') THEN
    v_verdict := 'info'; v_rule_id := 'R0038';
  -- R0039 他克莫司空腹 → info
  ELSIF p_drug_code = 'TACRO_1'
     AND p_department IN ('NEPHROLOGY','SURGERY') THEN
    v_verdict := 'info'; v_rule_id := 'R0039';
  -- R0040 奥美拉唑空腹 → info
  ELSIF p_drug_code = 'OMEPRAZ_20' THEN
    v_verdict := 'info'; v_rule_id := 'R0040';
  -- R0048 碘海醇医保 → info
  ELSIF p_drug_code = 'IOHEXOL_100' THEN
    v_verdict := 'info'; v_rule_id := 'R0048';
  -- R0049 乳果糖医保 → info
  ELSIF p_drug_code = 'LACTUL_100' THEN
    v_verdict := 'info'; v_rule_id := 'R0049';
  END IF;

  -- 默认 pass
  IF v_verdict = 'pass' THEN
    RETURN QUERY SELECT 'pass'::TEXT, NULL::TEXT;
  ELSE
    RETURN QUERY SELECT v_verdict, v_rule_id;
  END IF;
END;
$$;