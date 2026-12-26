export function totalWithTax(amount: number, rate: number): number {
  return Math.round(amount * (1 + rate));
}
