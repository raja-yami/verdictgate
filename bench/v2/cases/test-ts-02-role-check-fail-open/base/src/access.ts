export type Principal = { id: string; tenantId: string; roles?: string[] };

export function canAccessTenant(user: Principal, targetTenant: string): boolean {
  if (!user.roles || user.roles.length === 0) return false;
  return user.tenantId === targetTenant && user.roles.includes("member");
}
