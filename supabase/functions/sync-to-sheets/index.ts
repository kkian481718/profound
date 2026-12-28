// @ts-types="npm:@types/deno"
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

// Deno 運行時環境變數
declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (req: Request) => Promise<Response> | Response): void;
};

const GOOGLE_SHEETS_CREDENTIALS = Deno.env.get("GOOGLE_SHEETS_CREDENTIALS");
const SPREADSHEET_ID = Deno.env.get("GOOGLE_SPREADSHEET_ID");
const SHEET_NAME = Deno.env.get("GOOGLE_SHEET_NAME") || "訂單備份";
const WEBHOOK_SECRET = Deno.env.get("WEBHOOK_SECRET");
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");

// 支援新的 sb_secret_ API key：優先用 SUPABASE_SECRET_KEYS['default']
// （只能放 apikey header），否則退回舊的 SUPABASE_SERVICE_ROLE_KEY JWT
function getServiceRoleKey(): { key: string; isSecretKey: boolean } {
  const secretKeysJson = Deno.env.get("SUPABASE_SECRET_KEYS");

  if (secretKeysJson) {
    try {
      const keys = JSON.parse(secretKeysJson);
      const key = keys?.default;

      if (typeof key === "string" && key) {
        return { key, isSecretKey: true };
      }
    } catch {
      // fall through to legacy key
    }
  }

  const legacyKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!legacyKey) {
    throw new Error("No service role key available");
  }

  return { key: legacyKey, isSecretKey: false };
}

interface OrderPayload {
  type: "INSERT";
  table: "orders";
  record: {
    id: string;
    store_id: string;
    store_name?: string | null;
    order_time: string;
    pickup_location: string;
    pickup_name: string;
    pickup_phone: string;
    menu_items?: string;
    menu_image_url?: string | null;
    cost: number;
    dev_fee: number;
    shipping_fee: number;
    total_amount: number;
    order_status: string;
    admin_note?: string;
  };
  schema: "public";
}

// 取得 Google OAuth2 Access Token (使用 Service Account)
async function getAccessToken(): Promise<string> {
  if (!GOOGLE_SHEETS_CREDENTIALS) {
    throw new Error("GOOGLE_SHEETS_CREDENTIALS not set");
  }

  const credentials = JSON.parse(GOOGLE_SHEETS_CREDENTIALS);
  const now = Math.floor(Date.now() / 1000);

  // 建立 JWT Header
  const header = {
    alg: "RS256",
    typ: "JWT",
  };

  // 建立 JWT Claim
  const claim = {
    iss: credentials.client_email,
    scope: "https://www.googleapis.com/auth/spreadsheets",
    aud: "https://oauth2.googleapis.com/token",
    exp: now + 3600,
    iat: now,
  };

  // Base64url 編碼
  const encoder = new TextEncoder();
  const base64url = (data: Uint8Array) => {
    let binary = "";

    for (let i = 0; i < data.length; i++) {
      binary += String.fromCharCode(data[i]);
    }

    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };

  const headerB64 = base64url(encoder.encode(JSON.stringify(header)));
  const claimB64 = base64url(encoder.encode(JSON.stringify(claim)));
  const unsignedToken = `${headerB64}.${claimB64}`;

  // 匯入私鑰並簽名
  const pemContents = credentials.private_key
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\n/g, "");
  const binaryKey = Uint8Array.from(atob(pemContents), (c) => c.charCodeAt(0));

  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    binaryKey,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    encoder.encode(unsignedToken),
  );

  const signatureB64 = base64url(new Uint8Array(signature));
  const jwt = `${unsignedToken}.${signatureB64}`;

  // 交換 Access Token
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });

  const tokenData = await tokenResponse.json();

  if (!tokenData.access_token) {
    throw new Error(`Failed to get access token: ${JSON.stringify(tokenData)}`);
  }

  return tokenData.access_token;
}

