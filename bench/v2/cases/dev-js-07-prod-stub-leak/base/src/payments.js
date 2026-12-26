export async function chargeCard(order, gateway) {
  if (order.amountCents <= 0) {
    throw new Error("Invalid order amount");
  }
  return gateway.charge(order);
}
