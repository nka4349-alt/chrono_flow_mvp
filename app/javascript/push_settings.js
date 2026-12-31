// Push is opt-in per browser. A local subscription alone never means this account is enrolled.
const settingsUrl = '/api/push_subscription';
let active;

function decodeKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{87}=?$/.test(value)) throw new Error();
  const raw = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  if (raw.length !== 65 || raw.charCodeAt(0) !== 4) throw new Error();
  return Uint8Array.from(raw, char => char.charCodeAt(0));
}

function matchesKey(subscription, key) {
  const previous = new Uint8Array(subscription.options?.applicationServerKey);
  return previous.length === key.length && previous.every((byte, i) => byte === key[i]);
}

function unsupportedReason() {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios && !navigator.standalone && !window.matchMedia('(display-mode: standalone)').matches) {
    return 'iPhone・iPadでは、Safariの共有メニューから「ホーム画面に追加」し、追加したアイコンから開いてください。';
  }
  if (!window.isSecureContext) return '端末への通知にはHTTPS接続が必要です。';
  if (!navigator.serviceWorker || !window.PushManager || !window.Notification) {
    return 'このブラウザではプッシュ通知を利用できません。アプリ内で通知を確認してください。';
  }
}

function bootPush() {
  const root = document.getElementById('cf-push-settings');
  if (root && root === active?.root) return;
  stopPush();
  if (!root) return;

  const controller = new AbortController();
  active = { root, controller };
  const csrf = document.querySelector('meta[name="csrf-token"]')?.content;
  const current = () => !controller.signal.aborted && root.isConnected;
  function requireSession() {
    if (!current() || !csrf || csrf !== document.querySelector('meta[name="csrf-token"]')?.content) {
      throw Object.assign(new Error(), { status: 401 });
    }
  }
  const title = document.createElement('strong');
  title.textContent = 'この端末への通知';
  const status = document.createElement('p');
  status.className = 'cf-muted';
  status.setAttribute('role', 'status');
  const action = document.createElement('button');
  const stop = document.createElement('button');
  for (const button of [action, stop]) {
    button.type = 'button';
    button.className = 'cf-btn small';
    button.hidden = true;
  }
  root.replaceChildren(title, status, action, stop);

  let subscribed = false;
  let busy = false;
  let manager;
  let key;

  function display(message, label, task) {
    status.textContent = message;
    action.hidden = !task;
    action.textContent = label || '';
    action.onclick = task ? () => run(task) : null;
    stop.hidden = !subscribed;
    stop.textContent = 'オフにする';
    stop.onclick = () => run(disable);
  }

  async function run(task) {
    if (!current() || busy) return;
    busy = true;
    action.disabled = stop.disabled = true;
    status.textContent = task === check ? '設定を確認しています…' : '設定を変更しています…';
    try {
      await task();
    } catch (error) {
      if (!current()) return;
      if (error?.status === 401 || error?.status === 403) {
        display('ログイン状態を確認できません。ページを再読み込みしてください。');
        stop.hidden = true;
      } else if (error?.status === 422) {
        display('端末の登録を確認できません。ページを再読み込みし、登録台数やブラウザの設定を確認してください。', '再確認', check);
      } else if (error?.status === 409) {
        display('別のアカウントで登録済みです。元のアカウントで通知をオフにしたあと、もう一度お試しください。', '再確認', check);
      } else if (window.Notification?.permission === 'denied' && task === enable) {
        denied();
      } else {
        display('通知設定を確認できませんでした。接続を確認して再試行してください。', '再試行', check);
      }
    } finally {
      busy = false;
      action.disabled = stop.disabled = false;
    }
  }

  async function api(method, subscription) {
    if (!current()) throw new Error();
    const headers = { Accept: 'application/json' };
    if (method !== 'GET') {
      requireSession();
      headers['X-CSRF-Token'] = csrf;
    }
    if (subscription) headers['Content-Type'] = 'application/json';
    const request = new AbortController();
    const abort = () => request.abort();
    controller.signal.addEventListener('abort', abort);
    const timer = setTimeout(abort, 15000);
    try {
      const response = await fetch(settingsUrl, {
        method, headers, body: subscription ? JSON.stringify({ subscription: subscription.toJSON() }) : undefined,
        signal: request.signal, mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error'
      });
      if (!response.ok) throw Object.assign(new Error(), { status: response.status });
      const data = await response.json();
      if (!current() || (method !== 'GET' && data?.ok !== true)) throw new Error();
      return data;
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', abort);
    }
  }

  function denied() {
    display('通知がブロックされています。端末やブラウザの設定で通知を許可してください。', '再確認', check);
  }

  async function check() {
    const reason = unsupportedReason();
    if (reason) return display(reason);
    const data = await api('GET');
    if (typeof data?.subscribed !== 'boolean' || typeof data.configured !== 'boolean') throw new Error();
    subscribed = data.subscribed;
    if (!data.configured) return display('現在、端末への通知は未設定です。アプリ内で通知を確認できます。', '再確認', check);
    if (Notification.permission === 'denied') return denied();
    key = decodeKey(data.public_key);
    // Install ahead of the button press. The permission prompt must run inside the user's click.
    let timer;
    try {
      const registration = await Promise.race([
        navigator.serviceWorker.register('/chronoflow-sw.js', { scope: '/' })
          .then(() => navigator.serviceWorker.ready),
        new Promise((_, reject) => { timer = setTimeout(reject, 15000, new Error()); })
      ]);
      manager = registration.pushManager;
    } finally {
      clearTimeout(timer);
    }
    if (!current()) return;
    const local = await manager.getSubscription();
    if (subscribed && local && matchesKey(local, key) && Notification.permission === 'granted') {
      display('オンです。予定の内容は通知に表示しません。');
    } else if (subscribed) {
      display('この端末で通知を受け取るには再登録が必要です。', '登録を更新', enable);
    } else if (local) {
      display('ブラウザに以前の登録が残っています。現在のアカウントで登録を確認すると、通知をオフにできます。', 'このアカウントで有効にする', enable);
    } else {
      display('オフです。予定の内容は通知に表示しません。', 'オンにする', enable);
    }
  }

  async function enable() {
    requireSession();
    const permission = Notification.permission === 'default' ?
      await Notification.requestPermission() : Notification.permission;
    if (!current()) return;
    if (permission === 'denied') return denied();
    if (permission !== 'granted') return display('通知は許可されませんでした。', 'もう一度試す', enable);

    let local = await manager.getSubscription();
    requireSession();
    if (local && !matchesKey(local, key)) {
      if (!await local.unsubscribe() && await manager.getSubscription()) throw new Error();
      local = null;
    }
    requireSession();
    local ||= await manager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await api('POST', local);
    subscribed = true;
    display('オンです。予定の内容は通知に表示しません。');
  }

  async function disable() {
    // Do not discard the browser endpoint if the server failed to remove it.
    await api('DELETE');
    subscribed = false;
    try {
      const registration = await navigator.serviceWorker.getRegistration('/');
      const local = await registration?.pushManager.getSubscription();
      requireSession();
      if (local && !await local.unsubscribe() && await registration.pushManager.getSubscription()) throw new Error();
    } catch {
      if (!current()) return;
      display('配信を停止しました。ブラウザの登録解除に失敗したため、端末の通知設定もご確認ください。', '再確認', check);
      return;
    }
    await check();
  }

  run(check);
}

function stopPush() {
  active?.controller.abort();
  active?.root.replaceChildren();
  active = undefined;
}

document.addEventListener('DOMContentLoaded', bootPush);
document.addEventListener('turbo:load', bootPush);
document.addEventListener('turbo:before-cache', stopPush);
document.addEventListener('turbo:before-render', stopPush);
window.addEventListener('pagehide', stopPush);
window.addEventListener('pageshow', bootPush);
if (document.readyState !== 'loading') bootPush();

navigator.serviceWorker?.addEventListener('message', event => {
  if (event.origin !== location.origin || event.source?.scriptURL !== location.origin + '/chronoflow-sw.js') return;
  const type = event.data?.type;
  if (type === 'cf:open-notifications' || type === 'cf:refresh-notifications') {
    document.dispatchEvent(new CustomEvent(type));
  }
});
