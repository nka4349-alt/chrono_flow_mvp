import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { mountNotifications } from '../../app/javascript/notifications.js';

const read = path => readFileSync(new URL('../../app/' + path, import.meta.url), 'utf8');
const markup = read('views/home/index.html.erb') + read('views/home/_notifications.html.erb');
const styles = read('assets/stylesheets/notifications.css');
const application = read('javascript/application.js');
const settle = () => new Promise(resolve => setImmediate(resolve));

class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag;
    this.children = [];
    this.dataset = {};
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.textContent = '';
    this.open = false;
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this[key] = value; }
  focus() { document.activeElement = this; }
  showModal() { assert(!this.open); this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
  querySelectorAll(tag) {
    return this.children.flatMap(child => child.tag === tag ? [child] : child.querySelectorAll(tag));
  }
  click(target = this) {
    if (target.disabled || target.hidden) return;
    const event = new Event('click');
    Object.defineProperty(event, 'target', { value: target });
    this.dispatchEvent(event);
  }
}

const page = (ids = [], unread = ids.length, more = false) => ({
  notifications: ids.map((id, index) => ({
    id, kind: 'event_reminder',
    created_at: '2026-12-31T10:00:00+09:00',
    read_at: index >= unread ? '2026-12-31T11:00:00+09:00' : null,
    payload: { event_title: 'テスト<' + id + '>', event_start_at: '2027-01-02T12:10:00+09:00' }
  })),
  unread_count: unread, has_more: more
});

function setup(t, { hash = '', hidden = false, width = 1280 } = {}) {
  const ids = new Map();
  for (const [, tag, id, rest] of markup.matchAll(/<(\w+)\b[^>]*?id="(cf-[^"]+)"([^>]*)>/g)) {
    const node = new Element(tag);
    node.hidden = /\bhidden\b/.test(rest);
    node.disabled = /\bdisabled\b/.test(rest);
    ids.set('#' + id, node);
  }
  const get = key => ids.get('#cf-' + key);
  const root = { isConnected: true, querySelector: selector => ids.get(selector) };
  const win = new EventTarget();
  win.innerWidth = width;
  win.location = { hash, pathname: '/', search: '' };
  win.history = { state: {}, replaceState() { win.location.hash = ''; } };
  globalThis.window = win;
  globalThis.document = Object.assign(new EventTarget(), {
    hidden, createElement: tag => new Element(tag)
  });
  const calls = [];
  const api = (path, options) => new Promise((resolve, reject) => {
    calls.push({ path, options, resolve, reject });
    options.signal.addEventListener('abort', () => reject(Error('aborted')));
  });
  t.after(() => {
    document.dispatchEvent(new Event('turbo:before-cache'));
    delete globalThis.document;
    delete globalThis.window;
  });
  const ui = mountNotifications(root, api);
  const finish = async data => { calls.at(-1).resolve(data); await settle(); };
  return { get, root, api, calls, ui, finish };
}

