export type OrderPayload = { orderId: string; amountCents: number };

export function acceptOrder(payload: OrderPayload): string {
  return payload.orderId;
}
