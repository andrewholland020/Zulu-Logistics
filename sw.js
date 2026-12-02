/* ZULU Logistics app helper (service worker).
   - Loads the newest portal from GitHub when it arrives quickly (within 4 seconds), so updates reach everyone at once.
   - If GitHub is slow or down, opens the last saved copy of the portal at once (data still comes live from the
     database), keeps downloading the new copy in the background, and tells the open page when a newer copy is ready.
   - Keeps the last copy of the portal so the app still opens without signal and says it is offline.
   - Never stores database data: requests to Supabase and other sites pass straight through.
   - Opens the app when someone taps one of its notifications. */
var CACHE = 'zulu-shell-v5';             // same name as before, so the copy already saved on each computer is kept
var ICONS = ['./manifest.webmanifest', './icon-192.png?v=3', './icon-512.png?v=3', './apple-touch-icon.png'];
var WAIT_MS = 4000;                       // how long to wait for GitHub before opening the saved copy

self.addEventListener('install', function (e) {
  // only the small files here: the portal itself is saved when it is opened (a slow download must not block the update)
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(ICONS); }).catch(function () {}));
  self.skipWaiting();
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('zulu-shell-') === 0 && k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

var OFFLINE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>ZULU Logistics</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#14305a;color:#fff;font:16px/1.5 system-ui,sans-serif;text-align:center;padding:24px}' +
  'button{margin-top:16px;font:inherit;padding:10px 20px;border-radius:6px;border:0;background:#8fd9ba;color:#13202b;font-weight:600}</style></head>' +
  '<body><div><h1 style="font-size:1.4rem">You are offline</h1><p>The ZULU portal needs an internet connection.<br>Check your signal or Wi-Fi, then try again.</p>' +
  '<button onclick="location.reload()">Try again</button></div></body></html>';

function tellPages(msg) {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    list.forEach(function (c) { try { c.postMessage(msg); } catch (x) {} });
  });
}

/* the whole portal page from GitHub (headers AND body), or a failure */
function fromNetwork(req) {
  // a new request for the same address: a navigation request itself cannot be re-sent with other options
  return fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then(function (res) {
    if (!res || !res.ok) throw new Error('bad response');
    var type = res.headers.get('Content-Type') || 'text/html; charset=utf-8';
    return res.text().then(function (text) { return { text: text, type: type }; });
  });
}
function asResponse(page) {
  return new Response(page.text, { headers: { 'Content-Type': page.type, 'Cache-Control': 'no-store' } });
}

function openPortal(e) {
  var req = e.request;
  var saved = caches.open(CACHE).then(function (c) { return c.match('./'); }).then(function (hit) {
    // only a real copy of the portal (the old helper could have saved another page under the same name)
    return hit ? hit.text().then(function (t) { return t.indexOf('renderLogin(') > -1 ? { text: t, type: hit.headers.get('Content-Type') || 'text/html; charset=utf-8' } : null; }) : null;
  }).catch(function () { return null; });
  var net = fromNetwork(req);
  // save every complete new copy, and tell the open page if it differs from the one it is showing
  var usedSaved = false;
  var keep = Promise.all([net, saved]).then(function (r) {
    var page = r[0], old = r[1];
    return caches.open(CACHE).then(function (c) { return c.put('./', asResponse(page)); }).then(function () {
      if (usedSaved && old && old.text !== page.text) return tellPages({ type: 'zulu-new-version' });
    });
  }).catch(function () {});
  e.waitUntil(keep);

  return new Promise(function (resolve) {
    var done = false;
    var finish = function (resp) { if (!done) { done = true; resolve(resp); } };
    // 1) GitHub answered in time: newest portal
    net.then(function (page) { finish(asResponse(page)); }, function () {
      // GitHub failed: saved copy, else the offline page
      saved.then(function (old) { usedSaved = !!old; finish(old ? asResponse(old) : new Response(OFFLINE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })); });
    });
    // 2) GitHub is slow: open the saved copy after WAIT_MS (if there is one); otherwise keep waiting for GitHub
    setTimeout(function () {
      if (done) return;
      saved.then(function (old) { if (old && !done) { usedSaved = true; finish(asResponse(old)); } });
    }, WAIT_MS);
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;            // Supabase, CDN: untouched
  if (req.mode === 'navigate') {
    // the payment page and other pages are not the portal: straight to GitHub as before
    var p = url.pathname;
    if (!(p === '/' || /\/index\.html$/.test(p))) return;
    e.respondWith(openPortal(e));
    return;
  }
  if (ICONS.some(function (x) { return url.pathname.endsWith(x.replace('./', '/').split('?')[0]); })) {
    // newest copy first (so a new logo or icon shows at once); the saved copy only when offline
    e.respondWith(fetch(req, { cache: 'no-cache' }).then(function (res) {
      if (res && res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
      return res;
    }).catch(function () { return caches.match(req, { ignoreSearch: true }); }));
  }
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var tag = e.notification.tag || '';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c.url.indexOf(self.registration.scope) === 0) {
        c.postMessage({ type: 'zulu-notification-click', tag: tag });
        return c.focus ? c.focus() : c;
      }
    }
    return self.clients.openWindow('./');
  }));
});