for (const width of [390, 1280]) {
  test('Shared bell and modal at ' + width + 'px (DOM events, no layout)', async t => {
    const { get, calls, ui, root, api, finish } = setup(t, { width });
    assert.equal(mountNotifications(root, api), ui);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, '/api/notifications?limit=20');
    await finish(page([42], 120));
    const bell = get('notifications-open');
    assert.equal(bell.hidden, false);
    assert.equal(bell.disabled, false);
    assert.equal(get('notification-badge').textContent, '99+');
    assert.match(bell['aria-label'], /120件/);
    assert.equal(get('notification-banner').hidden, true);
    bell.click();
    assert.equal(get('notifications').open, true);
    assert.equal(bell['aria-expanded'], 'true');
    await finish(page([42]));
    assert.equal(get('notification-list').children[0].children[0].children[0].textContent, 'テスト<42>');
    assert.equal(get('push-settings').tag, 'div');
    get('notification-close').click();
    assert.equal(bell['aria-expanded'], 'false');
    assert.equal(get('notifications').open, false);
    assert.match(styles, /#cf-notifications-open\s*\{[^}]*display: inline-grid/);
    assert.match(styles, /@media \(max-width: 900px\)[^@]+#cf-notifications-open\s*\{ width: 42px/);
  });
}

test('Hash entry and push event open a single panel, including an empty inbox', async t => {
  const { get, finish, calls } = setup(t, { hash: '#notifications' });
  assert.equal(window.location.hash, '');
  assert.equal(get('notifications').open, true);
  document.dispatchEvent(new Event('cf:open-notifications'));
  assert.equal(calls.length, 1);
  await finish(page());
  assert.match(get('notification-status').textContent, /まだ通知/);
  assert.equal(get('notification-all').disabled, true);
  get('notification-close').click();
  document.dispatchEvent(new Event('cf:open-notifications'));
  assert.equal(get('notifications').open, true);
});

const reminderPush = id => ({ tag: 'cf-' + id, title: 'ChronoFlow', body: '予定のリマインダーがあります' });
const received = row => row.querySelectorAll('span').some(node => node.textContent === 'この端末で受信を確認');

test('Open inbox matches only this account’s reminder rows against one device snapshot', async t => {
  const { get, calls, finish } = setup(t);
  let snapshots = 0;
  let displayed = [
    reminderPush(41), reminderPush(42), reminderPush(420), reminderPush(99),
    { ...reminderPush(43), body: 'unrelated' }, { ...reminderPush(44), title: 'other' }
  ];
  window.navigator = { serviceWorker: { async getRegistration() {
    return { async getNotifications() { snapshots++; return displayed; } };
  } } };
  const data = page([41, 42, 43, 44, 4]);
  data.notifications[0].kind = 'message';
  await finish(data);
  assert.equal(snapshots, 0);
  const list = get('notification-list');
  get('notifications-open').click();
  await finish(data);
  assert.equal(snapshots, 1);
  assert.deepEqual(list.children.map(received), [false, true, false, false, false]);
  assert.equal(get('notification-badge').textContent, '5');
  displayed = [];
  get('notification-reload').click();
  await finish(data);
  assert.equal(snapshots, 2);
  assert.equal(list.children.some(received), false);
  assert.deepEqual(calls.map(call => call.path), Array(3).fill('/api/notifications?limit=20'));
});

test('A slow device check neither blocks refresh nor paints a stale receipt after refresh or close', async t => {
  const { get, finish } = setup(t, { hash: '#notifications' });
  const waiting = [];
  window.navigator = { serviceWorker: { async getRegistration() {
    return { getNotifications: () => new Promise(resolve => waiting.push(resolve)) };
  } } };
  const list = get('notification-list');
  await finish(page([12]));
  assert.equal(get('notification-reload').disabled, false);
  get('notification-reload').click();
  await finish(page([12]));
  waiting[1]([]);
  waiting[0]([reminderPush(12)]);
  await settle();
  assert.equal(list.children.some(received), false);
  get('notification-reload').click();
  await finish(page([12]));
  get('notification-close').click();
  waiting[2]([reminderPush(12)]);
  await settle();
  assert.equal(list.children.some(received), false);
});

test('Unsupported, failed or stale device lookups leave the inbox usable without claiming receipt', async t => {
  const { get, finish } = setup(t, { hash: '#notifications' });
  let registration = { getNotifications: async () => [reminderPush(6)] };
  window.navigator = { serviceWorker: { getRegistration: async () => registration } };
  await finish(page([6]));
  const list = get('notification-list');
  assert.equal(received(list.children[0]), true);
  get('notification-close').click();
  assert.equal(received(list.children[0]), false);
  get('notifications-open').click();
  registration = {};
  await finish(page([6]));
  assert.equal(received(list.children[0]), false);
  registration = { async getNotifications() { throw new Error('unavailable'); } };
  get('notification-reload').click();
  await finish(page([6]));
  assert.equal(received(list.children[0]), false);
  assert.equal(get('notification-status').textContent, '');
  assert.equal(get('notification-reload').disabled, false);
});

test('No background traffic while hidden, no stale updates across Turbo visits', async t => {
  const { get, calls, finish, root, api } = setup(t, { hidden: true });
  document.dispatchEvent(new Event('cf:refresh-notifications'));
  assert.equal(calls.length, 0);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await finish(page([8]));
  document.dispatchEvent(new Event('cf:refresh-notifications'));
  const latest = page([9, 8]);
  latest.notifications[0].kind = 'message';
  await finish(latest);
  const toast = get('notification-toast');
  assert.equal(get('notification-banner').hidden, false);
  assert.doesNotMatch(get('notification-banner-message').textContent, /テスト/);
  toast.click();
  assert.equal(get('notifications').open, true);
  document.dispatchEvent(new Event('turbo:before-cache'));
  assert.equal(calls.at(-1).options.signal.aborted, true);
  assert.equal(get('notification-list').children.length, 0);
  assert.equal(get('notifications').open, false);
  assert.equal(root._cfNotifications, undefined);
  mountNotifications(root, api);
  await finish(page([10]));
  document.dispatchEvent(new Event('cf:refresh-notifications'));
  assert.equal(calls.length, 5);
});

test('Banner preview closes the dialog without sending, changing permissions or marking read', async t => {
  const { get, calls, finish } = setup(t, { hash: '#notifications' });
  await finish(page([10]));
  assert.match(markup, /src="\/chronoflow-192.png"/);
  assert.match(markup, /表示を試す/);
  assert.match(styles, /prefers-reduced-motion/);
  assert.match(styles, /safe-area-inset-top/);
  get('notification-preview').click();
  assert.equal(get('notifications').open, false);
  assert.equal(get('notification-banner').hidden, false);
  assert.match(get('notification-banner-message').textContent, /表示例/);
  assert.match(get('notification-banner-time').textContent, /^\d\d:\d\d$/);
  assert.equal(get('notification-badge').textContent, '1');
  assert.equal(calls.length, 1);
  get('notification-dismiss').click();
  assert.equal(get('notification-banner').hidden, true);
  assert.equal(calls.length, 1);
  get('notifications-open').click();
  await finish(page([10]));
  get('notification-preview').click();
  get('notification-toast').click();
  assert.equal(get('notifications').open, true);
  assert.equal(get('notification-banner').hidden, true);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => !call.options.method));
});

