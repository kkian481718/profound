import { createClient as createSupabaseClient } from "@supabase/supabase-js";

// 使用 service role key 繞過 RLS，僅供伺服器端 API route / cron 使用
// 千萬不要在 client component 或 NEXT_PUBLIC_ 環境變數中使用
export function createAdminClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("Missing Supabase environment variables for admin client");
  }

  return createSupabaseClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}
