// The online page is network-first. Publish an offline copy only after fetching
// and checking its complete, content-addressed module graph.
var PAGE = new URL('./', self.registration.scope).href;
var ASSETS = PAGE + 'assets/';
// Isolate snapshots from the previous worker, which wrote to 'shiguang'.
// Bump the shell cache epoch when publishing a changed worker, so its install
// cannot compete with a still-active predecessor. Normal asset releases need no bump.
var SCOPE_PATH = new URL(PAGE).pathname;
var CACHE = 'shiguang-shell-v7:' + SCOPE_PATH;
var pendingSave = Promise.resolve();
var nextNavigation = 0;
var latestSaved = 0;

function assetUrl(value, base) {
  var url = new URL(value, base);
  return url.href.indexOf(ASSETS) === 0 && !url.search && !url.hash ? url : null;
}

function fingerprint(url) {
  var match = /\.([0-9a-f]{12})\.(?:js|css)$/.exec(url.pathname);
  return match ? match[1] : '';
}

function mediaType(url) {
  var ext = /\.(svg|webp|jpg)$/.exec(url.pathname);
  return ext ? {svg: 'image/svg+xml', webp: 'image/webp', jpg: 'image/jpeg'}[ext[1]] : '';
}

function isBasic(response) {
  return response && response.ok && !response.redirected && response.type === 'basic';
}

async function isVerified(response, url) {
  if (!isBasic(response)) return false;
  var type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  var hash = fingerprint(url);
  if (!hash) return mediaType(url) === type && !!type;
  if (/\.css$/.test(url.pathname) ? type !== 'text/css' : !/^(?:application|text)\/(?:javascript|ecmascript)$/.test(type)) return false;
  var buffer = await response.clone().arrayBuffer();
  var bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  var actual = Array.from(bytes.slice(0, 6), function (byte) {
    return ('0' + byte.toString(16)).slice(-2);
  }).join('');
  return actual === hash;
}

async function verifiedFromNetwork(request, url, signal) {
  // Let the normal HTTP cache satisfy immutable assets. If bytes don't match
  // the name, retry once bypassing that cache rather than publish the mismatch.
  var response = await fetch(request, {signal: signal});
  if (await isVerified(response, url)) return response;
  if (fingerprint(url) && isBasic(response)) {
    response = await fetch(request, {cache: 'reload', signal: signal});
    if (await isVerified(response, url)) return response;
  }
  return null;
}

function pageAssets(html) {
  var found = [], pattern = /\b(?:href|src)="(\.\/assets\/[^"]+)"/g, match;
  while ((match = pattern.exec(html))) {
    var url = assetUrl(match[1], PAGE);
    if (!url || (!fingerprint(url) && !mediaType(url))) throw new Error('Unversioned or invalid shell asset: ' + match[1]);
    found.push(url);
  }
  if (!found.some(function (url) { return /\/app\.[0-9a-f]{12}\.js$/.test(url.pathname); })) {
    throw new Error('No application entry point');
  }
  return found;
}

function scriptImports(script, relativeTo) {
  var found = [], pattern = /\b(?:from\s+|import\s*(?:\(\s*)?)['"](\.\/[^'"]+\.js(?:\?[^'"]*)?)['"]/g, match;
  while ((match = pattern.exec(script))) {
    var url = assetUrl(match[1], relativeTo);
    if (!url || !fingerprint(url)) throw new Error('Unversioned or invalid module: ' + match[1]);
    found.push(url);
  }
  return found;
}

async function gather(cache, html, signal, cacheOnly) {
  var wanted = new Set();
  var staged = new Map();
  async function get(url) {
    if (wanted.has(url.href)) return;
    wanted.add(url.href);
    var file = await cache.match(url.href, {ignoreVary: true});
    if (!await isVerified(file, url)) {
      if (cacheOnly) throw new Error('Incomplete previous shell');
      file = await verifiedFromNetwork(url.href, url, signal);
      if (!file) throw new Error('Invalid shell asset: ' + url.href);
      staged.set(url.href, file);
    }
    if (/\.js$/.test(url.pathname)) {
      var script = await file.clone().text();
      await Promise.all(scriptImports(script, url).map(get));
    }
  }
  await Promise.all(pageAssets(html).map(get));
  return {wanted: wanted, staged: staged};
}

// A cold page is still streaming to the browser while it is read here. If that
// connection stalls, give up, or every later save would wait behind this one.
function pageText(response) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () { reject(new Error('Stalled page')); }, 20000);
    response.text().then(resolve, reject).then(function () { clearTimeout(timer); });
  });
}

function queueSave(response, navigation) {
  var text = pageText(response.clone());
  text.catch(function () {});
  var task = pendingSave.then(async function () {
    // Navigation A can finish its network request after newer navigation B.
    // A must not even stage assets if B has already published a complete shell.
    if (navigation <= latestSaved) return false;
    var html = await text;
    var cache = await caches.open(CACHE);
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 20000);
    try {
      var next = await gather(cache, html, controller.signal, false);
      var previous = await cache.match(PAGE);
      var oldHtml = previous ? await previous.text() : '';
      var oldAssets = oldHtml && oldHtml !== html
        ? await gather(cache, oldHtml, null, true).catch(function () { return null; }) : null;
      for (var entry of next.staged) await cache.put(entry[0], entry[1]);
      await cache.put(PAGE, response);
      latestSaved = navigation;
      // Preserve the preceding distinct version for tabs that are still loading.
      if (oldHtml !== html) {
        for (var request of await cache.keys()) {
          var url = new URL(request.url);
          if (request.url.indexOf(ASSETS) === 0 && fingerprint(url) && !next.wanted.has(request.url) &&
              !(oldAssets && oldAssets.wanted.has(request.url))) await cache.delete(request);
        }
      }
      return true;
    } finally {
      clearTimeout(timer);
    }
  });
  pendingSave = task.catch(function () {});
  return task;
}

