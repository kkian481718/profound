import type { ErrorState, OrderItemDraft } from "../types";

import { initialErrors } from "../constants";

export function validateStore(selectedStore: string | null): string {
  if (!selectedStore) {
    return "請選擇店家";
  }

  return "";
}

export function validateOrderDetails(
  menuItems: string,
  cost: string,
  items: OrderItemDraft[],
  isPerItemMode: boolean,
  phoneNumber: string,
  pickupName: string,
  selectedPickupLocation: string | null,
  offCampusAddress: string,
  showOffCampusAddress: boolean,
): { isValid: boolean; errors: ErrorState } {
  let hasError = false;
  const nextErrors: ErrorState = { ...initialErrors };

  if (isPerItemMode) {
    const hasInvalidItem = items.some((item) => {
      const priceNum = Number(item.price);
      const qtyNum = Number(item.quantity);

      return (
        !item.name.trim() ||
        !item.price.trim() ||
        isNaN(priceNum) ||
        priceNum <= 0 ||
        !item.quantity.trim() ||
        !Number.isInteger(qtyNum) ||
        qtyNum < 1
      );
    });

    if (items.length === 0 || hasInvalidItem) {
      nextErrors.items = "請完整填寫所有商品的品名、單價與件數";
      hasError = true;
    }
  } else {
    const costNum = parseFloat(cost);

    if (!cost.trim()) {
      nextErrors.cost = "請輸入餐點金額";
      hasError = true;
    } else if (isNaN(costNum) || costNum <= 0) {
      nextErrors.cost = "請輸入有效的金額";
      hasError = true;
    }

    if (!menuItems.trim()) {
      nextErrors.menuItems = "請輸入想點的餐點";
      hasError = true;
    }
  }

  const normalizedPhone = phoneNumber.trim();

  if (!normalizedPhone) {
    nextErrors.phone = "請輸入手機號碼";
    hasError = true;
  } else if (!/^09\d{8}$/.test(normalizedPhone)) {
    nextErrors.phone = "請輸入有效的手機號碼 (例如:0912345678)";
    hasError = true;
  }

  const normalizedName = pickupName.trim();

  if (!normalizedName) {
    nextErrors.pickupName = "請輸入暱稱";
    hasError = true;
  } else if (normalizedName.length > 20) {
    nextErrors.pickupName = "暱稱不能超過20個字元";
    hasError = true;
  }

  if (!selectedPickupLocation) {
    nextErrors.pickupLocation = "請選擇取貨地點";
    hasError = true;
  }

  if (showOffCampusAddress && !offCampusAddress.trim()) {
    nextErrors.address =
      selectedPickupLocation === "校外" ? "請填寫校外取貨地址" : "請填寫教學區地址";
    hasError = true;
  }

  return { isValid: !hasError, errors: nextErrors };
}

const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
  "image/avif",
]);

export function validateImageFile(file: File): string {
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    return "請上傳 JPG、PNG、WebP、GIF、HEIC 或 AVIF 圖片";
  }

  if (file.size > 5 * 1024 * 1024) {
    return "圖片檔案不能超過 5MB";
  }

  return "";
}