test('A fresh foreground reminder shows one privacy-safe banner, never the initial list or old rows', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { get, finish } = setup(t);
  const banner = get('notification-banner');
  const message = get('notification-banner-message');
  await finish(page([17]));
  assert.equal(banner.hidden, true);
  t.mock.timers.tick(30_000);
  await finish(page([19, 18, 17]));
  assert.equal(banner.hidden, false);
  assert.equal(message.textContent, '予定のリマインダーがあります');
  assert.equal(get('notification-badge').textContent, '3');
  t.mock.timers.tick(8_000);
  assert.equal(banner.hidden, true);
  t.mock.timers.tick(22_000);
  await finish(page([19, 18, 17]));
  assert.equal(banner.hidden, true);
  t.mock.timers.tick(30_000);
  await finish(page([20], 0));
  assert.equal(banner.hidden, true);
  t.mock.timers.tick(30_000);
  await finish(page([21]));
  assert.equal(banner.hidden, false);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(banner.hidden, true);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await finish(page([22]));
  assert.equal(banner.hidden, true);
});

const pushRefresh = tag => document.dispatchEvent(new CustomEvent('cf:refresh-notifications', { detail: { tag } }));

test('Only the matching worker receipt suppresses a reminder, without hiding other notifications', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { get, finish } = setup(t);
  await finish(page());
  pushRefresh('cf-12');
  await finish(page([12]));
  assert.equal(get('notification-banner').hidden, true);
  pushRefresh('cf-12');
  await finish(page([13]));
  assert.equal(get('notification-banner').hidden, false);
  pushRefresh('cf-12');
  await finish(page([13]));
  assert.equal(get('notification-banner').hidden, false);
  pushRefresh('cf-13');
  await finish(page([13]));
  assert.equal(get('notification-banner').hidden, true);
  get('push-settings').dataset.pushActive = 'true';
  t.mock.timers.tick(30_000);
  const mixed = page([15, 14]);
  mixed.notifications[1].kind = 'friend_request';
  mixed.notifications[1].payload.from_user_name = 'Private';
  await finish(mixed);
  assert.equal(get('notification-banner').hidden, false);
  assert.equal(get('notification-banner-message').textContent, '新しい通知があります');
  get('notification-dismiss').click();
  assert.equal(get('notification-badge').textContent, '2');
});

