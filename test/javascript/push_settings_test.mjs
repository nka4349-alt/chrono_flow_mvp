import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = path => readFileSync(new URL('../../' + path, import.meta.url));
const pageSource = read('app/javascript/push_settings.js').toString();
const workerSource = read('public/chronoflow-sw.js').toString();
const origin = 'https://chrono.example';
const key = Uint8Array.from({ length: 65 }, (_, i) => i === 0 ? 4 : 247);
const encoded = Buffer.from(key).toString('base64url');
const value = { endpoint: 'https://web.push.apple.com/fixture',
  keys: { auth: Buffer.alloc(16, 1).toString('base64url'), p256dh: encoded } };
const flush = () => new Promise(resolve => setImmediate(resolve));

function listener() {
  const entries = {};
  return {
    addEventListener(type, fn) { entries[type] = fn; },
    send(type, event) { return entries[type]?.(event); }
  };
}

function page(options = {}) {
  const calls = [];
  const actions = [];
  const messages = [];
  const details = [];
  const config = { configured: true, subscribed: false, public_key: encoded, ...options.config };
  const csrf = { content: 'synthetic-token' };
  const root = {
    dataset: {},
    isConnected: true,
    replaceChildren(...nodes) { this.nodes = nodes; }
  };
  const document = {
    ...listener(), readyState: 'loading',
    querySelector: () => csrf,
    getElementById: id => !options.noPanel && id === 'cf-push-settings' ? root : null,
    createElement: tag => ({ tag, setAttribute(name, value) { this[name] = value; } }),
    dispatchEvent: event => { messages.push(event.type); details.push(event.detail); }
  };
  function mockSubscription(bytes) {
    return {
      options: { applicationServerKey: bytes.buffer },
      toJSON: () => options.json || value,
      endpoint: (options.json || value).endpoint,
      getKey: options.getKey,
      async unsubscribe() {
        actions.push('unsubscribe');
        if (options.failUnsubscribe) return false;
        local = null;
        return true;
      }
    };
  }
  let local = options.local ? mockSubscription(options.local) : null;
  const registration = {
    showNotification: options.showNotification,
    pushManager: {
      async getSubscription() { return local; },
      async subscribe(args) {
        actions.push('subscribe');
        if (options.subscribe) await options.subscribe();
        assert.equal(args.userVisibleOnly, true);
        assert.deepEqual(Array.from(args.applicationServerKey), Array.from(key));
        local = mockSubscription(key);
        return local;
      }
    }
  };
  const serviceWorker = {
    ...listener(), ready: Promise.resolve(registration),
    async register(url, args) {
      actions.push('register');
      assert.equal(url, '/chronoflow-sw.js');
      assert.equal(args.scope, '/');
      return registration;
    },
    async getRegistration() { return registration; }
  };
  const navigator = { serviceWorker, userAgent: 'Mock', ...options.navigator };
  const Notification = {
    permission: options.permission || 'default',
    async requestPermission() {
      actions.push('prompt');
      this.permission = options.ask ? await options.ask() : 'granted';
      return this.permission;
    }
  };
  const window = {
    ...listener(), PushManager: {}, isSecureContext: true, Notification,
    matchMedia: () => ({ matches: false }), ...options.window
  };
  async function fetch(url, init) {
    calls.push({ url, ...init });
    const { method } = init;
    actions.push(method);
    const status = options.response ? await options.response(method) : 200;
    if (status === 200 && method !== 'GET') config.subscribed = method === 'POST';
    return { ok: status === 200, status, json: async () => (method === 'GET' ? config : status === 422 ?
      { code: options.code, error: 'private response' } : { ok: true }) };
  }
  vm.runInNewContext(pageSource, {
    window, navigator, document, Notification, fetch, location: { origin }, atob, btoa, URL,
    AbortController, setTimeout: options.setTimer || setTimeout, clearTimeout,
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } }
  });
  document.send('DOMContentLoaded');
  document.send('turbo:load');
  return {
    document, window, calls, actions, messages, details, serviceWorker, root, csrf,
    get text() { return root.nodes[1].textContent; },
    get button() { return root.nodes[2]; },
    get stop() { return root.nodes[3]; },
    get deviceTest() { return root.nodes[4]; },
    get deviceResult() { return root.nodes[5].textContent; }
  };
}