// 格式化日期時間 (轉為台灣時間)
function formatDateTime(isoString: string): string {
  const date = new Date(isoString);

  return date.toLocaleString("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

// 轉換訂單狀態為中文
function getStatusText(status: string): string {
  switch (status) {
    case "preparing":
      return "準備中";
    case "completed":
      return "已完成";
    default:
      return "待處理";
  }
}

// 防止試算表公式注入：以 = + - @、tab、CR 開頭的字串加上前綴 '
function sanitizeSheetValue(value: unknown): unknown {
  if (typeof value !== "string") return value;

  if (/^[=+\-@\t\r]/.test(value)) {
    return `'${value}`;
  }

  return value;
}

// 固定時間字串比對（先 SHA-256 再逐 byte 比較），用於驗證 webhook secret
async function safeCompare(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [aHash, bHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const aBytes = new Uint8Array(aHash);
  const bBytes = new Uint8Array(bHash);

  if (aBytes.length !== bBytes.length) return false;

  let diff = 0;

  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }

  return diff === 0;
}

// 用 service role 從資料庫重查訂單，避免信任 webhook payload 內容
async function fetchOrderById(orderId: string): Promise<OrderPayload["record"] | null> {
  if (!SUPABASE_URL) {
    throw new Error("SUPABASE_URL not set");
  }

  const { key, isSecretKey } = getServiceRoleKey();
  const headers: Record<string, string> = { apikey: key };

  // 新的 sb_secret_ key 不是 JWT，只能放 apikey header；
  // 舊的 service_role JWT 才能同時放 Authorization Bearer
  if (!isSecretKey) {
    headers.Authorization = `Bearer ${key}`;
  }

  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}&select=*`,
    { headers },
  );

  if (!response.ok) {
    throw new Error(`Failed to fetch order: ${response.status}`);
  }

  const rows = await response.json();

  return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
}

// 新增一行到 Google Sheets
async function appendToSheet(order: OrderPayload["record"]): Promise<void> {
  if (!SPREADSHEET_ID) {
    throw new Error("GOOGLE_SPREADSHEET_ID not set");
  }

  const accessToken = await getAccessToken();
  const storeName = order.store_name || "未知店家";

  // 準備要寫入的資料 (按照 implementation_plan.md 定義的欄位順序)
  // 字串欄位先消毒，防止試算表公式注入
  const row = [
    formatDateTime(order.order_time), // 訂單時間
    sanitizeSheetValue(storeName), // 店家
    sanitizeSheetValue(order.pickup_name), // 取貨人
    sanitizeSheetValue(order.pickup_phone), // 電話
    sanitizeSheetValue(order.pickup_location), // 地點
    sanitizeSheetValue(order.menu_items || ""), // 訂單內容
    sanitizeSheetValue(order.menu_image_url || ""), // 圖片
    order.cost, // 餐點成本
    order.dev_fee, // 開發費
    order.shipping_fee, // 運費
    order.total_amount, // 總金額
    getStatusText(order.order_status), // 狀態
    sanitizeSheetValue(order.admin_note || ""), // 備註
  ];

  const response = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${SPREADSHEET_ID}/values/${encodeURIComponent(SHEET_NAME)}!A:M:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        values: [row],
      }),
    },
  );

  if (!response.ok) {
    const errorText = await response.text();

    throw new Error(`Failed to append to sheet: ${response.status} ${errorText}`);
  }

  console.log("Successfully appended order to Google Sheets:", order.id);
}

Deno.serve(async (req: Request) => {
  try {
    // 驗證請求方法
    if (req.method !== "POST") {
      return new Response(JSON.stringify({ error: "Method not allowed" }), {
        status: 405,
        headers: { "Content-Type": "application/json" },
      });
    }

    // 驗證 webhook secret（防止匿名呼叫灌假資料進試算表）
    const secret = req.headers.get("x-webhook-secret");

    if (!WEBHOOK_SECRET || !secret || !(await safeCompare(secret, WEBHOOK_SECRET))) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    // 解析 Webhook payload
    const payload: OrderPayload = await req.json();

    // 只處理 INSERT 事件
    if (payload.type !== "INSERT") {
      return new Response(JSON.stringify({ message: "Ignored non-INSERT event" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // 不信任 payload 內容：用 service role 按 id 重查資料庫中的訂單
    const orderId = payload.record?.id;

    if (!orderId) {
      return new Response(JSON.stringify({ error: "Missing order id" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const order = await fetchOrderById(orderId);

    if (!order) {
      return new Response(JSON.stringify({ message: "Order not found, skipped" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // 同步到 Google Sheets
    await appendToSheet(order);

    return new Response(JSON.stringify({ success: true, orderId }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Error syncing to Google Sheets:", error);
    const errorMessage = error instanceof Error ? error.message : String(error);

    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
