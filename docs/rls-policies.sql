-- ============================================
-- RLS Policies（現行版本，2026-12-28 安全強化後）
-- ============================================
-- 重要說明：
-- 1. 訂單建立與查詢已改由 Next.js API route（service role）處理，
--    anon 角色對 orders 表沒有任何直接存取權限
-- 2. 所有管理員操作要求 JWT app_metadata.role = 'admin'
-- 3. 請在 Dashboard 關閉 Supabase Auth 的公開註冊，
--    並確認管理員帳號的 app_metadata 已設定 role='admin'
-- ============================================

-- ============================================
-- orders 資料表政策
-- ============================================

-- 1. 管理員可讀取所有訂單
CREATE POLICY "Allow admins to read all orders" ON orders
  FOR SELECT
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

-- 2. 管理員可更新訂單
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

-- 3. 管理員可刪除訂單
CREATE POLICY "Allow admins to delete orders" ON orders
  FOR DELETE
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

-- 注意：anon/public 對 orders 沒有任何 policy。
-- 訂單建立走 POST /api/orders（service role），
-- 訂單查詢走 POST /api/orders/lookup（service role + rate limit）。

-- ============================================
-- stores 資料表政策
-- ============================================

-- 1. 允許所有人（包括匿名用戶）查看開放接單的店家
CREATE POLICY "Allow public read open stores" ON stores
  FOR SELECT
  TO public
  USING (is_open = true);

-- 2. 管理員可查看所有店家
CREATE POLICY "Allow admins to read all stores" ON stores
  FOR SELECT
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

-- 3. 管理員可新增店家
CREATE POLICY "Allow admins to insert stores" ON stores
  FOR INSERT
  TO authenticated
  WITH CHECK ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

-- 4. 管理員可更新店家
CREATE POLICY "Allow admins to update stores" ON stores
  FOR UPDATE
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin')
  WITH CHECK ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

-- 5. 管理員可刪除店家
CREATE POLICY "Allow admins to delete stores" ON stores
  FOR DELETE
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

-- 6. 允許匿名用戶關閉過期的店家（前端自動關店機制）
CREATE POLICY "Allow public to close expired stores" ON stores
  FOR UPDATE
  TO public
  USING (
    is_open = true AND
    order_deadline IS NOT NULL AND
    order_deadline < NOW()
  )
  WITH CHECK (
    is_open = false AND
    order_deadline IS NOT NULL
  );

-- ============================================
-- global_settings 資料表政策
-- ============================================

-- 全部要求管理員角色
CREATE POLICY "Allow admins to read global settings" ON global_settings
  FOR SELECT
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

CREATE POLICY "Allow admins to update global settings" ON global_settings
  FOR UPDATE
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin')
  WITH CHECK ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

CREATE POLICY "Allow admins to insert global settings" ON global_settings
  FOR INSERT
  TO authenticated
  WITH CHECK ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

-- ============================================
-- RPC：匿名用戶的今日訂單計數（僅數字，無 PII）
-- ============================================
-- 前端用 supabase.rpc('get_daily_order_counts') 取得
-- 全站/店家今日訂單數與上限，用於顯示額度進度。
-- SECURITY DEFINER 僅回傳計數，不暴露任何訂單內容。

-- CREATE OR REPLACE FUNCTION public.get_daily_order_counts(p_store_id uuid DEFAULT NULL)
-- RETURNS json ...（完整定義見 supabase/migrations/20261228_security_hardening.sql）

-- ============================================
-- 完成!
-- ============================================
-- 此版本確保：
-- 1. 匿名用戶無法讀取任何訂單資料（修復全表外洩）
-- 2. 訂單只能透過 /api/orders 建立（價格/狀態/限額由伺服器決定）
-- 3. 非管理員帳號無法讀寫 orders / stores / global_settings
-- 4. 訂單查詢透過 /api/orders/lookup（手機號 + rate limit + 24h）
-- ============================================