function isPage(url) {
  var path = url.href.split(/[?#]/)[0];
  return path === PAGE || path === PAGE + 'index.html';
}

function isHtml(response) {
  return response && response.ok && response.type === 'basic' &&
    /(?:^|\s)text\/html(?:;|$)/i.test(response.headers.get('content-type') || '');
}

async function savedPage() {
  var cache = await caches.open(CACHE);
  return cache.match(PAGE);
}

self.addEventListener('install', function (event) {
  // If a replacement cannot warm a complete shell, keep the active worker.
  var navigation = ++nextNavigation;
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, 20000);
  var install = fetch(PAGE, {cache: 'no-cache', signal: controller.signal}).then(function (response) {
    if (!isHtml(response)) throw new Error('No offline page to install');
    return queueSave(response, navigation);
  }).finally(function () { clearTimeout(timer); });
  event.waitUntil(install.then(function () { return self.skipWaiting(); }));
});

// Once this worker is active, earlier workers of this page no longer read their own
// snapshots, so drop them: the first worker's 'shiguang' cache and older shell epochs
// for this same page. Another page's caches on this origin are left alone.
function isStaleCache(name) {
  if (name === CACHE) return false;
  if (name === 'shiguang') return true;
  var match = /^shiguang-shell-v\d+:(.*)$/.exec(name);
  return !!match && match[1] === SCOPE_PATH;
}

function dropStaleCaches() {
  return caches.keys().then(function (names) {
    return Promise.all(names.filter(isStaleCache).map(function (name) { return caches.delete(name); }));
  }).catch(function () {});
}

self.addEventListener('activate', function (event) {
  var preload = self.registration.navigationPreload;
  event.waitUntil(Promise.all([
    Promise.resolve(preload && preload.enable()).catch(function () {}),
    dropStaleCaches()
  ]).then(function () {
    return self.clients.claim();
  }));
});

function networkFirst(event) {
  var navigation = ++nextNavigation;
  var controller = new AbortController();
  var deadline;
  var softTimer;
  var cached = savedPage().catch(function () { return null; });
  var network = Promise.race([
    Promise.resolve(event.preloadResponse).catch(function () {}).then(function (preloaded) {
      return preloaded || fetch(event.request, {cache: 'no-cache', signal: controller.signal});
    }).then(async function (response) {
      // fetch() resolves once headers arrive, even if the HTML connection stalls
      // or fails afterward. Only a warm navigation can fall back, so let a cold
      // page keep streaming, but race a warm page's complete body with its cache.
      if (isHtml(response) && await cached) await response.clone().arrayBuffer();
      return response;
    }).catch(function () { return null; }),
    new Promise(function (resolve) {
      deadline = setTimeout(function () { controller.abort(); resolve(null); }, 15000);
    })
  ]).finally(function () { clearTimeout(deadline); });
  var prepared = network.then(function (response) {
    if (isHtml(response)) return queueSave(response.clone(), navigation);
    return false;
  }).catch(function () { return false; });
  event.waitUntil(prepared);
  var networkAnswer = network.then(async function (response) {
    var last = await cached;
    if (!last) return response || Response.error();
    // A warm navigation can keep using a complete release while the origin is
    // serving maintenance HTML, or only some files of the next release.
    if (await prepared) return response;
    return await savedPage().catch(function () { return null; }) || last;
  });
  var cacheAnswer = new Promise(function (resolve) {
    softTimer = setTimeout(function () {
      cached.then(function (response) { if (response) resolve(response); });
    }, 1200);
  });
  // A hanging connection must not block a complete cached release. A late
  // network response can still update the next navigation after verification.
  return Promise.race([networkAnswer, cacheAnswer]).finally(function () { clearTimeout(softTimer); });
}

async function versionedAsset(request, url) {
  var cache = await caches.open(CACHE);
  var saved = await cache.match(url.href, {ignoreVary: true});
  if (await isVerified(saved, url)) return saved;
  // Do not fill the cache piecemeal from normal page loads. A new version only
  // becomes offline-ready if its complete snapshot has been checked and saved.
  var response = await verifiedFromNetwork(request, url);
  if (response) return response;
  return new Response(null, {status: 503, statusText: 'Asset version unavailable'});
}

function mediaAsset(event, url) {
  var state = caches.open(CACHE).then(async function (cache) {
    return {cache: cache, saved: await cache.match(event.request)};
  });
  var fresh = state.then(async function (entry) {
    var response = await fetch(event.request);
    if (await isVerified(response, url)) await entry.cache.put(event.request, response.clone()).catch(function () {});
    return response;
  });
  event.waitUntil(fresh.catch(function () {}));
  return state.then(function (entry) { return entry.saved || fresh; });
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    if (isPage(url)) event.respondWith(networkFirst(event));
    return;
  }
  if (!assetUrl(url.href, PAGE)) return;
  if (fingerprint(url)) event.respondWith(versionedAsset(request, url));
  else if (mediaType(url)) event.respondWith(mediaAsset(event, url));
});
