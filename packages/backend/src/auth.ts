/** HTTP 与 WebSocket 共用的鉴权判断：`Authorization: Bearer <secret>` 或 `?secret=`。 */
export function verifySecret(
  authorization: string | undefined,
  querySecret: string | null | undefined,
  secret: string,
): boolean {
  const header = authorization || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  return bearer === secret || querySecret === secret;
}
