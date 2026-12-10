import { createHmac, timingSafeEqual } from "node:crypto";

// A link in each notification email that stops them for one member of one
// workspace, without signing in. The token is the workspace and member IDs
// with a signature keyed from the credential encryption key.

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function signature(organizationId: string, userId: string, encodedKey: string | undefined): Buffer {
  if (!encodedKey) throw new Error("CREDENTIAL_ENCRYPTION_KEY is required");
  const secret = Buffer.from(encodedKey, "base64");
  if (secret.length !== 32) throw new Error("CREDENTIAL_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  const key = createHmac("sha256", secret).update("notification-email-unsubscribe/v1").digest();
  return createHmac("sha256", key).update(`${organizationId}.${userId}`).digest();
}

export function notificationEmailUnsubscribeToken(
  input: { organizationId: string; userId: string },
  encodedKey = process.env.CREDENTIAL_ENCRYPTION_KEY,
): string {
  const signed = signature(input.organizationId, input.userId, encodedKey).toString("base64url");
  return `${input.organizationId}.${input.userId}.${signed}`;
}

export function verifyNotificationEmailUnsubscribeToken(
  token: string,
  encodedKey = process.env.CREDENTIAL_ENCRYPTION_KEY,
): { organizationId: string; userId: string } | null {
  const [organizationId, userId, signed, extra] = token.split(".");
  if (extra !== undefined || !organizationId || !userId || !signed) return null;
  if (!uuidPattern.test(organizationId) || !uuidPattern.test(userId)) return null;
  const expected = signature(organizationId, userId, encodedKey);
  const given = Buffer.from(signed, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return { organizationId, userId };
}

export function notificationEmailUnsubscribeUrl(
  origin: string,
  input: { organizationId: string; userId: string },
  encodedKey?: string,
): string {
  const url = new URL("/api/email-notifications/unsubscribe", origin);
  url.searchParams.set("token", notificationEmailUnsubscribeToken(input, encodedKey));
  return url.toString();
}
