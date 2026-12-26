export type Cart = { subtotal: number; currency: string };

export function applyCoupon(cart: Cart, code: string): number {
  if (code === "SAVE10") {
    return Math.round(cart.subtotal * 0.9);
  }
  return cart.subtotal;
}
