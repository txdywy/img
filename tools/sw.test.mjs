import assert from 'node:assert/strict';
import {createHash, webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

const source = readFileSync(new URL('../docs/sw.js', import.meta.url), 'utf8');
const origin = 'https://frames.test';
const scope = origin + '/img/';
const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 12);
const script = (text, name = 'app') => name + '.' + hash(text) + '.js';
const asset = name => scope + 'assets/' + name;
const html = (...names) => '<!doctype html>' + names.map(name => '<script type="module" src="./assets/' + name + '"></script>').join('');

function basic(text, type = 'text/javascript', status = 200) {
  const response = new Response(text, {status, headers: {'content-type': type}});
  Object.defineProperty(response, 'type', {value: 'basic'});
  return response;
}
const page = (...names) => basic(html(...names), 'text/html; charset=utf-8');

function worker(read, cacheNames = [], hurry = 1) {
  const handlers = new Map();
  const names = new Set(cacheNames);
  const entries = new Map();
  const normalize = request => typeof request === 'string' ? request : request.url;
  const calls = [];
  const cache = {
    async match(request) {
      const entry = entries.get(normalize(request));
      return entry && basic(entry.text, entry.type, entry.status);
    },
    async put(request, response) {
      entries.set(normalize(request), {text: await response.text(), type: response.headers.get('content-type'), status: response.status});
    },
    async keys() { return [...entries.keys()].map(url => ({url})); },
    async delete(request) { return entries.delete(request.url); }
  };
  runInNewContext(source, {
    URL, Response, crypto: webcrypto, AbortController, clearTimeout,
    setTimeout: (run, ms) => setTimeout(run, ms / hurry),
    self: {
      location: {origin}, registration: {scope}, skipWaiting() {}, clients: {claim: async () => {}},
      addEventListener: (name, handler) => handlers.set(name, handler)
    },
    caches: {
      open: async name => {
        assert.equal(name, 'shiguang-shell-v7:/img/');
        names.add(name);
        return cache;
      },
      keys: async () => [...names],
      delete: async name => names.delete(name)
    },
    fetch(request) {
      const url = normalize(request);
      calls.push(url);
      return Promise.resolve().then(() => read(url));
    }
  });
  return {
    entries, calls, names,
    activate() {
      let done;
      handlers.get('activate')({waitUntil(promise) { done = promise; }});
      return done;
    },
    install() {
      let done;
      handlers.get('install')({waitUntil(promise) { done = promise; }});
      return done;
    },
    request(url, mode, preloadResponse) {
      let response, done;
      handlers.get('fetch')({
        request: {url, method: 'GET', mode}, preloadResponse,
        respondWith(promise) { response = promise; },
        waitUntil(promise) { done = promise; }
      });
      return {response, done};
    }
  };
}

test('an older network response finishing last cannot replace the newer offline shell', async () => {
  const revisions = [1, 2, 3].map(version => `const revision = ${version};`);
  const names = revisions.map(text => script(text));
  const w = worker(url => {
    if (url === scope) return page(names[0]);
    const slot = names.findIndex(name => asset(name) === url);
    assert.notEqual(slot, -1, 'unexpected network URL ' + url);
    return basic(revisions[slot]);
  });
  await w.install();
  const delayed = Promise.withResolvers();
  const older = w.request(scope, 'navigate', delayed.promise);
  const newer = w.request(scope, 'navigate', Promise.resolve(page(names[2])));
  await newer.done;
  assert.equal(w.entries.get(scope).text, html(names[2]));
  delayed.resolve(page(names[1]));
  await older.done;
  // The late navigation can use the newer release, already checked and cached.
  assert.equal(await (await older.response).text(), html(names[2]));
  assert.equal(w.entries.get(scope).text, html(names[2]));
  assert.equal(w.entries.has(asset(names[0])), true);
  assert.equal(w.entries.has(asset(names[2])), true);
  assert.equal(w.calls.includes(asset(names[1])), false);
});

test('a mismatched transitive import does not partially publish a new offline shell', async () => {
  const initial = 'const revision = 1;';
  const dependency = 'export const revision = 2;';
  const dependencyName = script(dependency, 'dep');
  const current = `import {revision} from './${dependencyName}';`;
  const names = [script(initial), script(current)];
  let repaired = false;
  const w = worker(url => {
    if (url === scope) return page(names[0]);
    if (url === asset(names[0])) return basic(initial);
    if (url === asset(names[1])) return basic(current);
    if (url === asset(dependencyName)) return basic(repaired ? dependency : initial);
    throw new Error('Unexpected network URL ' + url);
  });
  await w.install();
  const broken = w.request(scope, 'navigate', Promise.resolve(page(names[1])));
  assert.equal(await (await broken.response).text(), html(names[0]));
  await broken.done;
  assert.equal(w.entries.get(scope).text, html(names[0]));
  assert.equal(w.entries.has(asset(names[1])), false);
  assert.equal(w.entries.has(asset(dependencyName)), false);
  repaired = true;
  const fixed = w.request(scope, 'navigate', Promise.resolve(page(names[1])));
  assert.equal(await (await fixed.response).text(), html(names[1]));
  await fixed.done;
  assert.equal(w.entries.get(scope).text, html(names[1]));
  assert.equal(w.entries.get(asset(dependencyName)).text, dependency);
});

