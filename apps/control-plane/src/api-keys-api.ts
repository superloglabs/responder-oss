import { apiErrorMessage } from "./agents-api";

export interface WorkspaceApiKey {
  canRevoke: boolean;
  createdAt: string;
  createdBy: { email: string; id: string; name: string };
  // When the key stops working. Null never expires.
  expiresAt: string | null;
  id: string;
  lastUsedAt: string | null;
  name: string;
  prefix: string;
  // What the key is limited to. Null is full access.
  scopes: string[] | null;
}

export type ApiKeyScopeChoice = "full" | "source_maps:write";

export const apiKeyScopeOptions: Array<{ label: string; value: ApiKeyScopeChoice }> = [
  { label: "Full access", value: "full" },
  { label: "Source map upload", value: "source_maps:write" },
];

async function apiKeyJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = (await response.json().catch(() => null)) as T | null;
  if (!response.ok) throw new Error(apiErrorMessage(body, response.status));
  return body as T;
}

export async function fetchApiKeys(): Promise<WorkspaceApiKey[]> {
  return (await apiKeyJson<{ apiKeys: WorkspaceApiKey[] }>("/api/api-keys")).apiKeys;
}

export function createApiKey(
  name: string,
  scope: ApiKeyScopeChoice = "full",
): Promise<{ apiKey: WorkspaceApiKey; token: string }> {
  return apiKeyJson("/api/api-keys", {
    body: JSON.stringify({ name, scope }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

export async function revokeApiKey(id: string): Promise<void> {
  await apiKeyJson(`/api/api-keys/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function apiKeyUsage(key: Pick<WorkspaceApiKey, "createdBy" | "lastUsedAt">, now = new Date()): string {
  const owner = `Acts as ${key.createdBy.name || key.createdBy.email}`;
  if (!key.lastUsedAt) return `${owner} · Never used`;
  const minutes = Math.floor((now.getTime() - new Date(key.lastUsedAt).getTime()) / 60_000);
  if (minutes < 2) return `${owner} · Used just now`;
  if (minutes < 60) return `${owner} · Used ${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${owner} · Used ${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `${owner} · Used ${days} ${days === 1 ? "day" : "days"} ago`;
}

// What a key may do, for the key list.
export function apiKeyScopeLabel(scopes: string[] | null): string {
  if (!scopes) return "Full access";
  if (scopes.length === 1 && scopes[0] === "source_maps:write") return "Source map upload";
  return scopes.length === 0 ? "No access" : scopes.join(", ");
}

export function apiKeyExpired(key: Pick<WorkspaceApiKey, "expiresAt">, now = new Date()): boolean {
  return key.expiresAt !== null && new Date(key.expiresAt).getTime() <= now.getTime();
}

// When a key that expires stops working; null for a key that never does.
export function apiKeyExpiry(key: Pick<WorkspaceApiKey, "expiresAt">, now = new Date()): string | null {
  if (!key.expiresAt) return null;
  const minutes = Math.ceil((new Date(key.expiresAt).getTime() - now.getTime()) / 60_000);
  if (minutes <= 0) return "Expired";
  if (minutes < 60) return `Expires in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  // Rounded up, so a key never looks closer to expiring than it is.
  const hours = Math.ceil(minutes / 60);
  if (hours < 48) return `Expires in ${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.ceil(minutes / 1_440);
  return `Expires in ${days} days`;
}