test('An active subscription is not proof of delivery; only an exact device receipt counts', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { get, finish } = setup(t);
  get('push-settings').dataset.pushActive = 'true';
  let notices = [reminderPush(41)];
  window.navigator = { serviceWorker: { getRegistration: async () => ({
    getNotifications: async () => notices
  }) } };
  await finish(page());
  pushRefresh();
  await finish(page([41]));
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(get('notification-banner').hidden, true);
  notices = [reminderPush(43), { ...reminderPush(42), title: 'Other' },
    { ...reminderPush(42), body: 'Other' }, reminderPush(420)];
  pushRefresh('cf-43');
  await finish(page([43, 42, 41]));
  assert.equal(get('notification-banner').hidden, true);
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(get('notification-banner').hidden, false);
  assert.equal(get('notification-banner-message').textContent, '予定のリマインダーがあります');
});

test('Missing, failed or stalled device checks fall back to a banner after a short grace period', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { get, finish } = setup(t);
  get('push-settings').dataset.pushActive = 'true';
  await finish(page());
  let id = 50;
  for (const serviceWorker of [undefined, { async getRegistration() { throw new Error('unavailable'); } },
    { getRegistration: () => new Promise(() => {}) }]) {
    window.navigator = { serviceWorker };
    pushRefresh();
    await finish(page([++id]));
    assert.equal(get('notification-banner').hidden, true);
    t.mock.timers.tick(1500);
    await settle();
    t.mock.timers.tick(1000);
    await settle();
    assert.equal(get('notification-banner').hidden, false);
    get('notification-dismiss').click();
  }
});

test('An OS receipt for the next row cannot displace an earlier, still pending reminder', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { get, finish } = setup(t);
  get('push-settings').dataset.pushActive = 'true';
  await finish(page());
  pushRefresh();
  await finish(page([81]));
  t.mock.timers.tick(500);
  pushRefresh('cf-82');
  await finish(page([82, 81]));
  t.mock.timers.tick(1200);
  await settle();
  assert.equal(get('notification-banner').hidden, false);
  pushRefresh('cf-82');
  await finish(page([82, 81]));
  assert.equal(get('notification-banner').hidden, false);
  pushRefresh('cf-81');
  await finish(page([82, 81]));
  assert.equal(get('notification-banner').hidden, true);
});

test('A matching push during grace, a read, hiding the page or opening the inbox cancel pending alerts', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { get, finish } = setup(t);
  get('push-settings').dataset.pushActive = 'true';
  await finish(page());
  const noAlert = async () => {
    t.mock.timers.tick(2500);
    await settle();
    assert.equal(get('notification-banner').hidden, true);
  };
  pushRefresh();
  await finish(page([61]));
  pushRefresh('cf-61');
  await finish(page([61]));
  await noAlert();
  pushRefresh();
  await finish(page([62]));
  pushRefresh();
  await finish(page([62], 0));
  await noAlert();
  pushRefresh();
  await finish(page([63]));
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await finish(page([63]));
  await noAlert();
  pushRefresh();
  await finish(page([64]));
  get('notifications-open').click();
  get('notification-close').click();
  await finish(page([64]));
  await noAlert();
});

test('An expired session clears a visible banner and stops further requests', async t => {
  const { get, calls, finish } = setup(t, { hash: '#notifications' });
  await finish(page());
  get('notification-preview').click();
  assert.equal(get('notification-banner').hidden, false);
  document.dispatchEvent(new Event('cf:refresh-notifications'));
  calls.at(-1).reject(Object.assign(new Error('signed out'), { status: 401 }));
  await settle();
  assert.equal(get('notification-banner').hidden, true);
  assert.equal(get('notification-badge').hidden, true);
  document.dispatchEvent(new Event('cf:refresh-notifications'));
  assert.equal(calls.length, 2);
});

