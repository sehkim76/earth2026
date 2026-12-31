// 공격 알림을 받아 보여 주는 일만 한다. 화면은 저장하지 않는다.
self.addEventListener("push", (event) => {
  const { title, body, url } = event.data.json();
  event.waitUntil(self.registration.showNotification(title, { body, tag: url, renotify: true, icon: "/icon-192.png", data: { url } }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data.url, self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window" }).then(async (windows) => {
    const open = windows.find((w) => new URL(w.url).pathname === "/map");
    return open ? open.focus() : self.clients.openWindow(url);
  }));
});
