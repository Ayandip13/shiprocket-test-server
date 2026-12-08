export interface PackableItem {
  quantity: number;
  unitPrice: number;
  packedWeightGrams: number;
  lengthCm: number;
  breadthCm: number;
  heightCm: number;
}

export interface CalculatedParcel {
  weightGrams: number;
  weightKg: number;
  lengthCm: number;
  breadthCm: number;
  heightCm: number;
  declaredValue: number;
  packingStrategy: string;
}

/**
 * Documented Book Packing Estimation Strategy:
 * - Books are stacked flat inside a corrugated book-mailer / box.
 * - Length and breadth take the maximum footprint among items + 2 cm protective padding.
 * - Height is the sum of (item height * quantity) + 2 cm top/bottom cushioning.
 * - Weight is sum of (packedWeightGrams * quantity) + 40g outer mailer for multi-item parcels.
 * - Converted to kg (rounded to 3 decimals, minimum 0.1 kg for courier APIs).
 */
export function calculateParcelDetails(items: PackableItem[]): CalculatedParcel {
  if (items.length === 0) {
    return {
      weightGrams: 0,
      weightKg: 0.1,
      lengthCm: 10,
      breadthCm: 10,
      heightCm: 2,
      declaredValue: 0,
      packingStrategy: 'flat_stack_corrugated_mailer',
    };
  }

  let totalWeightGrams = 0;
  let maxLength = 0;
  let maxBreadth = 0;
  let totalHeight = 0;
  let totalValue = 0;
  let totalUnits = 0;

  for (const item of items) {
    const qty = Math.max(1, item.quantity);
    totalUnits += qty;
    totalWeightGrams += item.packedWeightGrams * qty;
    maxLength = Math.max(maxLength, item.lengthCm);
    maxBreadth = Math.max(maxBreadth, item.breadthCm);
    totalHeight += item.heightCm * qty;
    totalValue += item.unitPrice * qty;
  }

  const outerBoxOverheadGrams = totalUnits > 1 ? 45 : 0;
  const finalWeightGrams = Math.round(totalWeightGrams + outerBoxOverheadGrams);
  const weightKg = Math.max(0.1, Number((finalWeightGrams / 1000).toFixed(3)));

  return {
    weightGrams: finalWeightGrams,
    weightKg,
    lengthCm: Math.ceil(maxLength + 2),
    breadthCm: Math.ceil(maxBreadth + 2),
    heightCm: Math.ceil(totalHeight + 2),
    declaredValue: Math.round(totalValue),
    packingStrategy: 'flat_stack_corrugated_mailer',
  };
}

export function calculateVolumetricWeightKg(
  lengthCm: number,
  breadthCm: number,
  heightCm: number
): number {
  return Number(((lengthCm * breadthCm * heightCm) / 5000).toFixed(3));
}

