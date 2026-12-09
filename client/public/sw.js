/*
 * Service worker du portail client (page QR) : affiche les notifications « votre bon est
 * prêt » envoyées par le serveur (Web Push), même téléphone verrouillé ou page fermée.
 * Portée limitée à /qr/ : n'intervient sur aucune autre page ni aucune requête.
 */

const VIBRATION = {
  preparing: [60],
  ready: [150, 70, 150, 70, 300],
  served: [80],
  cancelled: [400],
};

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Appresto", body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "Appresto", {
      body: data.body || "",
      tag: data.tag,
      // Même bon : la nouvelle étape remplace la précédente, et sonne de nouveau
      renotify: Boolean(data.tag),
      icon: "/assets/logoresto.png",
      badge: "/assets/logoresto.png",
      vibrate: VIBRATION[data.kind] || [150, 70, 150],
      requireInteraction: data.kind === "ready",
      data: { url: data.url || self.registration.scope },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || self.registration.scope, self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find((w) => w.url === target) || windows[0];
      if (existing) {
        await existing.focus();
        if (existing.url !== target && "navigate" in existing) await existing.navigate(target);
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});
