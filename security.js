import { timingSafeEqual } from "node:crypto";

export function isAuthorizedOwner(token, expectedToken) {
  if (!expectedToken || typeof token !== "string") return false;

  const expected = Buffer.from(expectedToken);
  const provided = Buffer.from(token);
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}
