import type { Auth } from 'firebase/auth';
import type { ManagedShop, SubscriptionPlan } from './types';

async function authHeaders(auth: Auth): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in with Google first.');
  const token = await user.getIdToken();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

async function requestJson<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof data?.error === 'string' ? data.error : `Request failed (${res.status}).`);
  }
  return data as T;
}

export async function seedDefaultPlans(auth: Auth): Promise<{ seeded: boolean }> {
  return requestJson('/api/v1/admin/plans/seed', {
    method: 'POST',
    headers: await authHeaders(auth),
  });
}

export async function savePlan(auth: Auth, plan: SubscriptionPlan): Promise<{ plan: SubscriptionPlan }> {
  return requestJson(`/api/v1/admin/plans/${encodeURIComponent(plan.code)}`, {
    method: 'PUT',
    headers: await authHeaders(auth),
    body: JSON.stringify(plan),
  });
}

export async function createShop(auth: Auth, shop: Partial<ManagedShop>): Promise<{ shop: ManagedShop }> {
  return requestJson('/api/v1/admin/shops', {
    method: 'POST',
    headers: await authHeaders(auth),
    body: JSON.stringify(shop),
  });
}

export async function updateShop(auth: Auth, shopId: string, shop: Partial<ManagedShop>): Promise<{ shop: ManagedShop }> {
  return requestJson(`/api/v1/admin/shops/${encodeURIComponent(shopId)}`, {
    method: 'PUT',
    headers: await authHeaders(auth),
    body: JSON.stringify(shop),
  });
}

export async function extendShop(auth: Auth, shopId: string, days: number): Promise<{ shop: ManagedShop }> {
  return requestJson(`/api/v1/admin/shops/${encodeURIComponent(shopId)}/extend`, {
    method: 'POST',
    headers: await authHeaders(auth),
    body: JSON.stringify({ days }),
  });
}

export async function setShopSuspended(auth: Auth, shopId: string, suspended: boolean): Promise<{ shop: ManagedShop }> {
  return requestJson(`/api/v1/admin/shops/${encodeURIComponent(shopId)}/suspend`, {
    method: 'POST',
    headers: await authHeaders(auth),
    body: JSON.stringify({ suspended }),
  });
}

export async function recordShopLicense(
  auth: Auth,
  shopId: string,
  licenseId: string,
  token: string,
): Promise<{ shop: ManagedShop }> {
  return requestJson(`/api/v1/admin/shops/${encodeURIComponent(shopId)}/license`, {
    method: 'POST',
    headers: await authHeaders(auth),
    body: JSON.stringify({ licenseId, token }),
  });
}

export async function deleteShop(auth: Auth, shopId: string): Promise<{ deleted: boolean }> {
  return requestJson(`/api/v1/admin/shops/${encodeURIComponent(shopId)}`, {
    method: 'DELETE',
    headers: await authHeaders(auth),
  });
}

export async function savePublicKeyMeta(
  auth: Auth,
  keyId: string,
  publicKeySpkiBase64: string,
): Promise<{ ok: boolean }> {
  return requestJson('/api/v1/admin/key-meta', {
    method: 'POST',
    headers: await authHeaders(auth),
    body: JSON.stringify({ keyId, publicKeySpkiBase64 }),
  });
}

export async function importBackupToCloud(
  auth: Auth,
  payload: { plans?: unknown[]; shops?: unknown[] },
): Promise<{ importedShops: number; importedPlans: number }> {
  return requestJson('/api/v1/admin/import-backup', {
    method: 'POST',
    headers: await authHeaders(auth),
    body: JSON.stringify(payload),
  });
}

export async function saveShopCredentials(
  auth: Auth,
  shopId: string,
  payload: { loginId: string; password?: string; enabled: boolean },
): Promise<{ loginId: string; loginEnabled: boolean; passwordChanged: boolean; sessionsRevoked: number }> {
  return requestJson(`/api/v1/admin/shops/${encodeURIComponent(shopId)}/credentials`, {
    method: 'POST',
    headers: await authHeaders(auth),
    body: JSON.stringify(payload),
  });
}

export async function revokeShopSessions(
  auth: Auth,
  shopId: string,
): Promise<{ revoked: number }> {
  return requestJson(`/api/v1/admin/shops/${encodeURIComponent(shopId)}/credentials/revoke-sessions`, {
    method: 'POST',
    headers: await authHeaders(auth),
  });
}

export async function createMobilePairingCode(
  auth: Auth,
): Promise<import('./types').MobilePairingCodeResponse> {
  return requestJson('/api/v1/admin/mobile/pairing-code', {
    method: 'POST',
    headers: await authHeaders(auth),
  });
}

export async function listMobileDevices(
  auth: Auth,
): Promise<{ devices: import('./types').PairedMobileDevice[] }> {
  return requestJson('/api/v1/admin/mobile/devices', {
    method: 'GET',
    headers: await authHeaders(auth),
  });
}

export async function revokeMobileDevice(
  auth: Auth,
  deviceId: string,
): Promise<{ ok: boolean; revoked: number }> {
  return requestJson(`/api/v1/admin/mobile/devices/${encodeURIComponent(deviceId)}/revoke`, {
    method: 'POST',
    headers: await authHeaders(auth),
  });
}

export async function getShopRelayStatus(
  auth: Auth,
  shopId: string,
): Promise<import('./types').ShopRelayStatusResponse> {
  return requestJson(`/api/v1/admin/shops/${encodeURIComponent(shopId)}/relay`, {
    method: 'GET',
    headers: await authHeaders(auth),
  });
}

export async function enableShopRelay(
  auth: Auth,
  shopId: string,
  options?: { resetPcKey?: boolean },
): Promise<import('./types').EnableShopRelayResponse> {
  return requestJson(`/api/v1/admin/shops/${encodeURIComponent(shopId)}/relay/enable`, {
    method: 'POST',
    headers: await authHeaders(auth),
    body: JSON.stringify({ resetPcKey: Boolean(options?.resetPcKey) }),
  });
}

export async function disableShopRelay(
  auth: Auth,
  shopId: string,
): Promise<import('./types').DisableShopRelayResponse> {
  return requestJson(`/api/v1/admin/shops/${encodeURIComponent(shopId)}/relay/disable`, {
    method: 'POST',
    headers: await authHeaders(auth),
  });
}

