import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../app/javascript/application.js', import.meta.url), 'utf8');
function slice(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
}

function element() {
  const listeners = {};
  return {
    children: [], style: {}, dataset: {}, attributes: {}, value: '', disabled: false,
    addEventListener(type, callback) { (listeners[type] ||= []).push(callback); },
    fire(type, event) { return Promise.all((listeners[type] || []).map(fn => fn(event))); },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute(key, value) { this.attributes[key] = value; },
    appendChild(child) { this.children.push(child); child.parentNode = this; },
    remove() { this.parentNode.children = this.parentNode.children.filter(child => child !== this); },
    get innerHTML() { return this.markup || ''; },
    set innerHTML(value) { this.markup = value; this.children = []; },
    html() { return this.innerHTML + this.children.map(child => child.html()).join(''); },
    focus() {}
  };
}

function setup() {
  const input = element(), form = element(), bar = element(), output = element(), refresh = element();
  const requests = [], alerts = [], confirms = [];
  const document = Object.assign(element(), { querySelector: () => null, createElement: element });
  form.parentNode = { insertBefore(error) { form.error = error; } };
  const context = vm.createContext({
    chatInputEl: input, chatFormEl: form, chatSubmitBtnEl: element(), chatMessagesEl: output, chatErrorEl: null,
    chatMinimizeBtnEl: null, aiRefreshBtnEl: refresh, aiLoadSeq: 0, aiSeededScopes: new Set(),
    mode: 'home', activeChatTab: 'ai', chatContext: { type: 'none' }, chatSendInProgress: false,
    document, URLSearchParams, root: element(), calendar: null, chatBarElement: () => bar,
    isMobileLayout: () => false, syncMobileActiveState() {}, closeMobilePanels() {},
    scrollChatToLatest() {}, requestAnimationFrame(callback) { callback(); },
    alert: text => alerts.push(text), window: { confirm(text) { confirms.push(text); return false; } },
    console: { error() {} },
    fetch(path, options) {
      return new Promise((resolve, reject) => {
        requests.push({
          path, body: options.body && JSON.parse(options.body), reject,
          finish(data, status = 200, type = 'application/json') {
            resolve({
              ok: status >= 200 && status < 300, status, headers: { get: () => type },
              async json() { if (data instanceof Error) throw data; return data; }
            });
          }
        });
      });
    }
  });

  // Exercise the real listeners, without starting the calendar or making a network request.
  vm.runInContext([
    slice('function getCsrfToken()', 'function cfBootHome()'),
    slice('  function resizeChatInput()', '  function scrollChatToLatest()'),
    slice('  function expandChatComposer()', '  async function loadShareRequests()'),
    slice("  document.addEventListener('keydown', (e) => {", '  const notifications = mountNotifications('),
    slice("  if (chatFormEl) {\n    chatFormEl.addEventListener('focusin'", '  function maybeCollapseExpandedChat('),
    slice('  // ---- chat ----', '  async function renderActiveChatPanel('),
    slice("  if (aiRefreshBtnEl) {\n    aiRefreshBtnEl.addEventListener", '  // ---- calendar ----')
  ].join('\n'), context);

  const buttons = ['accept', 'later', 'dismiss'].map(action => Object.assign(element(), {
    dataset: { aiRecAction: action, aiRecId: '31' },
    closest(selector) { return selector === '[data-ai-rec-action]' ? this : card; }
  }));
  const card = Object.assign(element(), { closest: () => null, querySelectorAll: () => buttons });
  card.dataset.recommendationKind = 'draft_event';
  output.querySelector = () => card;
  output.appendChild(card);
  function write(value) { input.value = value; input.fire('input'); }
  return {
    input, form, bar, document, output, refresh, context, requests, alerts, confirms, buttons, write,
    click: index => output.fire('click', { target: buttons[index] }),
    submit(value) { write(value); return form.fire('submit', { preventDefault() {} }); }
  };
}

const settle = () => new Promise(resolve => setImmediate(resolve));
const reply = body => ({ messages: [{ role: 'assistant', body }], recommendations: [] });

for (const [name, data, type] of [
  ['invalid JSON', new SyntaxError('truncated')],
  ['HTML', null, 'text/html'],
  ['missing conversation', {}],
  ['malformed messages', { messages: [{}], recommendations: [] }],
  ['empty response', { messages: [], recommendations: [] }]
]) {
  test('UI-04/05: preserve the draft on a 200 response with ' + name, async () => {
    const ui = setup();
    const pending = ui.submit('明日15時のテスト');
    ui.requests[0].finish(data, 200, type);
    await pending;
    assert.equal(ui.input.value, '明日15時のテスト');
    assert.equal(ui.context.chatSubmitBtnEl.disabled, false);
    assert.match(ui.form.error.textContent, /送信に失敗/);
  });
}

test('UI-06: a previous reply cannot clear a subsequent draft', async () => {
  const ui = setup();
  const pending = ui.submit('会議A');
  ui.write('次の下書きB');
  ui.requests[0].finish(reply('会議Aの候補'));
  await pending;
  assert.match(ui.output.html(), /会議Aの候補/);
  assert.equal(ui.input.value, '次の下書きB');
  assert.equal(ui.context.chatSubmitBtnEl.disabled, false);
});

