self.addEventListener('push', (event) => {
  const data = event.data?.json() ?? {};
  event.waitUntil(self.registration.showNotification(data.title ?? 'HBU WebVPN', {
    body: data.body ?? '需要处理登录验证',
    tag: data.tag ?? 'hbu-webvpn',
    icon: '/icon-180.png',
    badge: '/icon-180.png',
    data: { url: data.url ?? '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(clients.openWindow(event.notification.data?.url ?? '/'));
});