test('the panel is optional and inactive without a signed-in home view', async () => {
  const ui = page({ noPanel: true });
  await flush();
  assert.deepEqual(ui.actions, []);
});

test('one boot, permission only on click, no duplicate submit, then server-first unsubscribe', async () => {
  const ui = page();
  await flush();
  assert.deepEqual(ui.actions, ['GET', 'register']);
  assert.match(ui.button.textContent, /オンにする/);
  assert.equal(ui.stop.hidden, true);
  const pending = ui.button.onclick();
  assert.equal(ui.button.disabled, true);
  assert.equal(ui.actions.at(-1), 'prompt');
  await ui.button.onclick();
  await pending;
  assert.deepEqual(ui.actions, ['GET', 'register', 'prompt', 'subscribe', 'POST']);
  assert.match(ui.text, /オンです/);
  assert.equal(ui.button.hidden, true);
  assert.equal(ui.stop.hidden, false);
  assert.deepEqual(JSON.parse(ui.calls[1].body), { subscription: value });
  await ui.stop.onclick();
  assert.deepEqual(ui.actions.slice(-4), ['DELETE', 'unsubscribe', 'GET', 'register']);
  assert.equal(ui.calls[2].body, undefined);
  assert.match(ui.text, /オフです/);
  for (const call of ui.calls) {
    assert.equal(call.url, '/api/push_subscription');
    assert.equal(call.credentials, 'same-origin');
    assert.equal(call.mode, 'same-origin');
    assert.equal(call.cache, 'no-store');
    assert.equal(call.redirect, 'error');
    if (call.method !== 'GET') assert.equal(call.headers['X-CSRF-Token'], 'synthetic-token');
  }
});

test('iOS tab, unsupported API and non-secure context give guidance without a prompt', async () => {
  for (const [options, pattern] of [
    [{ navigator: { userAgent: 'iPhone' } }, /ホーム画面に追加/],
    [{ navigator: { platform: 'MacIntel', maxTouchPoints: 5 } }, /ホーム画面に追加/],
    [{ window: { PushManager: undefined } }, /利用できません/],
    [{ window: { isSecureContext: false } }, /HTTPS/]
  ]) {
    const ui = page(options);
    await flush();
    assert.match(ui.text, pattern);
    assert.deepEqual(ui.actions, []);
    assert.equal(ui.button.hidden, true);
  }
  const installed = page({ navigator: { userAgent: 'iPhone', standalone: true } });
  await flush();
  assert.match(installed.text, /オフです/);
});

test('unconfigured, malformed key and denied states never launch registration', async () => {
  for (const [options, pattern] of [
    [{ config: { configured: false, public_key: null } }, /未設定/],
    [{ config: { public_key: 'not-a-key' } }, /再試行/],
    [{ permission: 'denied' }, /ブロック/]
  ]) {
    const ui = page(options);
    await flush();
    assert.match(ui.text, pattern);
    assert.deepEqual(ui.actions, ['GET']);
  }
});

test('declining and dismissing the system prompt keep the server unchanged', async () => {
  for (const permission of ['denied', 'default']) {
    const ui = page({ ask: async () => permission });
    await flush();
    await ui.button.onclick();
    assert.deepEqual(ui.actions, ['GET', 'register', 'prompt']);
    assert.match(ui.text, permission === 'denied' ? /ブロック/ : /許可されません/);
    assert.equal(ui.button.disabled, false);
  }
});

