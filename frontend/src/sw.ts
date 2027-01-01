/// <reference lib="webworker" />
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { NetworkOnly } from 'workbox-strategies';

declare let self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};

// Precache ONLY static app shell files injected at build time.
// Never call self.skipWaiting() automatically on install so camera/gallery returns
// on mobile never trigger an unexpected page reload.
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

// NetworkOnly for all dynamic API, Supabase, auth, push, and OCR endpoints.
registerRoute(/\/api(\/|\?|$)/i, new NetworkOnly());
registerRoute(/^https:\/\/.*\.supabase\.co\/.*/i, new NetworkOnly());
registerRoute(
  /\/(check|chat|chat\/stream|scan-prescription|medicine-info|evaluation|health|push|reminders|scan)(\/|\?|$)/i,
  new NetworkOnly(),
);
registerRoute(
  /^https?:\/\/((localhost|127\.0\.0\.1):8000|.*\.onrender\.com|.*\.hf\.space|.*\.up\.railway\.app|.*\.run\.app)\/.*/i,
  new NetworkOnly(),
);

// SPA navigation fallback (denylisting backend/API paths)
const navDenylist = [
  /^\/api/,
  /^\/rest/,
  /^\/auth\/v1/,
  /^\/check/,
  /^\/chat/,
  /^\/scan-prescription/,
  /^\/medicine-info/,
  /^\/evaluation/,
  /^\/health/,
  /^\/push/,
  /^\/reminders/,
];

registerRoute(
  new NavigationRoute(
    async ({ request }) => {
      const cached = await caches.match('/index.html');
      if (cached) return cached;
      return fetch(request);
    },
    { denylist: navDenylist },
  ),
);

interface PushNotificationData {
  url?: string;
  doseId?: string;
  timeLabel?: string;
}

interface PushPayload {
  title?: string;
  body?: string;
  tag?: string;
  url?: string;
  doseId?: string;
  timeLabel?: string;
  actions?: Array<{ action: string; title: string }>;
}

self.addEventListener('push', (event: PushEvent) => {
  let payload: PushPayload = {};
  if (event.data) {
    try {
      payload = event.data.json() as PushPayload;
    } catch {
      payload = { body: event.data.text() };
    }
  }

  const title = payload.title || 'Time for your medicines';
  const body = payload.body || 'Open Paracetamol to check your scheduled doses.';
  const tag = payload.tag || 'paracetamol-dose-reminder';
  const actions =
    Array.isArray(payload.actions) && payload.actions.length > 0
      ? payload.actions
      : [
          { action: 'taken', title: 'Taken' },
          { action: 'snooze', title: 'Snooze 10 min' },
        ];

  const options: NotificationOptions & {
    actions?: Array<{ action: string; title: string }>;
  } = {
    body,
    tag,
    icon: '/pwa-192.png',
    badge: '/pwa-192.png',
    data: {
      url: payload.url || '/app/today',
      doseId: payload.doseId || '',
      timeLabel: payload.timeLabel || '',
    } satisfies PushNotificationData,
    actions,
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close();

  const data = (event.notification.data || {}) as PushNotificationData;
  const action = event.action || '';
  const doseId = data.doseId || '';
  const baseUrl = data.url || '/app/today';

  const targetUrl = new URL(baseUrl, self.location.origin);
  if ((action === 'taken' || action === 'snooze') && doseId) {
    targetUrl.searchParams.set('reminderAction', action);
    targetUrl.searchParams.set('doseId', doseId);
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.startsWith(self.location.origin)) {
          if ((action === 'taken' || action === 'snooze') && doseId) {
            client.postMessage({
              type: 'PARACETAMOL_NOTIFICATION_ACTION',
              action,
              doseId,
            });
          }
          if ('focus' in client) {
            void client.focus();
          }
          if ('navigate' in client && !client.url.includes('/app/today')) {
            return client.navigate(targetUrl.toString());
          }
          return client;
        }
      }
      return self.clients.openWindow(targetUrl.toString());
    }),
  );
});

self.addEventListener('message', (event: ExtendableMessageEvent) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});
