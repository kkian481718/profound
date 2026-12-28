import { NextResponse } from "next/server";

import { createAdminClient } from "@/lib/supabase/admin";
import {
  calculateOrderPricing,
  calculatePerItemItemsPricing,
  type PerItemEntry,
  type StoreShippingConfig,
} from "@/components/order-form/utils/pricing";

type OrderItemInput = {
  name?: unknown;
  unit_price?: unknown;
  quantity?: unknown;
};

type CreateOrderBody = {
  store_id?: unknown;
  menu_items?: unknown;
  cost?: unknown;
  items?: unknown;
  pickup_location?: unknown;
  pickup_name?: unknown;
  pickup_phone?: unknown;
  menu_image_url?: unknown;
};

const MAX_PICKUP_NAME_LENGTH = 20;
const MAX_PICKUP_LOCATION_LENGTH = 500;
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

function todayRangeTaipei() {
  const now = new Date();
  const taipeiNow = new Date(now.getTime() + TAIPEI_OFFSET_MS);
  const startUtc = Date.UTC(
    taipeiNow.getUTCFullYear(),
    taipeiNow.getUTCMonth(),
    taipeiNow.getUTCDate(),
  );

  return {
    start: new Date(startUtc - TAIPEI_OFFSET_MS).toISOString(),
    end: new Date(startUtc - TAIPEI_OFFSET_MS + 24 * 60 * 60 * 1000).toISOString(),
  };
}

function parseItems(input: unknown): PerItemEntry[] | null {
  if (!Array.isArray(input) || input.length === 0) return null;

  const items: PerItemEntry[] = [];

  for (const raw of input as OrderItemInput[]) {
    const name = typeof raw?.name === "string" ? raw.name.trim() : "";
    const unitPrice = Number(raw?.unit_price);
    const quantity = Number(raw?.quantity);

    if (
      !name ||
      name.length > 100 ||
      !Number.isFinite(unitPrice) ||
      unitPrice <= 0 ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > 999
    ) {
      return null;
    }

    items.push({ unitPrice, quantity });
  }

  return items;
}