const ios = { userAgent: 'iPhone', standalone: true };
const android = { userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile' };
const refused = () => { throw new DOMException('private details', 'NotAllowedError'); };

test('granted iOS permission with a native refusal offers a direct tap retry and never pretends to be on', async () => {
  let first = true;
  const ui = page({ navigator: ios, subscribe() {
    if (first) { first = false; refused(); }
  } });
  await flush();
  await ui.button.onclick();
  assert.match(ui.text, /許可済み.*登録.*ホーム画面/);
  assert.doesNotMatch(ui.text, /private|オンです|接続/);
  assert.match(ui.button.textContent, /登録を再試行/);
  assert.equal(ui.root.dataset.pushActive, 'false');
  assert.deepEqual(ui.actions, ['GET', 'register', 'prompt', 'subscribe']);
  const retry = ui.button.onclick();
  assert.deepEqual(ui.actions.slice(-2), ['subscribe', 'subscribe']);
  await retry;
  assert.deepEqual(ui.actions.slice(2), ['prompt', 'subscribe', 'subscribe', 'POST']);
  assert.match(ui.text, /オンです.*バナー/);
  assert.equal(ui.root.dataset.pushActive, 'true');
});

test('iOS retry cannot re-enroll after revocation and never auto-subscribes on reload', async () => {
  const ui = page({ navigator: ios, permission: 'granted', subscribe: refused });
  await flush();
  assert.deepEqual(ui.actions, ['GET','register']);
  const attempt = ui.button.onclick();
  assert.equal(ui.actions.at(-1), 'subscribe');
  await attempt;
  ui.window.Notification.permission = 'denied';
  await ui.button.onclick();
  assert.match(ui.text, /ブロック/);
  assert.deepEqual(ui.actions, ['GET', 'register', 'subscribe']);
});

test('Android FCM registration only suppresses duplicate reminder banners after POST succeeds', async () => {
  for (const path of ['fcm/send/test', 'wp/example']) {
    const json = { ...value, endpoint: 'https://fcm.googleapis.com/' + path };
    let finish;
    const ui = page({ navigator: android, json, response: method => method === 'POST'
      ? new Promise(resolve => { finish = resolve; }) : 200 });
    await flush();
    const registering = ui.button.onclick();
    await flush();
    assert.equal(ui.root.dataset.pushActive, 'false');
    finish(200);
    await registering;
    assert.equal(ui.root.dataset.pushActive, 'true');
    assert.match(ui.text, /Android.*ポップアップ/);
    assert.deepEqual(JSON.parse(ui.calls.at(-1).body).subscription, json);
    await ui.stop.onclick();
    assert.equal(ui.root.dataset.pushActive, 'false');
  }
});

test('Android registration refusal, permission denial and unsupported providers give actionable guidance', async () => {
  for (const options of [{permission: 'granted', subscribe: refused}, {permission: 'denied'},
    {json: { ...value, endpoint: 'https://unrecognized.example/opaque' }}]) {
    const ui = page({navigator: android, ...options});
    await flush();
    if (options.permission !== 'denied') await ui.button.onclick();
    assert.match(ui.text, /Android/);
    assert.doesNotMatch(ui.text, /Safari|private|opaque|オンです/);
    assert.equal(ui.root.dataset.pushActive, 'false');
    assert.ok(!ui.actions.includes('POST'));
  }
});

test('a permitted device can test its OS popup separately without changing the subscription or inbox', async () => {
  for (const navigator of [ios, android]) {
    const shown = [];
    const ui = page({ navigator, subscribe: navigator === ios ? refused : null,
      showNotification: async (title, opts) => { shown.push({ title, ...opts }); } });
    await flush();
    assert.equal(ui.deviceTest.hidden, true);
    await ui.button.onclick();
    const before = ui.text;
    assert.equal(ui.deviceTest.hidden, false);
    const actions = ui.actions.slice();
    const pending = ui.deviceTest.onclick();
    assert.equal(shown.length, 1);
    await ui.deviceTest.onclick();
    await pending;
    assert.deepEqual(shown, [{ title: 'ChronoFlow', tag: 'cf-device-preview', lang: 'ja',
      icon: '/chronoflow-192.png', silent: false, renotify: true, body: 'この端末での通知の表示テストです' }]);
    assert.match(ui.deviceResult, /端末内.*配信/);
    assert.equal(ui.text, before);
    assert.deepEqual(ui.actions, actions);
    ui.window.Notification.permission = 'denied';
    await ui.deviceTest.onclick();
    assert.equal(shown.length, 1);
    assert.equal(ui.deviceTest.hidden, true);
    assert.equal(ui.root.dataset.pushActive, 'false');
  }
});

test('device test failure is private and does not claim server receipt', async () => {
  const ui = page({navigator: android, permission: 'granted', local: key, config: {subscribed: true},
    showNotification: async () => { throw new Error('private'); }});
  await flush();
  await ui.deviceTest.onclick();
  assert.match(ui.deviceResult, /確認してください/);
  assert.doesNotMatch(ui.deviceResult, /private|受信しました/);
  assert.deepEqual(ui.actions, ['GET', 'register']);
  assert.equal(ui.root.dataset.pushActive, 'true');
});

test('restoring and tearing down a confirmed subscription updates banner deduplication', async () => {
  const ui = page({navigator: android, permission: 'granted', local: key, config: {subscribed: true}});
  await flush();
  assert.equal(ui.root.dataset.pushActive, 'true');
  ui.document.send('turbo:before-cache');
  assert.equal(ui.root.dataset.pushActive, 'false');
});

test('rotated keys are replaced only after explicit user action', async () => {
  const ui = page({ config: { subscribed: true }, permission: 'granted', local: new Uint8Array(65) });
  await flush();
  assert.deepEqual(ui.actions, ['GET', 'register']);
  assert.match(ui.button.textContent, /更新/);
  await ui.button.onclick();
  assert.deepEqual(ui.actions.slice(2), ['unsubscribe', 'subscribe', 'POST']);
  assert.match(ui.text, /オンです/);
});

test('a previously enrolled browser does not automatically bind a different session', async () => {
  const ui = page({ permission: 'granted', local: key, response: method => method === 'POST' ? 409 : 200 });
  await flush();
  assert.match(ui.text, /以前の登録/);
  assert.doesNotMatch(ui.text, /オフです/);
  assert.deepEqual(ui.actions, ['GET', 'register']);
  await ui.button.onclick();
  assert.deepEqual(ui.actions, ['GET', 'register', 'POST']);
  assert.match(ui.text, /元のアカウント/);
});

test('failed DELETE keeps local subscription and offers retry; failed POST can reuse local state', async () => {
  const ui = page({ permission: 'granted', local: key, config: { subscribed: true },
    response: method => method === 'DELETE' ? 500 : 200 });
  await flush();
  await ui.stop.onclick();
  assert.deepEqual(ui.actions, ['GET', 'register', 'DELETE']);
  assert.equal(ui.stop.hidden, false);
  assert.match(ui.button.textContent, /再試行/);
  await ui.button.onclick();
  assert.match(ui.text, /オンです/);

  let outage = true;
  const other = page({ response: method => method === 'POST' && outage ? 503 : 200 });
  await flush();
  await other.button.onclick();
  assert.match(other.text, /再試行/);
  outage = false;
  await other.button.onclick();
  await other.button.onclick();
  assert.match(other.text, /オンです/);
  assert.equal(other.actions.filter(x => x === 'subscribe').length, 1);
});

test('cleanup remains available when delivery is unconfigured or blocked by the user', async () => {
  for (const options of [{ configured: false, permission: 'granted' }, { configured: true, permission: 'denied' }]) {
    const ui = page({ permission: options.permission, local: key, config: { subscribed: true, configured: options.configured } });
    await flush();
    assert.equal(ui.stop.hidden, false);
    await ui.stop.onclick();
    assert.deepEqual(ui.actions, ['GET', 'DELETE', 'unsubscribe', 'GET']);
    assert.equal(ui.stop.hidden, true);
  }
});

test('partial removal distinguishes server state from browser cleanup failure', async () => {
  const ui = page({ permission: 'granted', local: key, failUnsubscribe: true, config: { subscribed: true } });
  await flush();
  await ui.stop.onclick();
  assert.deepEqual(ui.actions, ['GET', 'register', 'DELETE', 'unsubscribe']);
  assert.match(ui.text, /配信を停止.*解除に失敗/);
  assert.equal(ui.stop.hidden, true);
});

test('expired sessions and changed CSRF tokens cannot start a new browser subscription', async () => {
  const ui = page({ response: () => 401 });
  await flush();
  assert.match(ui.text, /ログイン/);
  assert.equal(ui.button.hidden, true);
  const other = page();
  await flush();
  other.csrf.content = 'different-token';
  await other.button.onclick();
  assert.deepEqual(other.actions, ['GET', 'register']);
  assert.match(other.text, /ログイン/);
});

test('a session change during permission approval prevents local registration and POST', async () => {
  let complete;
  const ui = page({ ask: () => new Promise(resolve => { complete = resolve; }) });
  await flush();
  const operation = ui.button.onclick();
  ui.csrf.content = 'new-session';
  complete('granted');
  await operation;
  assert.deepEqual(ui.actions, ['GET', 'register', 'prompt']);
  assert.match(ui.text, /ログイン/);
});

test('Turbo teardown aborts stale requests and drops permission results from a prior page', async () => {
  let complete;
  const pending = page({ response: () => new Promise(resolve => { complete = resolve; }) });
  pending.document.send('turbo:before-cache');
  assert.equal(pending.calls[0].signal.aborted, true);
  complete(200);
  await flush();
  assert.deepEqual(pending.actions, ['GET']);
  assert.deepEqual(pending.root.nodes, []);
  const ui = page({ ask: () => new Promise(resolve => { complete = resolve; }) });
  await flush();
  const operation = ui.button.onclick();
  ui.document.send('turbo:before-render');
  complete('granted');
  await operation;
  assert.deepEqual(ui.actions, ['GET', 'register', 'prompt']);
  assert.deepEqual(ui.root.nodes, []);
});

test('only local worker messages can open or refresh notifications', async () => {
  const ui = page();
  await flush();
  const trusted = { origin, source: { scriptURL: origin + '/chronoflow-sw.js' } };
  for (const type of ['cf:open-notifications', 'cf:refresh-notifications', 'unknown']) {
    ui.serviceWorker.send('message', { ...trusted, data: { type } });
    ui.serviceWorker.send('message', { ...trusted, origin: 'https://other.example', data: { type } });
    ui.serviceWorker.send('message', { ...trusted, source: {}, data: { type } });
  }
  assert.deepEqual(ui.messages, ['cf:open-notifications', 'cf:refresh-notifications']);
});

test('only a trusted worker can identify an individual displayed reminder', async () => {
  const ui = page();
  await flush();
  const source = { scriptURL: origin + '/chronoflow-sw.js' };
  for (const tag of ['cf-25', 'cf-device-preview', 'cf-25 private', null]) {
    ui.serviceWorker.send('message', { origin, source, data: { type: 'cf:refresh-notifications', tag } });
  }
  assert.equal(ui.details[0]?.tag, 'cf-25');
  assert.ok(ui.details.slice(1).every(detail => !detail?.tag));
});

function worker(urls = [], focusFails = false, show = () => {}) {
  const shown = [], messages = [], opened = [], focused = [], closed = [];
  const tags = [];
  const self = {
    ...listener(), location: { origin },
    registration: { showNotification(title, options) { shown.push({ title, ...options }); return show(); } },
    clients: {
      async matchAll() {
        return urls.map(url => ({
          url, postMessage(data) { messages.push([url, data.type]); tags.push(data.tag); },
          async focus() { if (focusFails) throw new Error(); focused.push(url); }
        }));
      },
      openWindow(url) { opened.push(url); }
    }
  };
  vm.runInNewContext(workerSource, { self, URL });
  async function dispatch(type, data) {
    let done;
    self.send(type, { data, notification: { close() { closed.push(true); }, data }, waitUntil(p) { done = p; } });
    assert.ok(done);
    await done;
  }
  return { shown, messages, tags, opened, focused, closed, dispatch };
}

test('the worker confirms a displayed tag only after successful OS notification creation', async () => {
  const home = origin + '/';
  const payload = { json: () => ({ tag: 'cf-341' }) };
  let finish;
  const sw = worker([home], false, () => new Promise(resolve => { finish = resolve; }));
  const pending = sw.dispatch('push', payload);
  await flush();
  assert.deepEqual(sw.tags, []);
  finish();
  await pending;
  assert.deepEqual(sw.tags, ['cf-341']);
  const failed = worker([home], false, async () => { throw new Error('popup failed'); });
  await assert.rejects(failed.dispatch('push', payload), /popup failed/);
  assert.deepEqual(failed.tags, []);
});

test('one popup and one fixed notification destination when all mobile windows are closed', async () => {
  for (const apple of [false, true]) {
    const tag = 'cf-314';
    const notification = {title: 'ChronoFlow', tag, body: '予定のリマインダーがあります',
      navigate: origin + '/#notifications', lang: 'ja', silent: false};
    const sw = worker([]);
    await sw.dispatch('push', {json: () => apple ? {tag, notification, web_push: 8030} : {tag}});
    assert.equal(sw.shown.length, 1);
    assert.equal(sw.shown[0].tag, tag);
    assert.equal(sw.shown[0].silent, false);
    assert.deepEqual(sw.opened, []);
    await sw.dispatch('notificationclick', {});
    assert.deepEqual(sw.opened, ['/#notifications']);
  }
});

test('worker never displays an untrusted title, body or destination, even on empty or broken push', async () => {
  const home = origin + '/';
  const sw = worker([origin + '/login', home, 'https://other.example/']);
  await sw.dispatch('push', { json: () => ({ title: 'private', body: 'private', icon: '/unknown', tag: 'cf-42' }) });
  await sw.dispatch('push', { json: () => ({ tag: 'unsafe contents' }) });
  await sw.dispatch('push', { json() { throw new Error(); } });
  await sw.dispatch('push');
  assert.equal(sw.shown.length, 4);
  assert.equal(sw.shown[0].tag, 'cf-42');
  assert.ok(sw.shown.slice(1).every(n => !('tag' in n)));
  for (const n of sw.shown) {
    assert.equal(n.title, 'ChronoFlow');
    assert.equal(n.body, '予定のリマインダーがあります');
    assert.equal(n.icon, '/chronoflow-192.png');
    assert.equal(n.silent, false);
  }
  assert.deepEqual(sw.messages, Array(4).fill([home, 'cf:refresh-notifications']));
});

test('click focuses only the home window or opens a fixed notifications fragment', async () => {
  const home = origin + '/?view=day';
  const target = { url: 'https://other.example/' };
  const sw = worker([origin + '/admin', 'https://other.example/', home]);
  await sw.dispatch('notificationclick', target);
  assert.deepEqual(sw.closed, [true]);
  assert.deepEqual(sw.focused, [home]);
  assert.deepEqual(sw.messages, [[home, 'cf:open-notifications']]);
  assert.deepEqual(sw.opened, []);
  for (const other of [worker([]), worker([origin + '/login']), worker([home], true)]) {
    await other.dispatch('notificationclick', target);
    assert.deepEqual(other.opened, ['/#notifications']);
  }
});

test('manifest uses a standalone home and points to matching PNGs', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest').toString());
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone');
  assert.deepEqual(manifest.icons.map(i => i.sizes), ['192x192', '512x512']);
  for (const icon of manifest.icons) {
    const file = read('public' + icon.src);
    assert.equal(file.toString('ascii', 1, 4), 'PNG');
    assert.equal(file.readUInt32BE(16) + 'x' + file.readUInt32BE(20), icon.sizes);
  }
});

