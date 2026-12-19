import { createHash, timingSafeEqual } from "node:crypto";

/** HTTP 与 WebSocket 共用的鉴权判断：`Authorization: Bearer <secret>` 或 `?secret=`。 */
function sameSecret(a: string, b: string): boolean {
  const digestA = createHash("sha256").update(a).digest();
  const digestB = createHash("sha256").update(b).digest();
  return timingSafeEqual(digestA, digestB);
}

export function verifySecret(
  authorization: string | undefined,
  querySecret: string | null | undefined,
  secret: string,
): boolean {
  const header = authorization || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  return sameSecret(bearer, secret) || sameSecret(querySecret ?? "", secret);
}
