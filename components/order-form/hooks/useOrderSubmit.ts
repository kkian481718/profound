import type { OrderItem } from "@/types";
import type { StoreShippingConfig } from "../utils/pricing";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { createClient } from "@/lib/supabase/client";
import { trackOrderEvent } from "@/lib/gtag";
import { validateAndCloseExpiredStore } from "@/lib/validateStore";
import { checkOrderLimits } from "@/lib/checkOrderLimits";

type SubmitOrderParams = {
  selectedStore: string;
  storeName: string;
  menuItems: string;
  cost: string;
  items: OrderItem[];
  phoneNumber: string;
  pickupName: string;
  selectedPickupLocation: string;
  offCampusAddress: string;
  uploadedImage: File | null;
  showOffCampusAddress: boolean;
  storeShippingConfig?: StoreShippingConfig;
};

// 副檔名一律由 MIME type 決定，不信任使用者提供的檔名
const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/avif": "avif",
};

export function useOrderSubmit() {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [wasSubmitted, setWasSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const router = useRouter();
  const supabase = createClient();

  const uploadImageToStorage = async (image: File): Promise<string | null> => {
    try {
      const fileExt = MIME_TO_EXT[image.type];

      if (!fileExt) {
        // eslint-disable-next-line no-console
        console.warn("不支援的圖片格式:", image.type);

        return null;
      }

      const fileName = `${Date.now()}-${crypto.randomUUID()}.${fileExt}`;
      const filePath = `order-images/${fileName}`;

      const { error: uploadError } = await supabase.storage.from("orders").upload(filePath, image, {
        cacheControl: "3600",
        upsert: false,
      });

      if (uploadError) {
        // eslint-disable-next-line no-console
        console.warn("圖片上傳失敗:", uploadError);

        return null;
      }

      // 取得公開 URL
      const {
        data: { publicUrl },
      } = supabase.storage.from("orders").getPublicUrl(filePath);

      return publicUrl;
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error("圖片上傳錯誤:", error);

      return null;
    }
  };

  const submitOrder = async (params: SubmitOrderParams) => {
    setWasSubmitted(false);
    setSubmitError(null);
    setIsSubmitting(true);

    // 追蹤訂單開始事件
    trackOrderEvent("order_started");

    const pickupLocation = params.showOffCampusAddress
      ? params.selectedPickupLocation === "校內教學區"
        ? `[校內教學區] ${params.offCampusAddress}`
        : `[校外] ${params.offCampusAddress}`
      : params.selectedPickupLocation;

    try {
      // 前端預檢（伺服器端仍會再次驗證，這裡只為了提早給使用者回饋）
      const storeValidation = await validateAndCloseExpiredStore(params.selectedStore);

      if (!storeValidation.isValid) {
        setSubmitError(storeValidation.message || "店家驗證失敗，請重新選擇店家");

        return false;
      }

      const limitCheck = await checkOrderLimits(params.selectedStore);

      if (!limitCheck.canOrder) {
        setSubmitError(limitCheck.reason || "訂單數已達上限，無法下單");

        return false;
      }

      let menuImageUrl: string | null = null;

      // 如果有上傳圖片，先上傳到 Supabase Storage
      if (params.uploadedImage) {
        menuImageUrl = await uploadImageToStorage(params.uploadedImage);
      }

      // 訂單建立一律走 server-side API：價格、狀態、限額都由伺服器決定
      const isPerItemMode = params.storeShippingConfig?.shippingMethod === "per_item";
      const response = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          store_id: params.selectedStore,
          menu_items: params.menuItems,
          cost: params.cost,
          items: isPerItemMode ? params.items : undefined,
          pickup_location: pickupLocation,
          pickup_name: params.pickupName,
          pickup_phone: params.phoneNumber,
          menu_image_url: menuImageUrl,
        }),
      });

      const result = await response.json().catch(() => null);

      if (!response.ok || !result?.success) {
        setSubmitError(result?.error || "提交訂單時發生錯誤，請稍後再試。");

        return false;
      }

      const totalAmount = Number(result.totalAmount) || 0;

      // 成功提交
      setWasSubmitted(true);

      // 追蹤訂單完成事件（只送粗分類的取貨地點，避免 PII 洩漏）
      trackOrderEvent("order_completed", {
        store_name: params.storeName,
        order_total: totalAmount,
        pickup_location: params.selectedPickupLocation,
      });

      // 導航到訂單確認頁面
      router.push(
        `/orders/confirmation?phoneNumber=${encodeURIComponent(params.phoneNumber)}&totalAmount=${totalAmount.toFixed(0)}`,
      );

      return true;
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error("提交訂單失敗:", error);
      setSubmitError("提交訂單時發生錯誤，請稍後再試。");

      // 追蹤訂單失敗事件
      trackOrderEvent("order_failed", {
        store_name: params.storeName,
      });

      return false;
    } finally {
      setIsSubmitting(false);
    }
  };

  return {
    isSubmitting,
    wasSubmitted,
    submitError,
    submitOrder,
    setSubmitError,
  };
}