test('unusable local push destinations are explained before enrolment or repeated POST', async () => {
  for (const [endpoint, message] of [
    ['https://unknown.example/secret', /配信サービス/],
    ['https://fcm.googleapis.com/unrecognized/secret', /配信先の形式/],
    ['http://web.push.apple.com/secret', /配信先が無効/],
    ['', /配信先が無効/]
  ]) {
    for (const local of [key, null]) {
      const ui = page({ json: { ...value, endpoint }, permission: 'granted', local });
      await flush();
      if (!local) await ui.button.onclick();
      assert.match(ui.text, message);
      assert.match(ui.text, /Safari/);
      assert.doesNotMatch(ui.text, /secret|オンです/);
      assert.equal(ui.button.hidden, true);
      assert.ok(!ui.actions.includes('POST'));
      assert.ok(!ui.actions.includes('unsubscribe'));
    }
  }
});

test('supported endpoints keep the exact destination and omit expirationTime', async () => {
  for (const endpoint of ['https://fcm.googleapis.com/fcm/send/test','https://fcm.googleapis.com/wp/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/a','https://x.notify.windows.com/w/id?wns=1',
    'https://wns2-test.notify.windows.com/w/?token=opaque',
    'https://web.push.apple.com/abc']) {
    const ui = page({json: { ...value, expirationTime: null, endpoint }});
    await flush();
    await ui.button.onclick();
    assert.match(ui.text, /オンです/);
    assert.deepEqual(JSON.parse(ui.calls[1].body).subscription, { ...value, endpoint });
  }
});

