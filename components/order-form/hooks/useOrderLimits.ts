import { useState, useEffect, useCallback } from "react";

import { createClient } from "@/lib/supabase/client";

export interface OrderLimitInfo {
  globalLimit: number | null;
  globalCount: number;
  storeCount?: number;
  storeLimit?: number;
}

export interface StoreOrderInfo {
  storeId: string;
  storeCount: number;
  storeLimit: number | null;
}

type DailyCounts = {
  global_limit: number | null;
  global_count: number;
  store_limit: number | null;
  store_count: number | null;
};

async function fetchDailyCounts(storeId?: string): Promise<DailyCounts | null> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("get_daily_order_counts", {
    p_store_id: storeId ?? null,
  });

  if (error || !data) return null;

  return data as DailyCounts;
}

export function useOrderLimits() {
  const [globalLimitInfo, setGlobalLimitInfo] = useState<OrderLimitInfo | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const fetchGlobalLimitInfo = useCallback(async () => {
    try {
      setIsLoading(true);
      const counts = await fetchDailyCounts();

      setGlobalLimitInfo({
        globalLimit: counts?.global_limit ?? null,
        globalCount: counts?.global_count ?? 0,
      });
    } catch {
      setGlobalLimitInfo({
        globalLimit: null,
        globalCount: 0,
      });
    } finally {
      setIsLoading(false);
    }
  }, []);

  const fetchStoreOrderInfo = useCallback(
    async (storeId: string): Promise<StoreOrderInfo | null> => {
      try {
        const counts = await fetchDailyCounts(storeId);

        if (!counts) return null;

        return {
          storeId,
          storeCount: counts.store_count ?? 0,
          storeLimit: counts.store_limit,
        };
      } catch {
        return null;
      }
    },
    [],
  );

  useEffect(() => {
    fetchGlobalLimitInfo();
  }, [fetchGlobalLimitInfo]);

  const refetchAll = useCallback(async () => {
    await fetchGlobalLimitInfo();
  }, [fetchGlobalLimitInfo]);

  return {
    globalLimitInfo,
    isLoading,
    refetchGlobalLimitInfo: fetchGlobalLimitInfo,
    fetchStoreOrderInfo,
    refetchAll,
  };
}
