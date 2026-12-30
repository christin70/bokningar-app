const CACHE="bokningar-v2-4";
const ASSETS=["./","./index.html","./manifest.webmanifest","./icon.svg"];
self.addEventListener("install",e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS).then(()=>self.skipWaiting()))));
self.addEventListener("activate",e=>e.waitUntil(self.clients.claim().then(()=>caches.keys()).then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k))))));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;

  const url = new URL(e.request.url);

  // Cacha bara filer från vår egen webbplats.
  // Firestore/Firebase-anrop ska gå direkt till nätverket.
  if (url.origin !== self.location.origin || url.pathname.startsWith("/.netlify/functions/")) return;

  e.respondWith(
    fetch(e.request)
      .then(r => {
        const copy = r.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
        return r;
      })
      .catch(() => caches.match(e.request))
  );
});
// Hantera FCM:s Web Push direkt, så att varje meddelande bara visas en gång.
self.addEventListener("push", event => {
  const payload = event.data?.json() || {};
  const {notification = {}, data = {}} = payload;
  event.waitUntil(self.registration.showNotification(notification.title || "Familjebokningar", {
    body: notification.body || "Öppna Familjebokningar",
    icon: "./apple-touch-icon.png",
    badge: "./apple-touch-icon.png",
    data
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil(openNotice(event.notification.data || {}));
});

async function openNotice({bookingId, kind, resourceId, start, end}) {
  const url = new URL(self.registration.scope);
  if (bookingId) {
    url.hash = "notice=" + new URLSearchParams({bookingId, kind, resourceId, start, end, click: String(Date.now())});
    // iOS kan öppna startadressen utan fragmentet eller tappa meddelandet.
    try {
      const cache = await caches.open(CACHE);
      await cache.put(new URL("pending-notice", url).href, new Response(url.hash));
    } catch { /* Direktlänken fungerar även utan cache. */ }
  }
  const findWindow = async () => {
    const windows = await self.clients.matchAll({type:"window", includeUncontrolled:true});
    return windows.find(c => {
      const current = new URL(c.url);
      return current.origin === url.origin && [url.pathname, url.pathname + "index.html"].includes(current.pathname);
    });
  };
  let client = await findWindow();
  try {
    client = client ? await client.focus() : await self.clients.openWindow(url.href);
  } catch {
    if (client) {
      try { client = await self.clients.openWindow(url.href); } catch { client = null; }
    }
  }
  if (!bookingId) return;
  for (const delay of [0, 250, 750, 1500]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    client = client || await findWindow();
    if (!client) continue;
    const channel = new MessageChannel();
    const received = await new Promise(resolve => {
      const timeout = setTimeout(() => resolve(false), 350);
      channel.port1.onmessage = () => { clearTimeout(timeout); resolve(true); };
      try {
        client.postMessage({type:"booking-notice", hash:url.hash}, [channel.port2]);
      } catch { clearTimeout(timeout); resolve(false); }
    });
    channel.port1.close();
    if (received) return;
    client = null;
  }
}
