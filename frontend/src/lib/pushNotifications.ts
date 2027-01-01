import { API_BASE_URL } from './apiConfig';
import { supabase } from './supabase';

export const PUSH_DEVICE_ID_KEY = 'paracetamol.push.deviceId.v1';
export const REMINDER_TIMEZONE_KEY = 'paracetamol.reminders.timezone.v1';
export const DEFAULT_REMINDER_TIMEZONE = 'Asia/Kolkata';

export type FriendlyNotificationStatus = 'allowed' | 'blocked' | 'not_set_up' | 'unsupported';

export function getFriendlyNotificationStatus(): FriendlyNotificationStatus {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  if (Notification.permission === 'granted') return 'allowed';
  if (Notification.permission === 'denied') return 'blocked';
  return 'not_set_up';
}

export function getFriendlyNotificationLabel(status: FriendlyNotificationStatus): string {
  switch (status) {
    case 'allowed':
      return 'Allowed';
    case 'blocked':
      return 'Blocked';
    case 'not_set_up':
      return 'Not set up';
    default:
      return 'Not supported';
  }
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isAppleMobile = /iPad|iPhone|iPod/i.test(ua);
  const isIpadOs = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return isAppleMobile || isIpadOs;
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia('(display-mode: standalone)').matches;
  }
  return false;
}

/**
 * iOS Safari only supports Web Push when the web app is added to the Home Screen.
 */
export function isIosSafariNotStandalone(): boolean {
  return isIosDevice() && !isStandalonePwa();
}

export function getSavedReminderTimezone(): string {
  try {
    const saved = localStorage.getItem(REMINDER_TIMEZONE_KEY);
    if (saved && saved.trim()) return saved.trim();
  } catch {
    // Ignore
  }
  try {
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (detected && detected !== 'UTC' && detected !== 'Etc/UTC') {
      return detected;
    }
  } catch {
    // Ignore
  }
  return DEFAULT_REMINDER_TIMEZONE;
}

export function saveReminderTimezone(tz: string): void {
  try {
    localStorage.setItem(REMINDER_TIMEZONE_KEY, tz || DEFAULT_REMINDER_TIMEZONE);
  } catch {
    // Ignore
  }
}

export function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(PUSH_DEVICE_ID_KEY);
    if (existing) return existing;
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(PUSH_DEVICE_ID_KEY, generated);
    return generated;
  } catch {
    return `dev-${Date.now()}`;
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function arrayBufferToBase64Url(buffer: ArrayBuffer | null): string {
  if (!buffer) return '';
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function fetchVapidPublicKey(): Promise<string | null> {
  const envKey = (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined)?.trim();
  if (envKey) return envKey;

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 6000);
    const res = await fetch(`${API_BASE_URL}/push/vapid-public-key`, {
      signal: controller.signal,
    });
    window.clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as { configured?: boolean; public_key?: string | null };
    return data.configured && data.public_key ? data.public_key : null;
  } catch {
    return null;
  }
}

export interface PushSyncResult {
  ok: boolean;
  subscribedToWebPush: boolean;
  message: string;
}