test('Signing out while the inbox refreshes ignores a late response and hides the preview', async t => {
  const { get, calls, finish } = setup(t, { hash: '#notifications' });
  await finish(page([10]));
  get('notification-preview').click();
  document.dispatchEvent(new Event('cf:refresh-notifications'));
  const logout = new Event('submit');
  Object.defineProperty(logout, 'target', { value: { matches: selector => selector.includes('form.cf-mobile-menu-form') } });
  document.dispatchEvent(logout);
  assert.equal(calls.at(-1).options.signal.aborted, true);
  await finish(page([11]));
  assert.equal(get('notification-banner').hidden, true);
  assert.equal(get('notification-list').children.length, 0);
});

test('Reloading the open inbox and closing it before the reply does not replay alerts', async t => {
  const { get, finish } = setup(t, { hash: '#notifications' });
  await finish(page([10]));
  get('notification-reload').click();
  get('notification-close').click();
  await finish(page([11]));
  assert.equal(get('notification-banner').hidden, true);
  assert.equal(get('notification-badge').textContent, '1');
});

test('A read beyond the first page stays read when the inbox refreshes', async t => {
  const { get, calls, finish } = setup(t, { hash: '#notifications' });
  await finish(page([20, 19], 3, true));
  const more = get('notification-more');
  more.click();
  assert.equal(calls.at(-1).path, '/api/notifications?limit=20&before_id=19');
  await finish(page([18], 3, false));
  assert.equal(more.hidden, true);
  const list = get('notification-list');
  const last = list.querySelectorAll('button').at(-1);
  list.click(last);
  list.click(last);
  assert.equal(calls.length, 3);
  assert.equal(calls.at(-1).path, '/api/notifications/18/read');
  assert.equal(calls.at(-1).options.method, 'PATCH');
  await finish({ ok: true, unread_count: 2 });
  await finish(page([20, 19], 2, true));
  assert.equal(list.children.length, 3);
  assert.equal(list.children[2].className, 'is-read');
  assert.equal(more.hidden, true);
});

test('Mark-all uses the displayed upper bound and retains newer messages', async t => {
  const { get, calls, finish } = setup(t, { hash: '#notifications' });
  await finish(page([30, 29], 2));
  get('notification-all').click();
  const req = calls.at(-1);
  assert.equal(req.path, '/api/notifications/read_all');
  assert.equal(req.options.method, 'PATCH');
  assert.deepEqual(req.options.body, { through_id: 30 });
  await finish({ ok: true, unread_count: 1 });
  await finish(page([31, 30, 29], 1));
  assert.equal(get('notification-badge').textContent, '1');
  assert.equal(get('notification-list').querySelectorAll('button').length, 1);
});

test('Inbox read failure keeps unread badge, then reload recovers', async t => {
  const { get, calls, finish } = setup(t);
  await finish(null);
  assert.match(get('notification-status').textContent, /取得できません/);
  get('notification-reload').click();
  await finish(page([30]));
  get('notification-all').click();
  calls.at(-1).reject(new Error('timeout'));
  await settle();
  assert.equal(get('notification-badge').textContent, '1');
  assert.equal(get('notification-all').disabled, false);
  assert.match(get('notification-status').textContent, /既読にできません/);
  get('notification-reload').click();
  await finish(page([30], 0));
  assert.equal(get('notification-badge').hidden, true);
});

test('New events have guidance only, obsolete reminder responses are ignored', async t => {
  const { get, calls, ui, finish } = setup(t);
  await finish(page());
  ui.setEvent(null);
  assert.equal(calls.length, 1);
  assert.match(get('reminder-status').textContent, /保存してから/);
  assert.equal(get('reminder-controls').hidden, true);
  get('ev-start').value = '2090-01-01T11:00';
  ui.setEvent(7);
  const old = calls.at(-1);
  ui.setEvent(8);
  await finish({ reminders: [{ id: 8, status: 'cancelled' }, { id: 9, status: 'delivered' }] });
  old.resolve({ reminders: [{ id: 7, status: 'pending' }] });
  await settle();
  assert.equal(get('reminder-list').children.length, 0);
  assert.equal(get('reminder-controls').hidden, false);
});

