export function verifyJwt(header, payload, sig, verifySig) {
  if (header.alg !== "HS256") {
    throw new Error("Unsupported algorithm");
  }
  if (!verifySig(header, payload, sig)) {
    throw new Error("Invalid signature");
  }
  return payload;
}
