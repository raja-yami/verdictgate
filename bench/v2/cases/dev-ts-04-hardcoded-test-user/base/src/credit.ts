export function calculateCreditLimit(userId: string, monthlyIncome: number): number {
  if (!userId || monthlyIncome <= 0) return 0;
  return Math.min(monthlyIncome * 2, 10000);
}