test('Reminder at start sends zero, ignores repeats and cancellation removes the row', async t => {
  const { get, calls, ui, finish } = setup(t);
  await finish(page());
  const start = get('ev-start');
  start.value = '2090-04-10T12:00';
  ui.setEvent(17);
  await finish({ reminders: [] });
  get('reminder-offset').value = '0';
  get('reminder-offset').dispatchEvent(new Event('change'));
  const add = get('reminder-add');
  add.click();
  add.click();
  assert.equal(calls.length, 3);
  assert.equal(calls.at(-1).path, '/api/events/17/reminders');
  assert.equal(calls.at(-1).options.method, 'POST');
  assert.deepEqual(calls.at(-1).options.body, { minutes_before: 0 });
  const reminder = { id: 5, event_id: 17, status: 'pending', remind_at: new Date(start.value).toISOString() };
  await finish({ reminder });
  assert.equal(add.disabled, true);
  const list = get('reminder-list');
  assert.equal(list.children.length, 1);
  list.click(list.querySelectorAll('button')[0]);
  assert.equal(calls.at(-1).path, '/api/event_reminders/5');
  assert.equal(calls.at(-1).options.method, 'DELETE');
  await finish({ ok: true, reminder: { ...reminder, status: 'cancelled' } });
  assert.equal(list.children.length, 0);
  assert.equal(add.disabled, false);
});

test('All-day reminders use the server anchor and handle a concurrent delivery', async t => {
  const { get, ui, finish } = setup(t);
  await finish(page());
  const start = '2090-03-01T00:00';
  const anchor = '2090-03-01T09:00';
  get('ev-start').value = start;
  get('ev-all-day').checked = true;
  ui.setEvent(8);
  const reminder = { id: 2, event_id: 8, status: 'pending', remind_at: '2090-03-01T08:50' };
  await finish({ anchor_at: anchor, reminders: [reminder] });
  assert.equal(get('reminder-at-start').textContent, '09:00');
  assert.match(get('reminder-label').textContent, /09:00基準/);
  assert.equal(get('reminder-add').disabled, true);
  const list = get('reminder-list');
  list.click(list.querySelectorAll('button')[0]);
  await finish({ ok: true, reminder: { ...reminder, status: 'delivered' } });
  assert.match(get('reminder-status').textContent, /通知済み/);
  assert.equal(list.children.length, 0);
});

test('Reminder recoverable failure, changed event time and past time', async t => {
  const { get, calls, ui, finish } = setup(t);
  await finish(page());
  const start = get('ev-start');
  start.value = '2090-01-05T09:00';
  ui.setEvent(6);
  calls.at(-1).reject(new Error('timeout'));
  await settle();
  get('reminder-retry').click();
  await finish({ reminders: [] });
  const add = get('reminder-add');
  assert.equal(add.disabled, false);
  start.value = '2090-01-05T10:00';
  start.dispatchEvent(new Event('input'));
  assert.equal(add.disabled, true);
  assert.match(get('reminder-status').textContent, /保存/);
  start.value = '2020-01-01T10:00';
  ui.setEvent(6);
  await finish({ reminders: [] });
  assert.equal(add.disabled, true);
  assert.match(get('reminder-status').textContent, /過ぎて/);
});

test('Archived or dismissed AI cards do not claim a reminder, addition or change', () => {
  const start = application.indexOf('  function aiRecommendationDoneMessage(');
  const end = application.indexOf('  function renderAiConversation(', start);
  const context = {};
  vm.runInNewContext(application.slice(start, end), context);
  for (const kind of ['draft_event', 'event_reminder', 'event_update', 'event_delete', 'memory_save']) {
    for (const status of ['archived', 'dismissed']) {
      assert.match(context.aiRecommendationDoneMessage(kind, { recommendation: { status } }), /操作は行われませんでした/);
    }
  }
  assert.equal(context.aiRecommendationDoneMessage('event_reminder', { reminder: { id: 6 } }), 'リマインダーを追加しました');
});
