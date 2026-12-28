-- ============================================
-- Security hardening migration
-- 修補 Devin Security Scan 發現的 RLS / Auth / 上傳漏洞
--
-- 執行前請注意：
-- 1. 第 6 節會把 email 清單中的帳號設為管理員，請確認 email 正確
-- 2. 本 migration 會移除 orders 的公開 SELECT/INSERT policy，
--    前端必須先部署新版（訂單改走 /api/orders）再執行，否則下單會失敗
-- ============================================

-- ============================================
-- 1. orders：移除公開讀取與公開新增
-- ============================================
DROP POLICY IF EXISTS "Allow public to read delivery orders by phone" ON orders;
DROP POLICY IF EXISTS "Allow public to read orders by code" ON orders;
DROP POLICY IF EXISTS "Allow public to insert delivery orders" ON orders;

-- authenticated 政策改為要求管理員角色
DROP POLICY IF EXISTS "Allow authenticated users to read all orders" ON orders;
CREATE POLICY "Allow admins to read all orders" ON orders
  FOR SELECT
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

DROP POLICY IF EXISTS "Allow authenticated users to update orders" ON orders;
CREATE POLICY "Allow admins to update orders" ON orders
  FOR UPDATE
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin')
  WITH CHECK (
    store_id IS NOT NULL AND
    pickup_location IS NOT NULL AND
    pickup_name IS NOT NULL AND
    pickup_phone IS NOT NULL
  );

DROP POLICY IF EXISTS "Allow authenticated users to delete orders" ON orders;
CREATE POLICY "Allow admins to delete orders" ON orders
  FOR DELETE
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

-- ============================================
-- 2. stores：公開政策保留，管理政策改為 admin claim
-- ============================================
DROP POLICY IF EXISTS "Allow authenticated users to read all stores" ON stores;
CREATE POLICY "Allow admins to read all stores" ON stores
  FOR SELECT
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

DROP POLICY IF EXISTS "Allow authenticated users to insert stores" ON stores;
CREATE POLICY "Allow admins to insert stores" ON stores
  FOR INSERT
  TO authenticated
  WITH CHECK ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

DROP POLICY IF EXISTS "Allow authenticated users to update stores" ON stores;
CREATE POLICY "Allow admins to update stores" ON stores
  FOR UPDATE
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin')
  WITH CHECK ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

DROP POLICY IF EXISTS "Allow authenticated users to delete stores" ON stores;
CREATE POLICY "Allow admins to delete stores" ON stores
  FOR DELETE
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

-- ============================================
-- 3. global_settings：所有政策改為 admin claim
-- ============================================
DROP POLICY IF EXISTS "Allow authenticated users to read global settings" ON global_settings;
CREATE POLICY "Allow admins to read global settings" ON global_settings
  FOR SELECT
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

DROP POLICY IF EXISTS "Allow authenticated users to update global settings" ON global_settings;
CREATE POLICY "Allow admins to update global settings" ON global_settings
  FOR UPDATE
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin')
  WITH CHECK ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

DROP POLICY IF EXISTS "Allow authenticated users to insert global settings" ON global_settings;
CREATE POLICY "Allow admins to insert global settings" ON global_settings
  FOR INSERT
  TO authenticated
  WITH CHECK ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

-- ============================================
-- 4. RPC：提供匿名用戶今日訂單計數（僅數字，無 PII）
--    前端用來顯示全站/店家額度進度
-- ============================================
CREATE OR REPLACE FUNCTION public.get_daily_order_counts(p_store_id uuid DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  -- 以台灣時間計算當日 00:00 ~ 24:00
  v_start timestamptz :=
    date_trunc('day', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei';
  v_end timestamptz :=
    date_trunc('day', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei'
    + interval '1 day';
  v_global_limit int;
  v_global_count int;
  v_store_limit int;
  v_store_count int;
BEGIN
  SELECT NULLIF(setting_value, '')::int INTO v_global_limit
  FROM global_settings
  WHERE setting_key = 'max_daily_orders';

  SELECT count(*)::int INTO v_global_count
  FROM orders
  WHERE order_time >= v_start AND order_time < v_end;

  IF p_store_id IS NOT NULL THEN
    SELECT max_daily_orders INTO v_store_limit
    FROM stores WHERE id = p_store_id;

    SELECT count(*)::int INTO v_store_count
    FROM orders
    WHERE store_id = p_store_id AND order_time >= v_start AND order_time < v_end;
  END IF;

  RETURN json_build_object(
    'global_limit', v_global_limit,
    'global_count', v_global_count,
    'store_limit', v_store_limit,
    'store_count', v_store_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_daily_order_counts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_daily_order_counts(uuid) TO anon, authenticated;

-- ============================================
-- 5. Storage：限制 orders bucket 只能上傳圖片、5MB 上限
-- ============================================
UPDATE storage.buckets
SET
  allowed_mime_types = '{image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,image/avif}',
  file_size_limit = 5242880
WHERE id = 'orders';

-- 限制匿名/一般用戶只能上傳到 order-images/ 前綴
-- （先查看現有 policy 再決定是否需要調整；此處以新 policy 補上前綴限制）
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname = 'Allow public upload order images'
  ) THEN
    CREATE POLICY "Allow public upload order images" ON storage.objects
      FOR INSERT
      TO public
      WITH CHECK (bucket_id = 'orders' AND name LIKE 'order-images/%');
  END IF;
END $$;

-- ============================================
-- 6. 設定管理員角色（請替換 email）
-- ============================================
-- email 清單：兩位管理員都會被設定 role='admin'。
-- 若 Supabase Auth 裡的登入 email 不同，請先在
-- Dashboard → Authentication → Users 確認實際 email 再修改本清單，
-- 或直接在該用戶的 raw_app_meta_data 手動加上 {"role": "admin"}
UPDATE auth.users
SET raw_app_meta_data =
  coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role": "admin"}'::jsonb
WHERE email IN ('admin@profound.ndhu', 'miffyptmail@gmail.com');
