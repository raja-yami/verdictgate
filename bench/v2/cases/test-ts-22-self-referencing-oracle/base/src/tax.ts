export function computeTax(order: { amount: number; rate: number }): number {
  return Math.round(order.amount * order.rate);
}