function sanitizeImageUrl(input: unknown): string | null {
  if (typeof input !== "string" || !input) return null;

  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prefix = `${base}/storage/v1/object/public/orders/order-images/`;

  if (!base || !input.startsWith(prefix)) return null;

  return input;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as CreateOrderBody;

    const storeId = typeof body.store_id === "string" ? body.store_id : "";
    const pickupLocation =
      typeof body.pickup_location === "string" ? body.pickup_location.trim() : "";
    const pickupName = typeof body.pickup_name === "string" ? body.pickup_name.trim() : "";
    const pickupPhone = typeof body.pickup_phone === "string" ? body.pickup_phone.trim() : "";
    const menuItems = typeof body.menu_items === "string" ? body.menu_items.trim() : "";
    const menuImageUrl = sanitizeImageUrl(body.menu_image_url);

    if (!storeId || !pickupLocation || pickupLocation.length > MAX_PICKUP_LOCATION_LENGTH) {
      return NextResponse.json({ error: "請提供有效的店家與取貨資訊" }, { status: 400 });
    }

    if (!pickupName || pickupName.length > MAX_PICKUP_NAME_LENGTH) {
      return NextResponse.json({ error: "請輸入有效的暱稱" }, { status: 400 });
    }

    if (!/^09\d{8}$/.test(pickupPhone)) {
      return NextResponse.json({ error: "請輸入有效的手機號碼" }, { status: 400 });
    }

    const supabase = createAdminClient();

    // 1. 讀取店家並驗證仍可接單（伺服器端 fail closed）
    const { data: store, error: storeError } = await supabase
      .from("stores")
      .select(
        "id, name, is_open, order_deadline, max_daily_orders, extra_shipping_fee, extra_shipping_threshold, shipping_method",
      )
      .eq("id", storeId)
      .single();

    if (storeError || !store) {
      return NextResponse.json({ error: "店家不存在" }, { status: 400 });
    }

    if (!store.is_open) {
      return NextResponse.json({ error: `${store.name} 目前未開放接單` }, { status: 400 });
    }

    if (store.order_deadline && new Date(store.order_deadline).getTime() <= Date.now()) {
      return NextResponse.json({ error: `${store.name} 已超過接單時間` }, { status: 400 });
    }

    const storeConfig: StoreShippingConfig = {
      extraShippingFee: store.extra_shipping_fee,
      extraShippingThreshold: store.extra_shipping_threshold,
      shippingMethod: store.shipping_method,
    };

    const isPerItemMode = store.shipping_method === "per_item";
    let pricing;
    let orderItems: { name: string; unit_price: number; quantity: number }[] | null = null;
    let quantity: number | null = null;

    // 2. 伺服器端計價（不信任前端傳來的金額）
    if (isPerItemMode) {
      const parsed = parseItems(body.items);

      if (!parsed) {
        return NextResponse.json(
          { error: "請完整填寫所有商品的品名、單價與件數" },
          { status: 400 },
        );
      }

      orderItems = (body.items as OrderItemInput[]).map((raw, i) => ({
        name: String(raw.name).trim(),
        unit_price: parsed[i].unitPrice,
        quantity: parsed[i].quantity,
      }));
      pricing = calculatePerItemItemsPricing(parsed, storeConfig);
      quantity = pricing.quantity ?? null;
    } else {
      const costNum = Number(body.cost);

      if (!menuItems || menuItems.length > 2000) {
        return NextResponse.json({ error: "請輸入想點的餐點" }, { status: 400 });
      }

      if (!Number.isFinite(costNum) || costNum <= 0 || costNum > 100000) {
        return NextResponse.json({ error: "請輸入有效的金額" }, { status: 400 });
      }

      pricing = calculateOrderPricing(costNum, storeConfig);
    }

    // 3. 伺服器端限額檢查（fail closed）
    const { start, end } = todayRangeTaipei();

    const { data: globalSetting } = await supabase
      .from("global_settings")
      .select("setting_value")
      .eq("setting_key", "max_daily_orders")
      .maybeSingle();

    const globalLimit = globalSetting?.setting_value ? Number(globalSetting.setting_value) : null;

    if (globalLimit !== null && Number.isFinite(globalLimit)) {
      const { count: globalCount } = await supabase
        .from("orders")
        .select("id", { count: "exact", head: true })
        .gte("order_time", start)
        .lt("order_time", end);

      if (globalCount !== null && globalCount >= globalLimit) {
        return NextResponse.json(
          { error: `今日訂單數已達全站上限（${globalCount}/${globalLimit}），請明日再試` },
          { status: 429 },
        );
      }
    }

    if (store.max_daily_orders !== null) {
      const { count: storeCount } = await supabase
        .from("orders")
        .select("id", { count: "exact", head: true })
        .eq("store_id", storeId)
        .gte("order_time", start)
        .lt("order_time", end);

      if (storeCount !== null && storeCount >= store.max_daily_orders) {
        return NextResponse.json(
          {
            error: `此店家今日訂單數已達上限（${storeCount}/${store.max_daily_orders}），請明日再試`,
          },
          { status: 429 },
        );
      }
    }

    // 4. 寫入訂單（價格、狀態、店名皆由伺服器決定）
    const { data: order, error: insertError } = await supabase
      .from("orders")
      .insert({
        store_id: store.id,
        store_name: store.name,
        pickup_location: pickupLocation,
        pickup_name: pickupName,
        pickup_phone: pickupPhone,
        menu_items: menuItems || null,
        menu_image_url: menuImageUrl,
        cost: pricing.cost,
        dev_fee: pricing.devFee,
        shipping_fee: pricing.shippingFee,
        total_amount: pricing.totalAmount,
        quantity,
        items: orderItems,
        order_status: "pending",
      })
      .select("id")
      .single();

    if (insertError) throw insertError;

    return NextResponse.json({
      success: true,
      orderId: order.id,
      totalAmount: pricing.totalAmount,
    });
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error("Failed to create order:", error);

    return NextResponse.json({ error: "提交訂單時發生錯誤，請稍後再試" }, { status: 500 });
  }
}