test('UI-10: IME Escape does not close the composer, normal Escape still closes it', () => {
  const ui = setup();
  ui.input.fire('focus');
  for (const props of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const node of [ui.form, ui.document]) node.fire('keydown', { key: 'Escape', ...props });
    assert.equal(ui.bar.attributes['aria-expanded'], 'true');
  }
  ui.document.fire('keydown', { key: 'Escape' });
  assert.equal(ui.bar.attributes['aria-expanded'], 'false');
});

test('UI-16: serialize actions per recommendation and release all controls on failure', async () => {
  const ui = setup();
  ui.click(0);
  ui.click(2);
  assert.equal(ui.requests.length, 1);
  assert.ok(ui.buttons.every(button => button.disabled));
  ui.requests[0].reject(new Error('offline'));
  await settle();
  assert.ok(ui.buttons.every(button => !button.disabled));
  ui.click(1);
  assert.match(ui.requests[1].path, /feedback$/);
  ui.requests[1].reject(new Error('offline'));
  await settle();
});

for (const kind of ['load', 'refresh']) {
  test('UI-18/19: ignore stale ' + kind + ' after a successful send', async () => {
    const ui = setup();
    if (kind === 'load') ui.context.loadAiConversation();
    else ui.refresh.fire('click');
    const pending = ui.submit('明日の会議');
    ui.requests[1].finish(reply('新しい応答'));
    await pending;
    ui.requests[0].finish(reply('古い応答'));
    await settle();
    assert.match(ui.output.html(), /新しい応答/);
    assert.doesNotMatch(ui.output.html(), /古い応答/);
  });
}

test('UI-20: remove the loading indicator after a failed refresh and retain the conversation', async () => {
  const ui = setup();
  ui.context.renderAiConversation(reply('元の会話'));
  ui.refresh.fire('click');
  assert.match(ui.output.html(), /更新中/);
  ui.requests[0].reject(new Error('offline'));
  await settle();
  assert.match(ui.alerts[0], /更新に失敗/);
  assert.doesNotMatch(ui.output.html(), /更新中/);
  assert.match(ui.output.html(), /元の会話/);
});

test('An old refresh failure cannot interrupt a new send or replace its result', async () => {
  const ui = setup();
  ui.refresh.fire('click');
  const pending = ui.submit('テスト');
  assert.equal(ui.refresh.disabled, true);
  ui.requests[0].reject(new Error('offline'));
  await settle();
  assert.equal(ui.alerts.length, 0);
  assert.doesNotMatch(ui.output.html(), /更新中/);
  ui.requests[1].finish(reply('新しい応答'));
  await pending;
  assert.equal(ui.refresh.disabled, false);
  assert.match(ui.output.html(), /新しい応答/);
});

test('A late response must stay in its own chat scope', async () => {
  const ui = setup();
  const pending = ui.submit('個人の会議');
  Object.assign(ui.context, { mode: 'group', selectedGroupId: 2, groupsCache: [] });
  ui.write('グループの下書き');
  ui.requests[0].finish(reply('個人への回答'));
  await pending;
  assert.doesNotMatch(ui.output.html(), /個人への回答/);
  assert.equal(ui.input.value, 'グループの下書き');
});

const conflict = { code: 'conflict', error: '予定が重なります。追加しますか？', confirmation_token: 'first' };

test('S12: no retry or success alert on an existing duplicate', async () => {
  const ui = setup();
  ui.click(0);
  ui.requests[0].finish({ error: '同じ予定があります。', code: 'duplicate' }, 409);
  await settle();
  assert.deepEqual(ui.alerts, ['同じ予定があります。']);
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.confirms.length, 0);
});

test('S13: cancelling a conflict prompt leaves the card and sends no additional request', async () => {
  const ui = setup();
  ui.click(0);
  ui.requests[0].finish(conflict, 409);
  await settle();
  assert.deepEqual(ui.confirms, [conflict.error]);
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.output.children.length, 1);
  assert.equal(ui.alerts.length, 0);
});

test('S13: one explicit confirmation applies only to the reported conflict', async () => {
  const ui = setup();
  ui.context.window.confirm = text => { ui.confirms.push(text); return true; };
  ui.click(0);
  ui.requests[0].finish(conflict, 409);
  await settle();
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.requests[0].path, ui.requests[1].path);
  assert.deepEqual(ui.requests[1].body, { confirmation_token: 'first' });
  ui.requests[1].finish({ ...conflict, confirmation_token: 'changed' }, 409);
  await settle();
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.confirms.length, 1);
  assert.equal(ui.output.children.length, 1);
  assert.match(ui.alerts[0], /再度|もう一度/);
});

test('S13: a successful confirmation removes only the submitted card', async () => {
  const ui = setup();
  ui.context.window.confirm = () => true;
  ui.click(0);
  ui.requests[0].finish(conflict, 409);
  await settle();
  ui.requests[1].finish({
    ok: true, recommendation: { id: 31, status: 'accepted_copy' }, event: { id: 8 }, events: [{ id: 8 }]
  });
  await settle();
  assert.deepEqual(ui.alerts, ['予定に追加しました']);
  assert.equal(ui.output.children.length, 0);
  assert.equal(ui.requests.length, 2);
});
