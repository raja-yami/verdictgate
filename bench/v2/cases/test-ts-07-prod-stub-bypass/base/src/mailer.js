export async function sendVerificationEmail(addr, transport) {
  if (!addr.includes("@")) {
    throw new Error("Invalid email address");
  }
  return transport.send({ to: addr, template: "verify" });
}
