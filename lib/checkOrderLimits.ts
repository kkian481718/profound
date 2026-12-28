import { createClient } from "@/lib/supabase/client";

export interface OrderLimitCheck {
  canOrder: boolean;
  reason?: string;
  globalLimit?: number;
  globalCount?: number;
  storeLimit?: number;
  storeCount?: number;
}

type DailyCounts = {
  global_limit: number | null;
  global_count: number;
  store_limit: number | null;
  store_count: number | null;
};

async function getDailyCounts(storeId?: string): Promise<DailyCounts | null> {
  try {
    const supabase = createClient();
    const { data, error } = await supabase.rpc("get_daily_order_counts", {
      p_store_id: storeId ?? null,
    });

    if (error || !data) return null;

    return data as DailyCounts;
  } catch {
    return null;
  }
}

// 前端預檢用：實際限額由 /api/orders 在伺服器端強制執行
export async function checkOrderLimits(storeId: string): Promise<OrderLimitCheck> {
  const counts = await getDailyCounts(storeId);

  if (!counts) {
    // 計數取得失敗時允許繼續（伺服器端會再擋）
    return { canOrder: true };
  }

  if (counts.global_limit !== null && counts.global_count >= counts.global_limit) {
    return {
      canOrder: false,
      reason: `今日訂單數已達全站上限（${counts.global_count}/${counts.global_limit}），請明日再試`,
      globalLimit: counts.global_limit,
      globalCount: counts.global_count,
    };
  }

  if (
    counts.store_limit !== null &&
    counts.store_count !== null &&
    counts.store_count >= counts.store_limit
  ) {
    return {
      canOrder: false,
      reason: `此店家今日訂單數已達上限（${counts.store_count}/${counts.store_limit}），請明日再試`,
      storeLimit: counts.store_limit,
      storeCount: counts.store_count,
    };
  }

  return {
    canOrder: true,
    globalLimit: counts.global_limit ?? undefined,
    globalCount: counts.global_count,
    storeLimit: counts.store_limit ?? undefined,
    storeCount: counts.store_count ?? undefined,
  };
}

export async function checkGlobalOrderLimit(): Promise<OrderLimitCheck> {
  const counts = await getDailyCounts();

  if (!counts) {
    return { canOrder: true };
  }

  if (counts.global_limit !== null && counts.global_count >= counts.global_limit) {
    return {
      canOrder: false,
      reason: `今日訂單數已達全站上限（${counts.global_count}/${counts.global_limit}），請明日再試`,
      globalLimit: counts.global_limit,
      globalCount: counts.global_count,
    };
  }

  return {
    canOrder: true,
    globalLimit: counts.global_limit ?? undefined,
    globalCount: counts.global_count,
  };
}

export async function getOrderCounts(storeId?: string) {
  const counts = await getDailyCounts(storeId);

  return {
    globalCount: counts?.global_count ?? 0,
    storeCount: counts?.store_count ?? 0,
  };
}