test('immutable routes reject unrelated bytes and leave other scopes and legacy URLs alone', async () => {
  const url = asset(script('const initial = 1;'));
  const w = worker(() => basic('const unrelated = 2;'));
  assert.equal((await w.request(url, 'cors').response).status, 503);
  for (const unrelated of [origin + '/other/assets/app.1ae36bb28ddc.js', asset('app.js?v=22'), 'https://third-party.test/app.1ae36bb28ddc.js']) {
    assert.deepEqual(w.request(unrelated, 'cors'), {response: undefined, done: undefined});
  }
});

test('a failed online navigation serves the last complete page for /img/index.html', async () => {
  const initial = 'const revision = 1;';
  const name = script(initial);
  const w = worker(url => url === scope ? page(name) : basic(initial));
  await w.install();
  const response = await w.request(scope + 'index.html', 'navigate', Promise.resolve(basic('temporary', 'text/html', 503))).response;
  assert.equal(await response.text(), html(name));
});

test('HTTP 200 maintenance HTML leaves the last complete release available online and offline', async () => {
  const initial = 'const revision = 1;', name = script(initial);
  let offline = false;
  const w = worker(url => {
    if (offline) throw new Error('network offline');
    return url === scope ? page(name) : basic(initial);
  });
  await w.install();
  const maintenance = '<title>Maintenance</title><link href="./assets/style.' + hash('body{}') + '.css">';
  const visit = w.request(scope, 'navigate', Promise.resolve(basic(maintenance, 'text/html')));
  assert.equal(await (await visit.response).text(), html(name));
  await visit.done;
  offline = true;
  assert.equal(await (await w.request(scope, 'navigate').response).text(), html(name));
  assert.equal(w.entries.get(scope).text, html(name));
});

test('a hung connection opens a warm shell, then refreshes it only after validation', async () => {
  const a = 'const revision = 1;', b = 'const revision = 2;';
  const oldName = script(a), nextName = script(b);
  const slow = Promise.withResolvers();
  let initial = true;
  const w = worker(url => {
    if (url === scope) return initial ? page(oldName) : slow.promise;
    if (url === asset(oldName)) return basic(a);
    if (url === asset(nextName)) return basic(b);
    throw new Error('Unexpected URL: ' + url);
  });
  await w.install();
  initial = false;
  const open = w.request(scope, 'navigate');
  assert.equal(await (await open.response).text(), html(oldName));
  slow.resolve(page(nextName));
  await open.done;
  assert.equal(w.entries.get(scope).text, html(nextName));
});


test('a warm navigation waits for complete HTML, not just its headers', async () => {
  const a = 'const revision = 1;', b = 'const revision = 2;';
  const oldName = script(a), nextName = script(b);
  let body;
  const stream = new ReadableStream({start(controller) { body = controller; }});
  const candidate = basic(stream, 'text/html');
  const w = worker(url => {
    if (url === scope) return page(oldName);
    if (url === asset(oldName)) return basic(a);
    if (url === asset(nextName)) return basic(b);
    throw new Error('Unexpected URL: ' + url);
  });
  await w.install();
  const open = w.request(scope, 'navigate', Promise.resolve(candidate));
  body.enqueue(new TextEncoder().encode('<!doctype html>'));
  // The old worker sent the partial HTML to the browser instead of opening the cache.
  const response = await open.response;
  // Always close the fake response, even if the prior implementation returned
  // the incomplete candidate, so a negative regression run terminates promptly.
  body.enqueue(new TextEncoder().encode(html(nextName).slice('<!doctype html>'.length)));
  body.close();
  assert.equal(await response.text(), html(oldName));
  await open.done;
  assert.equal(w.entries.get(scope).text, html(nextName));
});

test('a truncated warm HTML response immediately uses the previous shell', async () => {
  const content = 'const revision = 1;', name = script(content);
  const w = worker(url => url === scope ? page(name) : basic(content));
  await w.install();
  const broken = basic(new ReadableStream({
    start(body) { body.error(new Error('connection lost after headers')); }
  }), 'text/html');
  const open = w.request(scope, 'navigate', Promise.resolve(broken));
  assert.equal(await (await open.response).text(), html(name));
  await open.done;
  assert.equal(w.entries.get(scope).text, html(name));
});

test('activating drops earlier snapshots of this page and keeps other pages\' caches', async () => {
  const w = worker(() => { throw new Error('no network expected'); }, [
    'shiguang', 'shiguang-shell-v2:/img/', 'shiguang-shell-v3:/img/', 'shiguang-shell-v4:/img/',
    'shiguang-shell-v6:/img/', 'shiguang-shell-v7:/img/', 'shiguang-shell-v4:/other/', 'someone-else'
  ]);
  await w.activate();
  assert.deepEqual([...w.names].sort(), ['shiguang-shell-v4:/other/', 'shiguang-shell-v7:/img/', 'someone-else']);
});

test('a first page whose HTML stalls does not block the offline copy of a later visit', async () => {
  const content = 'const revision = 1;', name = script(content);
  const w = worker(url => url === scope ? page(name) : basic(content), [], 100);
  const stalled = basic(new ReadableStream({
    start(body) { body.enqueue(new TextEncoder().encode('<!doctype html>')); }
  }), 'text/html');
  const first = w.request(scope, 'navigate', Promise.resolve(stalled));
  // Nothing is saved yet, so the browser gets the page as it arrives.
  assert.equal((await first.response).status, 200);
  const second = w.request(scope, 'navigate', Promise.resolve(page(name)));
  assert.equal(await (await second.response).text(), html(name));
  await Promise.all([first.done, second.done]);
  assert.equal(w.entries.get(scope).text, html(name));
});