test('broken browser JSON keys recover from native bytes, missing keys cannot be posted', async () => {
  const json = {endpoint: value.endpoint, keys: {auth: 'mock'}};
  const ui = page({json, getKey: name => Uint8Array.from(Buffer.from(value.keys[name], 'base64url')).buffer});
  await flush();
  await ui.button.onclick();
  assert.deepEqual(JSON.parse(ui.calls[1].body), { subscription: value });
  const bad = page({json, getKey: () => null});
  await flush();
  await bad.button.onclick();
  assert.match(bad.text, /通知用の鍵/);
  assert.ok(!bad.actions.includes('POST'));
});

test('rejections show only approved messages and never detach existing devices', async () => {
  for (const [code, hint] of [
    ['device_limit', /上限/], ['inactive_account', /アカウント/], ['invalid_keys', /通知用の鍵/],
    ['unsupported_provider', /配信サービス/], ['unsupported_path', /配信先の形式/],
    ['invalid_endpoint', /配信先が無効/], ['<private>', /確認できません/]
  ]) {
    const ui = page({code, response: m => m === 'POST' ? 422 : 200});
    await flush();
    await ui.button.onclick();
    assert.match(ui.text, hint);
    assert.doesNotMatch(ui.text, /private|オンです/);
    assert.deepEqual(ui.actions, ['GET','register','prompt','subscribe','POST']);
  }
});

test('an unanswered permission prompt stops waiting without a late enrolment', async () => {
  let expire, complete;
  const ui = page({ ask: () => new Promise(resolve => { complete = resolve; }),
    setTimer: (fn, ms) => { if (ms > 15000) expire = fn; return 0; } });
  await flush();
  const attempt = ui.button.onclick();
  assert.equal(typeof expire, 'function');
  expire();
  await attempt;
  assert.match(ui.text, /時間内/);
  assert.equal(ui.button.disabled, false);
  complete('granted');
  await flush();
  assert.deepEqual(ui.actions, ['GET', 'register', 'prompt']);
});
