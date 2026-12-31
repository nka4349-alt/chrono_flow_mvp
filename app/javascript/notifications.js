const PAGE_SIZE = 20;
const POLL_MS = 30_000;
const bannerClock = new Intl.DateTimeFormat('ja-JP', {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const formatter = new Intl.DateTimeFormat('ja-JP', {
  year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

function dateText(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? formatter.format(date) : '';
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  return node;
}

async function displayedReminders() {
  const tags = new Set();
  try {
    const registration = await window.navigator?.serviceWorker?.getRegistration?.('/');
    const notifications = await registration?.getNotifications?.();
    if (Array.isArray(notifications)) {
      for (const notice of notifications) {
        if (notice?.title === 'ChronoFlow' && notice.body === '予定のリマインダーがあります') tags.add(notice.tag);
      }
    }
  } catch { /* Device notification access is optional. */ }
  return tags;
}

function notificationText({ kind, payload }) {
  const data = payload || {};
  const title = data.event_title || '予定';
  switch (kind) {
    case 'event_reminder': {
      const start = dateText(data.event_start_at);
      const when = data.all_day && start ? start.split(' ')[0] + ' 終日' : start;
      return [title, ['リマインダー', when].filter(Boolean).join(' · ')];
    }
    case 'event_changed': return ['予定が変更されました', data.event_title];
    case 'event_request':
      if (data.status === 'approved') return ['予定のリクエストが承認されました', data.event_title];
      if (data.status === 'rejected') return ['予定のリクエストが見送られました', data.event_title];
      return ['予定のリクエストが届きました', data.event_title];
    case 'friend_request':
      return ['フレンド申請', data.from_user_name ? data.from_user_name + ' さんからの申請' : 'フレンド一覧で確認できます'];
    case 'mention': return ['メンションが届きました'];
    case 'message': return ['メッセージが届きました'];
    default: return ['お知らせ'];
  }
}

function notificationRow(row, receiptLabels) {
  const [title, summary] = notificationText(row);
  const li = element('li', '', row.read_at ? 'is-read' : 'is-unread');
  const content = element('div', '');
  content.append(element('strong', title));
  if (summary) content.append(element('span', summary));
  content.append(element('time', dateText(row.created_at)));
  if (row.kind === 'event_reminder' && Number.isSafeInteger(row.id) && row.id > 0) {
    const label = element('span', '');
    receiptLabels.set('cf-' + row.id, label);
    content.append(label);
  }
  li.append(content);
  if (!row.read_at) {
    const read = element('button', '既読にする', 'cf-btn small');
    read.type = 'button';
    read.dataset.readId = row.id;
    read.setAttribute('aria-label', title + 'を既読にする');
    li.append(read);
  }
  return li;
}

function mountInbox(get, request, signal, onChange) {
  const panel = get('notifications');
  const bell = get('notifications-open');
  const badge = get('notification-badge');
  const toast = get('notification-toast');
  const banner = get('notification-banner');
  const bannerMessage = get('notification-banner-message');
  const bannerTime = get('notification-banner-time');
  const dismiss = get('notification-dismiss');
  const preview = get('notification-preview');
  const status = get('notification-status');
  const list = get('notification-list');
  const all = get('notification-all');
  const more = get('notification-more');
  const reload = get('notification-reload');
  const count = get('notification-count');
  const close = get('notification-close');
  let items = [];
  let unread = 0;
  let hasMore = false;
  let newest = null;
  let busy = false;
  let toastTimer;
  let bannerKind;
  let bannerId;
  let pendingReminders;
  const pushedTags = new Set();
  const receiptLabels = new Map();
  let receiptVersion = 0;

  function clearReceipts() {
    receiptVersion++;
    for (const label of receiptLabels.values()) label.textContent = '';
  }

  // Only a matching, still-present system notification is evidence on this device.
  // Missing or dismissed notifications give no information about delivery.
  async function checkReceipts() {
    const version = receiptVersion;
    const current = () => version === receiptVersion && panel.open && !signal.aborted && !document.hidden;
    if (!current() || !receiptLabels.size) return;
    const tags = await displayedReminders();
    if (!current()) return;
    for (const tag of tags) {
      const label = receiptLabels.get(tag);
      if (label) label.textContent = 'この端末で受信を確認';
    }
  }

  function dismissToast() {
    clearTimeout(toastTimer);
    banner.hidden = true;
    bannerKind = null;
    bannerId = null;
    if (document.activeElement === toast || document.activeElement === dismiss) bell.focus({ preventScroll: true });
  }

  function showBanner(kind, id) {
    if (signal.aborted || document.hidden || panel.open) return;
    clearTimeout(toastTimer);
    pendingReminders = null;
    bannerId = id;
    bannerKind = kind;
    const now = new Date();
    bannerTime.dateTime = now.toISOString();
    bannerTime.textContent = bannerClock.format(now);
    banner.hidden = false;
    bannerMessage.textContent = kind === 'preview' ? 'アプリ内通知の表示例です'
      : kind === 'event_reminder' ? '予定のリマインダーがあります'
      : kind === 'message' ? '新しいメッセージがあります' : '新しい通知があります';
    toastTimer = setTimeout(dismissToast, 8_000);
  }

  // A subscription alone does not prove delivery. Give the worker a moment
  // to display the OS notification, then fall back if the device cannot confirm it.
  async function announceFresh(rows) {
    if (document.hidden || panel.open || !rows.length) return;
    const other = rows.find(row => row.kind !== 'event_reminder');
    if (other) return showBanner(other.kind, other.id);
    const ids = pendingReminders || new Set();
    for (const row of rows) {
      if (!pushedTags.has('cf-' + row.id)) ids.add(row.id);
    }
    if (!ids.size || pendingReminders) return;
    pendingReminders = ids;
    if (get('push-settings').dataset.pushActive === 'true') {
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    if (pendingReminders !== ids) return;
    let timer;
    const displayed = await Promise.race([
      displayedReminders(),
      new Promise(resolve => { timer = setTimeout(() => resolve(new Set()), 400); })
    ]);
    clearTimeout(timer);
    if (pendingReminders !== ids) return;
    pendingReminders = null;
    const fresh = items.find(row => ids.has(row.id) && !row.read_at && row.kind === 'event_reminder' &&
      !pushedTags.has('cf-' + row.id) && !displayed.has('cf-' + row.id));
    if (fresh) showBanner(fresh.kind, fresh.id);
  }

  function updateControls() {
    all.disabled = busy || !unread || !items.length;
    more.hidden = !hasMore;
    more.disabled = busy;
    reload.disabled = busy;
    list.querySelectorAll('button').forEach(button => { button.disabled = busy; });
  }

  function render(rows, total) {
    unread = total;
    badge.hidden = !total;
    badge.textContent = total > 99 ? '99+' : String(total);
    bell.setAttribute('aria-label', total ? '通知、未読' + total + '件' : '通知');
    count.textContent = total ? '未読 ' + total + '件' : '未読なし';
    if (!total) pendingReminders = null;
    if (bannerKind !== 'preview' && (!total || (bannerId && !rows.some(row => row.id === bannerId && !row.read_at)))) {
      dismissToast();
    }
    if (JSON.stringify(items) === JSON.stringify(rows)) return;
    const selected = document.activeElement?.dataset.readId;
    items = rows;
    receiptLabels.clear();
    list.replaceChildren(...rows.map(row => notificationRow(row, receiptLabels)));
    if (selected && panel.open) {
      const readButtons = Array.from(list.querySelectorAll('button'));
      const next = readButtons.find(button => button.dataset.readId === selected) || readButtons[0];
      (next || close).focus({ preventScroll: true });
    }
  }

  // Keep expanded pages only while there is no gap in the cursor chain.
  async function load(append, background) {
    const before = append ? items.at(-1)?.id : null;
    const path = '/api/notifications?limit=' + PAGE_SIZE + (before ? '&before_id=' + before : '');
    const data = await request(path);
    if (signal.aborted) return;
    const page = data?.notifications;
    if (!Array.isArray(page) || !Number.isInteger(data.unread_count) || typeof data.has_more !== 'boolean') {
      throw new Error('Invalid notification response');
    }
    const previous = newest;
    if (!append) {
      newest = Math.max(previous || 0, page[0]?.id || 0);
    }
    const overlap = items.findIndex(row => row.id === page.at(-1)?.id);
    const keepTail = !append && panel.open && data.has_more && overlap >= 0 && overlap < items.length - 1;
    const rows = append ? [...items, ...page] : keepTail ? [...page, ...items.slice(overlap + 1)] : page;
    if (!keepTail) hasMore = data.has_more;
    render(rows, data.unread_count);
    if (!append && background && previous !== null && data.unread_count > 0) {
      void announceFresh(page.filter(row => row.id > previous && !row.read_at));
    }
    void checkReceipts();
    status.textContent = rows.length ? '' : 'まだ通知はありません。';
  }

  async function update({ append = false, readId, background = false } = {}) {
    if (busy || signal.aborted || (background && document.hidden)) return;
    busy = true;
    clearReceipts();
    updateControls();
    if (!background && !items.length) status.textContent = '通知を読み込んでいます…';
    let marking = Boolean(readId);
    try {
      if (marking) {
        const every = readId === 'all';
        const target = every ? items[0].id : Number(readId);
        const path = every ? 'read_all' : target + '/read';
        const result = await request('/api/notifications/' + path, {
          method: 'PATCH', body: every ? { through_id: target } : null
        });
        if (signal.aborted) return;
        if (!result?.ok) throw new Error('Read failed');
        const rows = items.map(row => (every ? row.id <= target : row.id === target)
          ? { ...row, read_at: row.read_at || new Date().toISOString() } : row);
        render(rows, result.unread_count ?? (every ? 0 : Math.max(0, unread - 1)));
        marking = false;
      }
      await load(append, background);
    } catch {
      if (!signal.aborted) status.textContent = marking
        ? '既読にできませんでした。もう一度お試しください。'
        : '通知を取得できませんでした。もう一度読み込んでください。';
    } finally {
      busy = false;
      if (!signal.aborted) updateControls();
    }
  }

  function open() {
    pendingReminders = null;
    dismissToast();
    if (!panel.open) {
      panel.showModal();
      bell.setAttribute('aria-expanded', 'true');
      onChange();
    }
    update();
  }

  function onHash() {
    if (window.location.hash !== '#notifications') return;
    try {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    } catch { /* WebViews may restrict history. The panel can still open. */ }
    open();
  }

  bell.addEventListener('click', open, { signal });
  toast.addEventListener('click', open, { signal });
  dismiss.addEventListener('click', dismissToast, { signal });
  preview.addEventListener('click', () => {
    if (!panel.open || document.hidden) return;
    panel.close();
    showBanner('preview');
  }, { signal });
  function pauseBanners() {
    dismissToast();
    pendingReminders = null;
    newest = null;
    pushedTags.clear();
  }
  document.addEventListener('visibilitychange', pauseBanners, { signal });
  window.addEventListener('pagehide', pauseBanners, { signal });
  document.addEventListener('cf:refresh-notifications', event => {
    if (document.hidden) return;
    const tag = event.detail?.tag;
    if (typeof tag !== 'string' || !/^cf-[1-9]\d{0,18}$/.test(tag)) return;
    pushedTags.add(tag);
    if (pushedTags.size > PAGE_SIZE * 2) pushedTags.delete(pushedTags.values().next().value);
    if (bannerKind === 'event_reminder' && tag === 'cf-' + bannerId) dismissToast();
  }, { signal });
  close.addEventListener('click', () => panel.close(), { signal });
  panel.addEventListener('close', () => {
    clearReceipts();
    bell.setAttribute('aria-expanded', 'false');
    onChange();
  }, { signal });
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') event.stopPropagation();
  }, { signal });
  panel.addEventListener('click', event => {
    if (event.target !== panel) return;
    const rect = panel.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) panel.close();
  }, { signal });
  list.addEventListener('click', event => {
    const readId = event.target.dataset.readId;
    if (readId) update({ readId });
  }, { signal });
  all.addEventListener('click', () => update({ readId: 'all' }), { signal });
  more.addEventListener('click', () => update({ append: true }), { signal });
  reload.addEventListener('click', () => update(), { signal });
  document.addEventListener('cf:open-notifications', open, { signal });
  window.addEventListener('hashchange', onHash, { signal });
  signal.addEventListener('abort', () => {
    pauseBanners();
    if (panel.open) panel.close();
    bell.setAttribute('aria-expanded', 'false');
    render([], 0);
    status.textContent = '';
    hasMore = busy = false;
    updateControls();
  });
  onHash();
  return () => update({ background: true });
}

function mountReminders(get, request, signal) {
  const controls = get('reminder-controls');
  const offset = get('reminder-offset');
  const add = get('reminder-add');
  const list = get('reminder-list');
  const status = get('reminder-status');
  const retry = get('reminder-retry');
  const start = get('ev-start');
  const allDay = get('ev-all-day');
  let current;

  function refresh(message = '') {
    if (!current?.id || !current.rows) return;
    const changed = current.start !== start.value || current.allDay !== allDay.checked;
    const target = current.anchor - Number(offset.value) * 60_000;
    const duplicate = current.rows.some(row => Date.parse(row.remind_at) === target);
    const past = !(target > Date.now());
    offset.disabled = current.busy || changed;
    add.disabled = current.busy || changed || past || duplicate;
    list.querySelectorAll('button').forEach(button => { button.disabled = current.busy; });
    if (changed) status.textContent = '開始日時を変更した場合は、予定を保存してからもう一度開いてください。';
    else if (message) status.textContent = message;
    else if (past) status.textContent = '通知時刻を過ぎています。先の時刻を選んでください。';
    else if (duplicate) status.textContent = 'この時刻は設定済みです。';
    else status.textContent = '通知予定　' + dateText(target);
  }

  function draw() {
    list.replaceChildren(...current.rows.map(row => {
      const li = element('li', '');
      const label = dateText(row.remind_at) + (row.payload?.schedule_mode === 'absolute' ? '（日時固定）' : '');
      const remove = element('button', '解除');
      remove.type = 'button';
      remove.setAttribute('aria-label', label + 'のリマインダーを解除');
      remove.dataset.removeId = row.id;
      li.append(element('span', label), remove);
      return li;
    }));
  }

  async function perform(action, reminderId) {
    const event = current;
    if (!event?.id || event.busy) return;
    const path = '/api/events/' + event.id + '/reminders';
    const adding = action === 'add';
    const loading = action === 'load';
    if (adding) {
      refresh();
      if (add.disabled) return;
    }
    event.busy = true;
    retry.hidden = true;
    refresh('更新しています…');
    try {
      let message = '';
      if (loading) {
        const data = await request(path);
        if (current !== event || signal.aborted) return;
        event.anchor = Date.parse(data.anchor_at || event.start);
        if (!Number.isFinite(event.anchor)) throw new Error('Invalid reminder anchor');
        const time = dateText(event.anchor).split(' ').at(-1);
        get('reminder-label').textContent = event.allDay ? '終日予定（' + time + '基準）' : '通知するタイミング';
        get('reminder-at-start').textContent = event.allDay ? time : '開始時刻';
        event.rows = data.reminders.filter(row => row.status === 'pending');
      } else {
        const result = adding
          ? await request(path, { method: 'POST', body: { minutes_before: Number(offset.value) } })
          : await request('/api/event_reminders/' + reminderId, { method: 'DELETE' });
        if (current !== event || signal.aborted) return;
        const row = result?.reminder;
        if (row?.event_id !== event.id || !['delivered', adding ? 'pending' : 'cancelled'].includes(row.status)) {
          throw new Error('Invalid reminder response');
        }
        event.rows = event.rows.filter(item => item.id !== row.id);
        if (row.status === 'delivered') message = 'この時刻のリマインダーは通知済みです。';
        else if (adding) {
          event.rows.push(row);
          message = 'リマインダーを追加しました。';
        } else message = 'リマインダーを解除しました。';
      }
      event.rows.sort((a, b) => Date.parse(a.remind_at) - Date.parse(b.remind_at));
      controls.hidden = false;
      draw();
      event.busy = false;
      refresh(message);
    } catch (error) {
      if (current !== event || signal.aborted) return;
      event.busy = false;
      refresh();
      if (error.status === 403 || error.status === 404) {
        controls.hidden = true;
        list.replaceChildren();
        status.textContent = 'この予定のリマインダーは利用できません。';
      } else {
        retry.hidden = false;
        status.textContent = 'リマインダーの状態を確認できませんでした。再読み込みしてください。';
      }
    }
  }

  function clearEvent() {
    current = null;
    controls.hidden = retry.hidden = true;
    list.replaceChildren();
    status.textContent = '';
  }

  function setEvent(id) {
    clearEvent();
    if (!id) {
      status.textContent = '予定を保存してから開くとリマインダーを設定できます。';
      return;
    }
    current = { id, start: start.value, allDay: allDay.checked, busy: false };
    offset.value = '10';
    status.textContent = 'リマインダーを読み込んでいます…';
    perform('load');
  }

  start.addEventListener('input', () => refresh(), { signal });
  allDay.addEventListener('change', () => refresh(), { signal });
  offset.addEventListener('change', () => refresh(), { signal });
  add.addEventListener('click', () => perform('add'), { signal });
  retry.addEventListener('click', () => perform('load'), { signal });
  list.addEventListener('click', event => {
    const id = event.target.dataset.removeId;
    if (id) perform('remove', id);
  }, { signal });
  signal.addEventListener('abort', clearEvent);
  function refreshDue() {
    if (current?.rows?.some(row => Date.parse(row.remind_at) <= Date.now())) perform('load');
  }
  return { setEvent, clearEvent, refreshDue };
}

export function mountNotifications(root, apiFetch, onChange = () => {}) {
  if (root._cfNotifications) return root._cfNotifications;
  const get = name => root.querySelector('#cf-' + name);
  if (!get('notifications')) return;
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  async function request(path, options = {}) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel);
    const timer = setTimeout(cancel, 15_000);
    try {
      return await apiFetch(path, { ...options, signal: controller.signal });
    } catch (error) {
      if (error?.status === 401) lifecycle.abort();
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  const pollInbox = mountInbox(get, request, signal, onChange);
  const reminders = mountReminders(get, request, signal);
  async function poll() {
    if (document.hidden || signal.aborted) return;
    await pollInbox();
    if (!signal.aborted) reminders.refreshDue();
  }
  const interval = setInterval(() => {
    if (!root.isConnected) lifecycle.abort();
    else poll();
  }, POLL_MS);
  document.addEventListener('visibilitychange', poll, { signal });
  document.addEventListener('cf:refresh-notifications', poll, { signal });
  document.addEventListener('submit', event => {
    if (event.target.matches?.('form.cf-logout-form, form.cf-mobile-menu-form')) lifecycle.abort();
  }, { signal, capture: true });
  document.addEventListener('turbo:before-cache', () => lifecycle.abort(), { signal });
  document.addEventListener('turbo:before-render', () => lifecycle.abort(), { signal });
  signal.addEventListener('abort', () => {
    clearInterval(interval);
    delete root._cfNotifications;
  });
  root._cfNotifications = reminders;
  poll();
  return reminders;
}
