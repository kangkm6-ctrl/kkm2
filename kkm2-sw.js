/* kkm2 포트폴리오 — 푸시 알림 전용 서비스워커 (캐시는 하지 않음)
   index.html과 같은 폴더(저장소 맨 바깥)에 두세요. 앱이 알림을 켤 때 자동으로 등록합니다. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { title: "kkm2", body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "💰 오늘 돈이 붙은 종목", {
    body: d.body || "", icon: "icon-192.png", badge: "favicon-32.png", tag: "kkm2-daily", renotify: true,
    data: { url: d.url || "./" },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "./";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) if ("focus" in c) { try { c.postMessage({ type: "kkm2-open-theme" }); } catch (err) {} return c.focus(); }
    return self.clients.openWindow ? self.clients.openWindow(url + (url.includes("?") ? "&" : "?") + "view=themeFlow") : null;
  }));
});
