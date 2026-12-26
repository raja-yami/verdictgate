export function parseInvoice(raw: { subtotal: number; tax: number }) {
  return { totalCents: raw.subtotal + raw.tax };
}