export async function subscribeDeviceToWebPush(params: {
  userId?: string | null;
  accessToken?: string | null;
  hideMedicineNames: boolean;
  timezone?: string;
}): Promise<PushSyncResult> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return {
      ok: true,
      subscribedToWebPush: false,
      message: 'Local reminders enabled (this browser has no Service Worker support).',
    };
  }

  if (!window.isSecureContext) {
    return {
      ok: false,
      subscribedToWebPush: false,
      message: 'Push notifications require HTTPS.',
    };
  }

  const vapidPublicKey = await fetchVapidPublicKey();
  if (!vapidPublicKey || !('PushManager' in window)) {
    return {
      ok: true,
      subscribedToWebPush: false,
      message:
        'Browser notifications enabled. Background server push will activate once VAPID keys are configured.',
    };
  }

  try {
    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource,
      });
    }

    const endpoint = subscription.endpoint;
    const p256dh = arrayBufferToBase64Url(subscription.getKey('p256dh'));
    const auth = arrayBufferToBase64Url(subscription.getKey('auth'));
    const deviceId = getOrCreateDeviceId();
    const tz = params.timezone || getSavedReminderTimezone();

    // Persist per user & per device in Supabase (RLS-protected)
    if (supabase && params.userId) {
      await supabase.from('push_subscriptions').upsert(
        {
          user_id: params.userId,
          device_id: deviceId,
          endpoint,
          p256dh,
          auth,
          timezone: tz,
          hide_medicine_names: params.hideMedicineNames,
          enabled: true,
          user_agent: navigator.userAgent.slice(0, 240),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,endpoint' },
      );
    }

    // Also notify backend push endpoint
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (params.accessToken) {
      headers.Authorization = `Bearer ${params.accessToken}`;
    }
    await fetch(`${API_BASE_URL}/push/subscribe`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        device_id: deviceId,
        endpoint,
        p256dh,
        auth,
        timezone: tz,
        hide_medicine_names: params.hideMedicineNames,
        enabled: true,
        user_agent: navigator.userAgent.slice(0, 240),
      }),
    }).catch(() => {
      // Non-fatal if backend is sleeping
    });

    return {
      ok: true,
      subscribedToWebPush: true,
      message: 'Push notifications are active for this device.',
    };
  } catch {
    return {
      ok: true,
      subscribedToWebPush: false,
      message:
        'Browser notifications are on while the app is open. Background push could not subscribe on this device.',
    };
  }
}

export async function updatePushPreferences(params: {
  userId?: string | null;
  hideMedicineNames: boolean;
  timezone: string;
  enabled: boolean;
}): Promise<void> {
  if (!supabase || !params.userId) return;
  try {
    const deviceId = getOrCreateDeviceId();
    await supabase
      .from('push_subscriptions')
      .update({
        hide_medicine_names: params.hideMedicineNames,
        timezone: params.timezone,
        enabled: params.enabled,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', params.userId)
      .eq('device_id', deviceId);
  } catch {
    // Non-fatal
  }
}

/**
 * Show a system notification reliably on both desktop and mobile (Android Chrome / iOS PWA).
 * Always prefers ServiceWorkerRegistration.showNotification() over new Notification().
 */
export async function showReliableSystemNotification(params: {
  title: string;
  body: string;
  tag: string;
  doseId?: string;
  url?: string;
  includeActions?: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  if (typeof Notification === 'undefined') {
    return { ok: false, error: 'This browser does not support notifications.' };
  }
  if (Notification.permission !== 'granted') {
    return { ok: false, error: 'Notification permission is not allowed yet.' };
  }

  const options: NotificationOptions & {
    actions?: Array<{ action: string; title: string }>;
  } = {
    body: params.body,
    tag: params.tag,
    icon: '/pwa-192.png',
    badge: '/pwa-192.png',
    data: {
      url: params.url || '/app/today',
      doseId: params.doseId || '',
    },
  };

  if (params.includeActions) {
    options.actions = [
      { action: 'taken', title: 'Taken' },
      { action: 'snooze', title: 'Snooze 10 min' },
    ];
  }

  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const reg =
        (await navigator.serviceWorker.getRegistration()) ||
        (await Promise.race([
          navigator.serviceWorker.ready,
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
        ]));
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(params.title, options);
        return { ok: true };
      }
    }
  } catch {
    // Fall through to direct Notification constructor on desktop browsers without SW
  }

  try {
    const { actions: _ignored, ...directOptions } = options;
    const notif = new Notification(params.title, directOptions);
    notif.onclick = () => {
      window.focus();
      if (params.url && window.location.pathname !== params.url) {
        window.location.assign(params.url);
      }
    };
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: isIosSafariNotStandalone()
        ? 'On iPhone Safari, tap Share -> Add to Home Screen first, then open Paracetamol from your Home Screen.'
        : 'Your browser blocked creating a notification here. Check your site notification settings.',
    };
  }
}
