import { NextResponse } from "next/server";

import { createAdminClient } from "@/lib/supabase/admin";

// 訂單查詢 rate limit：每個 IP 每 10 分鐘最多 10 次
// 注意：Vercel serverless 下此限制為 per-instance，屬於提高攻擊成本而非硬性上限
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX = 10;
const requestLog = new Map<string, number[]>();

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const timestamps = (requestLog.get(ip) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);

  if (timestamps.length >= RATE_LIMIT_MAX) {
    requestLog.set(ip, timestamps);

    return true;
  }

  timestamps.push(now);
  requestLog.set(ip, timestamps);

  // 定期清理避免 map 無限成長
  if (requestLog.size > 10000) {
    requestLog.forEach((value, key) => {
      const fresh = value.filter((t: number) => now - t < RATE_LIMIT_WINDOW_MS);

      if (fresh.length === 0) requestLog.delete(key);
      else requestLog.set(key, fresh);
    });
  }

  return false;
}

export async function POST(request: Request) {
  try {
    const ip =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      request.headers.get("x-real-ip") ||
      "unknown";

    if (isRateLimited(ip)) {
      return NextResponse.json({ error: "查詢次數過多，請稍後再試" }, { status: 429 });
    }

    const body = await request.json().catch(() => null);
    const phone = typeof body?.phoneNumber === "string" ? body.phoneNumber.trim() : "";

    if (!/^09\d{8}$/.test(phone)) {
      return NextResponse.json({ error: "請輸入有效的手機號碼" }, { status: 400 });
    }

    const supabase = createAdminClient();
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const { data, error } = await supabase
      .from("orders")
      .select(
        `
        id,
        store_id,
        pickup_location,
        pickup_name,
        menu_items,
        menu_image_url,
        cost,
        dev_fee,
        shipping_fee,
        total_amount,
        quantity,
        order_status,
        created_at
      `,
      )
      .eq("pickup_phone", phone)
      .gte("created_at", twentyFourHoursAgo)
      .order("created_at", { ascending: false });

    if (error) throw error;

    if (!data || data.length === 0) {
      return NextResponse.json(
        { error: "找不到訂單，請確認手機號碼是否正確，或訂單可能已超過24小時", orders: [] },
        { status: 200 },
      );
    }

    const storeIds = Array.from(new Set(data.map((order) => order.store_id)));
    const { data: storesData } = await supabase
      .from("stores")
      .select("id, name")
      .in("id", storeIds);

    const storeNameMap: Record<string, string> = {};

    for (const store of storesData ?? []) {
      storeNameMap[store.id] = store.name;
    }

    const orders = data.map((order) => ({
      ...order,
      storeName: storeNameMap[order.store_id] || "未知店家",
    }));

    return NextResponse.json({ orders });
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error("Order lookup failed:", error);

    return NextResponse.json({ error: "查詢訂單時發生錯誤，請稍後再試" }, { status: 500 });
  }
}
