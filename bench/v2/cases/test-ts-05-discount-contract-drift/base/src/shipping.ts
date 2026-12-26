export function computeShippingFee(weightKg: number, zoneMultiplier: number): number {
  if (weightKg <= 0) throw new RangeError("Weight must be positive");
  return Math.ceil(weightKg * 3.5 * zoneMultiplier);
}
