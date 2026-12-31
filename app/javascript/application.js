import "@hotwired/turbo-rails"
import { mountNotifications } from "notifications"

// ChronoFlow front

function getCsrfToken() {
  const el = document.querySelector('meta[name="csrf-token"]');
  return el ? el.getAttribute('content') : null;
}

async function apiFetch(path, { method = 'GET', body = null, signal } = {}) {
  const headers = { Accept: 'application/json' };
  const csrf = getCsrfToken();
  if (csrf) headers['X-CSRF-Token'] = csrf;
  if (body !== null) headers['Content-Type'] = 'application/json';

  const res = await fetch(path, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : null,
    credentials: 'same-origin',
    signal
  });

  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  const data = isJson ? await res.json().catch(() => null) : null;

  if (!res.ok) {
    const msg = (data && (data.error || data.message)) ? `${data.error || data.message}` : `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return data;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatLocalDate(date) {
  if (!date) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function parseCalendarDateValue(value) {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
  }

  const raw = String(value).trim();
  const dateOnly = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 0, 0, 0, 0);
  }

  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toLocalInputValue(date, { allDayEndInclusive = false } = {}) {
  if (!date) return '';
  const d = parseCalendarDateValue(date);
  if (!d || Number.isNaN(d.getTime())) return '';
  if (allDayEndInclusive) d.setMinutes(d.getMinutes() - 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fromLocalInputValue(str) {
  if (!str) return null;
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function parseLocalInputValue(str) {
  if (!str) return null;
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d;
}

function startOfLocalDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

function endOfLocalDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 0, 0);
}

function buildEventDatePayload(startValue, endValue, allDay) {
  const start = parseLocalInputValue(startValue);
  const end = parseLocalInputValue(endValue);
  if (!start || !end) return { start_at: null, end_at: null };

  if (!allDay) {
    return { start_at: start.toISOString(), end_at: end.toISOString() };
  }

  const startDay = startOfLocalDay(start);
  let endDay = startOfLocalDay(end);
  if (endDay < startDay) endDay = new Date(startDay.getTime());
  const exclusiveEnd = new Date(endDay.getTime());
  exclusiveEnd.setDate(exclusiveEnd.getDate() + 1);
  return { start_at: formatLocalDate(startDay), end_at: formatLocalDate(exclusiveEnd) };
}

function syncAllDayInputs({ allDayEl = null, startEl = null, endEl = null } = {}) {
  if (!allDayEl || !allDayEl.checked || !startEl || !endEl) return;
  const start = parseLocalInputValue(startEl.value);
  const end = parseLocalInputValue(endEl.value);
  if (!start || !end) return;

  const normalizedStart = startOfLocalDay(start);
  const normalizedEnd = end < start ? endOfLocalDay(start) : endOfLocalDay(end);
  startEl.value = toLocalInputValue(normalizedStart);
  endEl.value = toLocalInputValue(normalizedEnd);
}

function escapeHtml(s) {
  return String(s || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function cfBootHome() {
  const root = document.querySelector('.cf-root[data-page="home"]');
  if (!root) return;
  if (root.dataset.cfBooted === '1') return;
  root.dataset.cfBooted = '1';

  const currentUserId = Number(root.dataset.currentUserId || '0');

  // ---- state ----
  let mode = 'home'; // home | group
  let selectedGroupId = null;
  let groupsCache = [];
  let groupOwnerId = null;
  let chatPollTimer = null;
  let calendar = null;

  let chatContext = { type: 'none' }; // none | group | event | direct
  let activeChatTab = 'ai';
  let aiLoadSeq = 0;
  let chatSendInProgress = false;
  const aiSeededScopes = new Set();

  // ---- elements ----
  const groupTreeEl = document.getElementById('cf-group-tree');
  const selectedGroupLabelEl = document.getElementById('cf-selected-group');
  const membersEl = document.getElementById('cf-members');
  const rightTitleEl = document.getElementById('cf-right-title');
  const shareRequestsEl = document.getElementById('cf-share-requests');

  const chatScopeEl = document.getElementById('cf-chat-scope');
  const chatMessagesEl = document.getElementById('cf-chat-messages');
  const chatFormEl = document.getElementById('cf-chat-form');
  const chatInputEl = document.getElementById('cf-chat-input');
  const chatBackBtn = document.getElementById('cf-chat-back');
  const chatHumanTabEl = document.getElementById('cf-chat-tab-human');
  const chatAiTabEl = document.getElementById('cf-chat-tab-ai');
  const aiRefreshBtnEl = document.getElementById('cf-ai-refresh');
  const chatMinimizeBtnEl = document.getElementById('cf-chat-minimize');
  const chatSubmitBtnEl = document.getElementById('cf-chat-submit');
  let chatErrorEl = document.getElementById('cf-chat-error');

  const btnModeHome = document.getElementById('cf-mode-home');
  const btnCreateGroup = document.getElementById('cf-create-group');
  const createMenuEl = document.getElementById('cf-create-menu');
  const createGroupFromMenuEl = document.getElementById('cf-create-group-from-menu');
  const openProblemReportEl = document.getElementById('cf-open-problem-report');
  const toggleThemeFromMenuEl = document.getElementById('cf-toggle-theme-from-menu');
  const problemReportModalEl = document.getElementById('cf-problem-report-modal');
  const problemReportFormEl = document.getElementById('cf-problem-report-form');
  const problemReportCloseEl = document.getElementById('cf-problem-report-close');
  const problemReportPageUrlEl = document.getElementById('cf-problem-report-page-url');
  const problemReportErrorEl = document.getElementById('cf-problem-report-error');
  const btnOpenSearch = document.getElementById('cf-open-search');
  const mobileOverlayEl = document.getElementById('cf-mobile-overlay');
  const mobileMenuHomeEl = document.getElementById('cf-mobile-menu-home');
  const mobileMenuGroupsEl = document.getElementById('cf-mobile-menu-groups');
  const mobileMenuMembersEl = document.getElementById('cf-mobile-menu-members');
  const mobileMenuCreateEl = document.getElementById('cf-mobile-menu-create');
  const mobileMenuThemeEl = document.getElementById('cf-mobile-menu-theme');
  const mobileMenuSearchEl = document.getElementById('cf-mobile-menu-search');
  const mobileLayoutMq = window.matchMedia('(max-width: 900px)');

  const calendarEl = document.getElementById('cf-calendar');

  // modal
  const modalEl = document.getElementById('cf-event-modal');
  const notificationsEl = document.getElementById('cf-notifications');
  const modalTitleEl = document.getElementById('cf-event-modal-title');
  const modalMetaEl = document.getElementById('cf-ev-meta');
  const evTitleEl = document.getElementById('cf-ev-title');
  const evStartEl = document.getElementById('cf-ev-start');
  const evEndEl = document.getElementById('cf-ev-end');
  const evAllDayEl = document.getElementById('cf-ev-all-day');
  const evLocationEl = document.getElementById('cf-ev-location');
  const evColorEl = document.getElementById('cf-ev-color');
  const evNotesEl = document.getElementById('cf-ev-notes');
  const evSaveEl = document.getElementById('cf-ev-save');
  const evDeleteEl = document.getElementById('cf-ev-delete');
  const evAddLinkEl = document.getElementById('cf-ev-add-link');
  const evAddCopyEl = document.getElementById('cf-ev-add-copy');
  const evShareEl = document.getElementById('cf-ev-share');
  const evCloseEl = document.getElementById('cf-event-modal-close');

  const shareModalEl = document.getElementById('cf-share-modal');
  const shareGroupsEl = document.getElementById('cf-share-groups');
  const shareUsersEl = document.getElementById('cf-share-users');
  const shareSubmitEl = document.getElementById('cf-share-submit');
  const shareCloseEl = document.getElementById('cf-share-modal-close');

  const groupModalEl = document.getElementById('cf-group-modal');
  const groupModalTitleEl = document.getElementById('cf-group-modal-title');
  const groupModalCloseEl = document.getElementById('cf-group-modal-close');
  const groupModalHintEl = document.getElementById('cf-group-modal-hint');
  const groupModalErrorEl = document.getElementById('cf-group-modal-error');
  const groupNameEl = document.getElementById('cf-group-name');
  const groupParentEl = document.getElementById('cf-group-parent');
  const groupSaveEl = document.getElementById('cf-group-save');
  const groupDeleteEl = document.getElementById('cf-group-delete');
  const groupFriendsSectionEl = document.getElementById('cf-group-friends-section');
  const groupFriendFilterEl = document.getElementById('cf-group-friend-filter');
  const groupFriendListEl = document.getElementById('cf-group-friend-list');
  const groupInviteEl = document.getElementById('cf-group-invite');

  const searchModalEl = document.getElementById('cf-search-modal');
  const searchModalCloseEl = document.getElementById('cf-search-modal-close');
  const searchInputEl = document.getElementById('cf-search-input');
  const searchGroupsEl = document.getElementById('cf-search-groups');
  const searchUsersEl = document.getElementById('cf-search-users');

  let modalEventId = null;
  let groupModalState = { formMode: 'create', groupId: null };
  let groupInviteCandidates = [];
  const sentFriendRequestUserIds = new Set();
  let searchDebounceTimer = null;
  let searchRequestSeq = 0;
  let friendAddSearchDebounceTimer = null;
  let friendAddSearchRequestSeq = 0;
  let friendAddLastQuery = '';


  const EVENT_COLORS = ['#ef4444', '#3b82f6', '#facc15', '#22c55e', '#06b6d4', '#ec4899', '#8b5cf6', '#f97316', '#84cc16', '#111827'];

  const THEME_STORAGE_KEY = 'chronoflow:home-background-theme';

  function normalizeBackgroundTheme(value) {
    return value === 'light' ? 'light' : 'dark';
  }

  function currentBackgroundTheme() {
    return normalizeBackgroundTheme(root.dataset.cfTheme || document.documentElement.dataset.cfTheme || 'dark');
  }

  function updateThemeToggleLabels(theme) {
    const nextLabel = theme === 'light' ? '背景をダークに' : '背景をライトに';
    [toggleThemeFromMenuEl, mobileMenuThemeEl].forEach((button) => {
      if (!button) return;
      button.textContent = nextLabel;
      button.setAttribute('aria-label', nextLabel);
    });
  }

  function applyBackgroundTheme(theme, { persist = true } = {}) {
    const normalized = normalizeBackgroundTheme(theme);
    root.dataset.cfTheme = normalized;
    document.documentElement.dataset.cfTheme = normalized;
    document.documentElement.dataset.theme = normalized;
    document.body.dataset.theme = normalized;
    updateThemeToggleLabels(normalized);

    if (persist) {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, normalized);
      } catch (e) {}
    }
  }

  function toggleBackgroundTheme() {
    const nextTheme = currentBackgroundTheme() === 'light' ? 'dark' : 'light';
    applyBackgroundTheme(nextTheme);
    closeCreateMenu();
    closeMobilePanels();
  }

  try {
    applyBackgroundTheme(localStorage.getItem(THEME_STORAGE_KEY) || 'dark', { persist: false });
  } catch (e) {
    applyBackgroundTheme('dark', { persist: false });
  }

// === CF_PROBLEM_REPORT_MODAL_V2 ===
function closeCreateMenu() {
  if (!createMenuEl || !btnCreateGroup) return;
  createMenuEl.classList.add('hidden');
  btnCreateGroup.setAttribute('aria-expanded', 'false');
}

function toggleCreateMenu() {
  if (!createMenuEl || !btnCreateGroup) return false;
  const willOpen = createMenuEl.classList.contains('hidden');
  createMenuEl.classList.toggle('hidden', !willOpen);
  btnCreateGroup.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  return true;
}

function openProblemReportModal() {
  closeCreateMenu();
  if (!problemReportModalEl) {
    window.location.href = '/problem_reports/new';
    return;
  }
  if (problemReportPageUrlEl) problemReportPageUrlEl.value = window.location.href;
  if (problemReportErrorEl) {
    problemReportErrorEl.textContent = '';
    problemReportErrorEl.classList.add('hidden');
  }
  problemReportModalEl.classList.remove('hidden');
  const subjectEl = document.getElementById('cf-problem-report-subject');
  if (subjectEl) subjectEl.focus();
}

function closeProblemReportModal() {
  if (!problemReportModalEl) return;
  problemReportModalEl.classList.add('hidden');
}

async function submitProblemReport(event) {
  event.preventDefault();
  if (!problemReportFormEl) return;
  if (problemReportPageUrlEl) problemReportPageUrlEl.value = window.location.href;
  if (problemReportErrorEl) {
    problemReportErrorEl.textContent = '';
    problemReportErrorEl.classList.add('hidden');
  }

  const submitBtn = problemReportFormEl.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;

  try {
    const headers = { Accept: 'application/json' };
    const csrf = getCsrfToken();
    if (csrf) headers['X-CSRF-Token'] = csrf;

    const response = await fetch(problemReportFormEl.action, {
      method: 'POST',
      headers,
      body: new FormData(problemReportFormEl),
      credentials: 'same-origin'
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || data.message || `HTTP ${response.status}`);

    problemReportFormEl.reset();
    closeProblemReportModal();
    alert('問題報告を送信しました。');
  } catch (error) {
    if (problemReportErrorEl) {
      problemReportErrorEl.textContent = error.message || '送信に失敗しました。';
      problemReportErrorEl.classList.remove('hidden');
    } else {
      alert(`送信に失敗: ${error.message}`);
    }
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}
// === END CF_PROBLEM_REPORT_MODAL_V2 ===

  function updateColorPaletteSelection() {
    const palette = document.getElementById('cf-ev-color-palette');
    if (!palette || !evColorEl) return;
    const current = (evColorEl.value || '').toLowerCase();
    palette.querySelectorAll('.cf-color-swatch').forEach((btn) => {
      const v = (btn.dataset.color || '').toLowerCase();
      btn.classList.toggle('active', v === current);
    });
  }

  function setEventColor(color) {
    if (!evColorEl) return;
    evColorEl.value = color || EVENT_COLORS[0];
    updateColorPaletteSelection();
  }

  function ensureColorPalette() {
    if (!evColorEl) return;
    let palette = document.getElementById('cf-ev-color-palette');
    if (!palette) {
      palette = document.createElement('div');
      palette.id = 'cf-ev-color-palette';
      palette.className = 'cf-color-palette';
      EVENT_COLORS.forEach((hex) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cf-color-swatch';
        btn.dataset.color = hex;
        btn.style.background = hex;
        btn.title = hex;
        btn.addEventListener('click', () => setEventColor(hex));
        palette.appendChild(btn);
      });
      evColorEl.type = 'hidden';
      evColorEl.insertAdjacentElement('afterend', palette);
    }
    updateColorPaletteSelection();
  }

  const COLLAPSE_KEY = 'chronoflow:tree-collapsed';
  let collapsed = {};
  try {
    collapsed = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '{}');
  } catch (e) {
    collapsed = {};
  }

  function saveCollapsed() {
    try {
      localStorage.setItem(COLLAPSE_KEY, JSON.stringify(collapsed));
    } catch (e) {}
  }

  function isMobileLayout() {
    return !!(mobileLayoutMq && mobileLayoutMq.matches);
  }

  function syncMobileMenuState() {
    if (mobileMenuMembersEl) {
      mobileMenuMembersEl.textContent = (mode === 'group' && selectedGroupId) ? 'メンバー' : 'フレンド';
    }
  }

  function closeMobilePanels() {
    root.classList.remove('cf-mobile-left-open', 'cf-mobile-right-open', 'cf-mobile-menu-open');
    if (btnCreateGroup) btnCreateGroup.setAttribute('aria-expanded', 'false');
  }

  function openMobileLeftSidebar() {
    if (!isMobileLayout()) return;
    root.classList.remove('cf-mobile-right-open', 'cf-mobile-menu-open');
    root.classList.add('cf-mobile-left-open');
    if (btnCreateGroup) btnCreateGroup.setAttribute('aria-expanded', 'true');
  }

  function openMobileRightSidebar() {
    if (!isMobileLayout()) return;
    syncMobileMenuState();
    root.classList.remove('cf-mobile-left-open', 'cf-mobile-menu-open');
    root.classList.add('cf-mobile-right-open');
    if (btnCreateGroup) btnCreateGroup.setAttribute('aria-expanded', 'true');
  }

  function toggleMobileMenu() {
    if (!isMobileLayout()) return false;
    const nextOpen = !root.classList.contains('cf-mobile-menu-open');
    closeMobilePanels();
    if (nextOpen) {
      syncMobileMenuState();
      root.classList.add('cf-mobile-menu-open');
      if (btnCreateGroup) btnCreateGroup.setAttribute('aria-expanded', 'true');
    }
    return true;
  }

  function chatBarElement() {
    return document.querySelector('.cf-chatbar');
  }


  function chatComposerIsOpen() {
    const bar = chatBarElement();
    return !!(
      (bar && bar.classList.contains('expanded')) ||
      root.classList.contains('cf-mobile-chat-open')
    );
  }

  function anyModalOpen() {
    return !!(
      (modalEl && !modalEl.classList.contains('hidden')) ||
      (shareModalEl && !shareModalEl.classList.contains('hidden')) ||
      (groupModalEl && !groupModalEl.classList.contains('hidden')) ||
      (searchModalEl && !searchModalEl.classList.contains('hidden')) ||
      (problemReportModalEl && !problemReportModalEl.classList.contains('hidden'))
    );
  }

  function currentMobileScreen() {
    if (notificationsEl?.open) return 'notifications';
    if (anyModalOpen()) {
      if (modalEl && !modalEl.classList.contains('hidden')) return modalEventId ? 'event_edit' : 'event_new';
      if (shareModalEl && !shareModalEl.classList.contains('hidden')) return 'share_modal';
      if (groupModalEl && !groupModalEl.classList.contains('hidden')) return 'group_modal';
      if (searchModalEl && !searchModalEl.classList.contains('hidden')) return 'search_modal';
      if (problemReportModalEl && !problemReportModalEl.classList.contains('hidden')) return 'problem_report_modal';
    }

    if (root.classList.contains('cf-mobile-left-open')) return 'group_tree';
    if (root.classList.contains('cf-mobile-right-open')) return (mode === 'group' && selectedGroupId) ? 'group_members' : 'friends';
    if (root.classList.contains('cf-mobile-menu-open')) return 'mobile_menu';

    if (chatContext.type === 'event') return 'event_chat';

    if (chatComposerIsOpen()) {
      if (chatContext.type === 'event') return 'event_chat';
      if (chatContext.type === 'direct') return 'direct_chat';
      if (activeChatTab === 'ai' && aiTabAvailable()) {
        return (mode === 'group' && selectedGroupId) ? 'group_ai' : 'personal_ai';
      }
      if (chatContext.type === 'group') return 'group_chat';
    }

    return (mode === 'group' && selectedGroupId) ? 'group_calendar' : 'calendar';
  }

  function syncMobileActiveState() {
    const screen = currentMobileScreen();
    root.dataset.cfMobileScreen = screen;

    const homeActive = screen === 'calendar' || screen === 'personal_ai' || screen === 'friends';
    const groupActive = screen.startsWith('group_') || screen === 'group_tree' || screen === 'group_modal';

    if (btnModeHome) {
      btnModeHome.classList.toggle('active', homeActive);
      if (homeActive) btnModeHome.setAttribute('aria-current', 'page');
      else btnModeHome.removeAttribute('aria-current');
    }
    if (mobileMenuHomeEl) {
      mobileMenuHomeEl.classList.toggle('active', homeActive);
      if (homeActive) mobileMenuHomeEl.setAttribute('aria-current', 'page');
      else mobileMenuHomeEl.removeAttribute('aria-current');
    }
    if (mobileMenuGroupsEl) {
      mobileMenuGroupsEl.classList.toggle('active', groupActive);
      if (groupActive) mobileMenuGroupsEl.setAttribute('aria-current', 'page');
      else mobileMenuGroupsEl.removeAttribute('aria-current');
    }

    document.dispatchEvent(new CustomEvent('chronoflow:mobile-screen-change', {
      detail: { screen }
    }));

    return screen;
  }

  function closeEventContextToCalendar() {
    if (mode === 'group' && selectedGroupId) {
      activeChatTab = 'human';
      setChatContext({ type: 'group', groupId: Number(selectedGroupId) });
    } else {
      activeChatTab = 'ai';
      setChatContext({ type: 'none' });
    }
    collapseChatComposer(true);
    syncMobileActiveState();
  }

  function openPersonalAiFromMobileBack() {
    closeMobilePanels();
    activeChatTab = 'ai';
    selectHome()
      .then(() => {
        activeChatTab = 'ai';
        setChatContext({ type: 'none' });
        syncMobileActiveState();
      })
      .catch((e) => console.error(e));
  }

  function goCalendarFromMobileBack() {
    closeMobilePanels();
    collapseChatComposer(true);
    closeEventContextToCalendar();
  }

  function closeVisibleModalForMobileBack() {
    if (notificationsEl?.open) {
      notificationsEl.close();
      return true;
    }
    if (problemReportModalEl && !problemReportModalEl.classList.contains('hidden')) {
      closeProblemReportModal();
      syncMobileActiveState();
      return true;
    }
    if (searchModalEl && !searchModalEl.classList.contains('hidden')) {
      closeSearchModal();
      syncMobileActiveState();
      return true;
    }
    if (shareModalEl && !shareModalEl.classList.contains('hidden')) {
      closeShareModal();
      syncMobileActiveState();
      return true;
    }
    if (groupModalEl && !groupModalEl.classList.contains('hidden')) {
      closeGroupModal();
      syncMobileActiveState();
      return true;
    }
    if (modalEl && !modalEl.classList.contains('hidden')) {
      closeModal({ resetChat: false });
      syncMobileActiveState();
      return true;
    }
    return false;
  }

  function handleMobileNativeBack() {
    const screen = currentMobileScreen();

    if (closeVisibleModalForMobileBack()) return 'handled:modal';

    if (root.classList.contains('cf-mobile-left-open') ||
        root.classList.contains('cf-mobile-right-open') ||
        root.classList.contains('cf-mobile-menu-open')) {
      closeMobilePanels();
      syncMobileActiveState();
      return 'handled:mobile_panel';
    }

    if (screen === 'event_chat') {
      goCalendarFromMobileBack();
      return 'handled:event_chat_to_calendar';
    }

    if (screen === 'personal_ai' || screen === 'group_ai' || screen === 'direct_chat' || screen === 'group_chat') {
      goCalendarFromMobileBack();
      return 'handled:chat_to_calendar';
    }

    return `pass:${screen}`;
  }

  function openRequestedMobileStateFromUrl() {
    if (window.location.hash !== '#cf-personal-ai') return false;

    try {
      history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    } catch (e) {}

    openPersonalAiFromMobileBack();
    return true;
  }

  function exposeChronoFlowMobileBridge() {
    window.ChronoFlowMobile = Object.assign({}, window.ChronoFlowMobile || {}, {
      state: () => currentMobileScreen(),
      sync: () => syncMobileActiveState(),
      goCalendar: () => {
        goCalendarFromMobileBack();
        return 'handled:go_calendar';
      },
      openPersonalAi: () => {
        openPersonalAiFromMobileBack();
        return 'handled:open_personal_ai';
      },
      handleBack: handleMobileNativeBack
    });

    if (!openRequestedMobileStateFromUrl()) {
      syncMobileActiveState();
    }

    if (!isChronoFlowAndroidWebView()) {
      installChronoFlowWebBackBridge();
    }
  }


  function chronoFlowWebBackState() {
    const base = (history.state && typeof history.state === 'object') ? history.state : {};
    return Object.assign({}, base, {
      cfChronoFlowWebBackGuard: true,
      cfScreen: currentMobileScreen()
    });
  }

  function pushChronoFlowWebBackGuard() {
    try {
      history.pushState(chronoFlowWebBackState(), '', window.location.href);
    } catch (e) {}
  }

  function isChronoFlowAndroidWebView() {
    return /ChronoFlow/i.test(window.navigator && window.navigator.userAgent ? window.navigator.userAgent : '');
  }

  function installChronoFlowWebBackBridge() {
    if (window.__cfChronoFlowWebBackBridgeBound) return;
    window.__cfChronoFlowWebBackBridgeBound = true;

    try {
      history.replaceState(chronoFlowWebBackState(), '', window.location.href);
      history.pushState(chronoFlowWebBackState(), '', window.location.href);
    } catch (e) {}

    window.addEventListener('popstate', () => {
      try {
        const result = handleMobileNativeBack();

        // Browser Web has no app-background state.
        // Keep users on the calendar instead of navigating back to /login.
        if (!String(result || '').startsWith('handled:')) {
          syncMobileActiveState();
        }
      } catch (e) {
        console.error(e);
      } finally {
        pushChronoFlowWebBackGuard();
      }
    });
  }

  function resizeChatInput() {
    if (!chatInputEl) return;
    const bar = chatBarElement();
    const expanded = !!(bar && bar.classList.contains('expanded'));
    const minHeight = expanded ? 72 : 44;
    const maxHeight = expanded ? 150 : 120;
    chatInputEl.style.height = 'auto';
    const nextHeight = Math.max(minHeight, Math.min(chatInputEl.scrollHeight || minHeight, maxHeight));
    chatInputEl.style.height = `${nextHeight}px`;
  }

  function scrollChatToLatest() {
    if (!chatMessagesEl) return;

    const doScroll = () => {
      chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
    };

    requestAnimationFrame(() => {
      doScroll();
      requestAnimationFrame(doScroll);
    });
    window.setTimeout(doScroll, 80);
    window.setTimeout(doScroll, 240);
  }

  function handleMobileLayoutChange() {
    syncMobileMenuState();
    if (!isMobileLayout()) {
      closeMobilePanels();
      collapseChatComposer(true);
      resizeChatInput();
      return;
    }

    const bar = chatBarElement();
    if (bar && bar.classList.contains('expanded')) {
      root.classList.add('cf-mobile-chat-open');
    }
    syncMobileActiveState();
  }

  function expandChatComposer() {
    const bar = chatBarElement();
    if (!bar) return;
    if (isMobileLayout()) {
      closeMobilePanels();
      root.classList.add('cf-mobile-chat-open');
    } else {
      root.classList.remove('cf-mobile-chat-open');
    }
    bar.classList.add('expanded');
    bar.setAttribute('aria-expanded', 'true');
    resizeChatInput();
    scrollChatToLatest();
    syncMobileActiveState();
  }

  function collapseChatComposer(force = false) {
    const bar = chatBarElement();
    if (!bar) return;
    if (!force && chatInputEl && chatInputEl.value.trim() !== '') return;
    root.classList.remove('cf-mobile-chat-open');
    bar.classList.remove('expanded');
    bar.setAttribute('aria-expanded', 'false');
    resizeChatInput();
    syncMobileActiveState();
  }

  function keepChatComposerOpenAfterSend() {
    expandChatComposer();
    resizeChatInput();
    if (!chatInputEl) return;
    requestAnimationFrame(() => {
      try {
        chatInputEl.focus({ preventScroll: true });
      } catch (e) {
        chatInputEl.focus();
      }
      resizeChatInput();
      scrollChatToLatest();
    });
  }

  async function loadShareRequests() {
    if (!shareRequestsEl) return;

    shareRequestsEl.innerHTML = '<div class="cf-muted">読み込み中...</div>';

    try {
      const [eventResult, friendResult] = await Promise.allSettled([
        apiFetch('/api/event_share_requests'),
        apiFetch('/api/friend_requests')
      ]);

      const eventRequests = eventResult.status === 'fulfilled' ? (eventResult.value.requests || []) : [];
      const friendRequests = friendResult.status === 'fulfilled' ? (friendResult.value.requests || []) : [];

      const eventHtml = eventRequests.length
        ? eventRequests.map((request) => `
          <div class="cf-share-request">
            <div class="cf-share-request-title">${escapeHtml(request.event_title || 'イベント')}</div>
            <div class="cf-share-request-meta">${escapeHtml(request.requested_by_name || '')} → ${escapeHtml(request.target_name || '')}</div>
            <div class="cf-share-request-actions">
              <button class="cf-btn small cf-share-approve" data-id="${request.id}">承認</button>
              <button class="cf-btn small cf-share-reject" data-id="${request.id}">却下</button>
            </div>
          </div>`).join('')
        : '<div class="cf-muted">リクエストはありません</div>';

      const friendHtml = friendRequests.length
        ? friendRequests.map((request) => `
          <div class="cf-share-request">
            <div class="cf-share-request-title">${escapeHtml(request.from_user_name || 'ユーザー')}</div>
            <div class="cf-share-request-meta">${escapeHtml(request.from_user_email || '')}</div>
            <div class="cf-share-request-actions">
              <button class="cf-btn small cf-friend-approve" data-id="${request.id}">承認</button>
              <button class="cf-btn small cf-friend-reject" data-id="${request.id}">却下</button>
            </div>
          </div>`).join('')
        : '<div class="cf-muted">リクエストはありません</div>';

      shareRequestsEl.innerHTML = `
        <div class="cf-share-title">共有リクエスト</div>
        ${eventHtml}
        <div class="cf-share-title" style="margin-top:12px;">フレンドリクエスト</div>
        ${friendHtml}
      `;

      shareRequestsEl.querySelectorAll('.cf-share-approve').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await apiFetch(`/api/event_share_requests/${btn.dataset.id}`, { method: 'PATCH', body: { decision: 'approve' } });
            await loadShareRequests();
            if (calendar) calendar.refetchEvents();
          } catch (e) {
            alert(`承認失敗: ${e.message}`);
          }
        });
      });

      shareRequestsEl.querySelectorAll('.cf-share-reject').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await apiFetch(`/api/event_share_requests/${btn.dataset.id}`, { method: 'PATCH', body: { decision: 'reject' } });
            await loadShareRequests();
          } catch (e) {
            alert(`却下失敗: ${e.message}`);
          }
        });
      });

      shareRequestsEl.querySelectorAll('.cf-friend-approve').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await apiFetch(`/api/friend_requests/${btn.dataset.id}`, { method: 'PATCH', body: { decision: 'approve' } });
            await loadShareRequests();
            if (mode === 'home') await loadFriends();
            await refreshSearchResultsIfOpen();
          } catch (e) {
            alert(`承認失敗: ${e.message}`);
          }
        });
      });

      shareRequestsEl.querySelectorAll('.cf-friend-reject').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await apiFetch(`/api/friend_requests/${btn.dataset.id}`, { method: 'PATCH', body: { decision: 'reject' } });
            await loadShareRequests();
            await refreshSearchResultsIfOpen();
          } catch (e) {
            alert(`却下失敗: ${e.message}`);
          }
        });
      });
    } catch (e) {
      shareRequestsEl.innerHTML = '<div class="cf-share-title">共有リクエスト</div><div class="cf-muted">読み込み失敗</div>';
    }
  }

  async function openShareModalForEvent() {
    if (!modalEventId) { alert('先にイベントを保存してください'); return; }
    if (!shareGroupsEl || !shareUsersEl) return;

    const groups = groupsCache;
    const usersMap = new Map();

    // friends
    try {
      const fd = await apiFetch('/api/friends');
      const friends = Array.isArray(fd) ? fd : (fd.friends || fd.users || []);
      friends.forEach((u) => usersMap.set(Number(u.id), { id: Number(u.id), name: u.name || u.email || `User#${u.id}`, email: u.email || '', source: 'friend' }));
    } catch (e) {}

    // group members from all visible groups
    for (const g of groups) {
      try {
        const md = await apiFetch(`/api/groups/${g.id}/members`);
        (md.members || []).forEach((u) => {
          const uid = Number(u.user_id || u.id);
          if (uid === currentUserId) return;
          const prev = usersMap.get(uid);
          usersMap.set(uid, {
            id: uid,
            name: u.name || u.email || `User#${uid}`,
            email: u.email || '',
            source: prev ? prev.source : `group:${g.name}`
          });
        });
      } catch (e) {}
    }

    shareGroupsEl.innerHTML = groups.map((g) => `
      <label class="cf-check-row">
        <input type="checkbox" class="cf-share-group" value="${g.id}">
        <span>${escapeHtml(g.name)}</span>
      </label>`).join('');

    shareUsersEl.innerHTML = Array.from(usersMap.values()).map((u) => `
      <label class="cf-check-row">
        <input type="checkbox" class="cf-share-user" value="${u.id}">
        <span>${escapeHtml(u.name)}</span>
        <small class="cf-muted">${escapeHtml(u.email || u.source || '')}</small>
      </label>`).join('');

    openShareModal();
  }


  function cfModalDateValue(value) {
    return parseCalendarDateValue(value);
  }

  function cfModalBooleanValue(value) {
    if (value === true || value === 1) return true;
    if (value === false || value === 0 || value == null) return false;

    const normalized = String(value).trim().toLowerCase();
    return ['true', '1', 'yes', 'on'].includes(normalized);
  }

  function cfApplyActualEventDatesToModal(fcEvent) {
    if (!fcEvent || !evStartEl || !evEndEl || !evAllDayEl) return;

    const ext = fcEvent.extendedProps || {};
    const hasActualStart = Object.prototype.hasOwnProperty.call(ext, 'actual_start') || Object.prototype.hasOwnProperty.call(ext, '__originalStart');
    const hasActualEnd = Object.prototype.hasOwnProperty.call(ext, 'actual_end') || Object.prototype.hasOwnProperty.call(ext, '__originalEnd');
    const hasActualAllDay = Object.prototype.hasOwnProperty.call(ext, 'actual_all_day') || Object.prototype.hasOwnProperty.call(ext, '__originalAllDay');

    const actualStart = cfModalDateValue(ext.actual_start || ext.__originalStart) || fcEvent.start;
    const actualEnd = cfModalDateValue(ext.actual_end || ext.__originalEnd) || fcEvent.end;

    let actualAllDay = !!fcEvent.allDay;
    if (Object.prototype.hasOwnProperty.call(ext, 'actual_all_day')) {
      actualAllDay = cfModalBooleanValue(ext.actual_all_day);
    } else if (Object.prototype.hasOwnProperty.call(ext, '__originalAllDay')) {
      actualAllDay = cfModalBooleanValue(ext.__originalAllDay);
    }

    const displayOnlyMonthBar =
      ext.cf_connected_month_bar ||
      ext.cf_month_lane_ready ||
      ext.cf_month_day_segment ||
      ext.__cf_barfix ||
      hasActualStart ||
      hasActualEnd ||
      hasActualAllDay;

    if (!displayOnlyMonthBar) return;

    evAllDayEl.checked = actualAllDay;

    if (actualAllDay) {
      const startDate = actualStart ? startOfLocalDay(actualStart) : null;
      const endDate = actualEnd ? actualEnd : (actualStart ? endOfLocalDay(actualStart) : null);
      evStartEl.value = toLocalInputValue(startDate);
      evEndEl.value = toLocalInputValue(endDate, { allDayEndInclusive: true });
    } else {
      evStartEl.value = toLocalInputValue(actualStart);
      evEndEl.value = toLocalInputValue(actualEnd);
    }
  }


  function openModal() {
    collapseChatComposer(true);
    if (modalEl) modalEl.classList.remove('hidden');
    notifications?.setEvent(modalEventId);
  }

  function closeModal({ resetChat = true } = {}) {
    notifications?.clearEvent();
    if (resetChat) resetChatAfterEventMutation();
    if (modalEl) modalEl.classList.add('hidden');
    modalEventId = null;
    if (modalMetaEl) modalMetaEl.textContent = '';
  }

  function openShareModal() {
    collapseChatComposer(true);
    if (shareModalEl) shareModalEl.classList.remove('hidden');
  }

  function closeShareModal() {
    if (shareModalEl) shareModalEl.classList.add('hidden');
  }

  if (modalEl) {
    modalEl.addEventListener('click', (e) => {
      if (e.target && e.target.dataset && e.target.dataset.close) closeModal({ resetChat: false });
    });
  }
  if (evCloseEl) evCloseEl.addEventListener('click', () => closeModal({ resetChat: false }));

  if (shareModalEl) {
    shareModalEl.addEventListener('click', (e) => {
      if (e.target && e.target.dataset && e.target.dataset.closeShare) closeShareModal();
    });
  }
  if (shareCloseEl) shareCloseEl.addEventListener('click', closeShareModal);

  function normalizeSearchText(value) {
    return String(value || '').trim().toLowerCase();
  }

  function renderEmptyState(message) {
    return `<div class="cf-empty-state">${escapeHtml(message)}</div>`;
  }

  function setGroupModalError(message = '') {
    if (!groupModalErrorEl) return;
    groupModalErrorEl.textContent = message;
    groupModalErrorEl.classList.toggle('hidden', !message);
  }

  function openGroupModalShell() {
    collapseChatComposer(true);
    closeMobilePanels();
    if (groupModalEl) groupModalEl.classList.remove('hidden');
  }

  function closeGroupModal() {
    if (groupModalEl) groupModalEl.classList.add('hidden');
    groupModalState = { formMode: 'create', groupId: null };
    groupInviteCandidates = [];
    if (groupFriendFilterEl) groupFriendFilterEl.value = '';
    if (groupFriendListEl) groupFriendListEl.innerHTML = '';
    setGroupModalError('');
  }

  function populateGroupParentOptions({ targetGroup = null, defaultParentId = null } = {}) {
    if (!groupParentEl) return;

    groupParentEl.innerHTML = '';

    const rootOpt = document.createElement('option');
    rootOpt.value = '';
    rootOpt.textContent = '（ルート）';
    groupParentEl.appendChild(rootOpt);

    const excludeIds = targetGroup ? collectSubtreeIds(targetGroup.id) : new Set();
    const rows = flattenGroups(excludeIds);
    rows.forEach(({ group, depth }) => {
      const opt = document.createElement('option');
      opt.value = String(group.id);
      opt.textContent = `${'—'.repeat(depth)}${depth > 0 ? ' ' : ''}${group.name}`;
      groupParentEl.appendChild(opt);
    });

    const targetValue = defaultParentId == null ? '' : String(defaultParentId);
    const optionValues = Array.from(groupParentEl.options).map((opt) => opt.value);
    groupParentEl.value = optionValues.includes(targetValue) ? targetValue : '';
  }

  function renderGroupInviteCandidates() {
    if (!groupFriendListEl) return;

    const filter = normalizeSearchText(groupFriendFilterEl ? groupFriendFilterEl.value : '');
    const visible = groupInviteCandidates.filter((friend) => {
      const haystack = `${friend.name || ''} ${friend.email || ''}`.toLowerCase();
      return !filter || haystack.includes(filter);
    });

    if (!visible.length) {
      groupFriendListEl.innerHTML = renderEmptyState('招待できるフレンドはいません');
      return;
    }

    groupFriendListEl.innerHTML = visible.map((friend) => `
      <label class="cf-check-row">
        <input type="checkbox" class="cf-group-friend-check" value="${friend.id}">
        <span>${escapeHtml(friend.name || friend.email || `User#${friend.id}`)}</span>
        <small>${escapeHtml(friend.email || '')}</small>
      </label>`).join('');
  }

  async function loadGroupInviteCandidates(groupId) {
    if (!groupFriendListEl) return;

    groupFriendListEl.innerHTML = renderEmptyState('読み込み中...');
    groupInviteCandidates = [];

    try {
      const [friendsData, membersData] = await Promise.all([
        apiFetch('/api/friends'),
        apiFetch(`/api/groups/${groupId}/members`)
      ]);

      const friends = Array.isArray(friendsData) ? friendsData : (friendsData.friends || friendsData.users || []);
      const memberIds = new Set((membersData.members || []).map((member) => Number(member.user_id || member.id)));

      groupInviteCandidates = friends
        .map((friend) => ({
          id: Number(friend.id),
          name: friend.name || friend.email || `User#${friend.id}`,
          email: friend.email || ''
        }))
        .filter((friend) => friend.id > 0 && friend.id !== currentUserId && !memberIds.has(friend.id))
        .sort((a, b) => {
          const cmp = normalizeSearchText(a.name || a.email).localeCompare(normalizeSearchText(b.name || b.email), 'ja');
          return cmp || (Number(a.id) - Number(b.id));
        });

      renderGroupInviteCandidates();
    } catch (e) {
      console.error(e);
      groupFriendListEl.innerHTML = renderEmptyState(`フレンド一覧の取得に失敗: ${e.message}`);
    }
  }

  async function openGroupModal({ formMode = 'create', group = null, parentId = null } = {}) {
    closeMobilePanels();
    if (!groupModalEl) return;

    if (!groupsCache.length) {
      try {
        await loadGroups();
      } catch (e) {
        console.error(e);
      }
    }

    const isEdit = formMode === 'edit' && group;
    groupModalState = {
      formMode,
      groupId: isEdit ? Number(group.id) : null
    };

    if (groupModalTitleEl) groupModalTitleEl.textContent = isEdit ? 'グループ編集' : 'グループ作成';
    if (groupModalHintEl) {
      groupModalHintEl.textContent = isEdit
        ? '親変更 / 削除 / フレンド招待ができます。子孫グループは親にできません。'
        : '新しいグループを作成します。選択中のグループ配下にも作れます。';
    }

    if (groupNameEl) groupNameEl.value = isEdit ? (group.name || '') : '';

    const defaultParentId = isEdit
      ? group.parent_id
      : (parentId != null ? parentId : ((mode === 'group' && selectedGroupId) ? selectedGroupId : null));

    populateGroupParentOptions({ targetGroup: isEdit ? group : null, defaultParentId });
    setGroupModalError('');

    if (groupDeleteEl) groupDeleteEl.classList.toggle('hidden', !isEdit);
    if (groupFriendsSectionEl) groupFriendsSectionEl.classList.toggle('hidden', !isEdit);

    if (groupFriendFilterEl) groupFriendFilterEl.value = '';

    if (isEdit) {
      await loadGroupInviteCandidates(group.id);
    } else if (groupFriendListEl) {
      groupFriendListEl.innerHTML = '';
    }

    openGroupModalShell();
    setTimeout(() => {
      try {
        if (groupNameEl) groupNameEl.focus();
      } catch (e) {}
    }, 0);
  }

  async function saveGroupModal() {
    const name = groupNameEl ? groupNameEl.value.trim() : '';
    const parentId = groupParentEl && groupParentEl.value !== '' ? Number(groupParentEl.value) : null;
    const isEdit = groupModalState.formMode === 'edit' && groupModalState.groupId;

    if (!name) {
      setGroupModalError('グループ名を入力してください。');
      if (groupNameEl) groupNameEl.focus();
      return;
    }

    if (groupSaveEl) groupSaveEl.disabled = true;
    if (groupDeleteEl) groupDeleteEl.disabled = true;
    setGroupModalError('');

    try {
      let response;
      if (isEdit) {
        response = await apiFetch(`/api/groups/${groupModalState.groupId}`, {
          method: 'PATCH',
          body: { group: { name, parent_id: parentId } }
        });
      } else {
        response = await apiFetch('/api/groups', {
          method: 'POST',
          body: { group: { name, parent_id: parentId, position: 0 } }
        });
      }

      const responseGroupId = isEdit
        ? Number(groupModalState.groupId)
        : Number((response && response.group && response.group.id) || 0);

      closeGroupModal();
      await loadGroups();

      if (responseGroupId > 0) {
        await selectGroup(responseGroupId);
      } else if (mode === 'group' && selectedGroupId) {
        renderGroupTree();
      }
    } catch (e) {
      setGroupModalError(e.message || '保存に失敗しました。');
    } finally {
      if (groupSaveEl) groupSaveEl.disabled = false;
      if (groupDeleteEl) groupDeleteEl.disabled = false;
    }
  }

  async function deleteCurrentGroup() {
    if (!(groupModalState.formMode === 'edit' && groupModalState.groupId)) return;
    if (!confirm('このグループを削除しますか？')) return;

    if (groupSaveEl) groupSaveEl.disabled = true;
    if (groupDeleteEl) groupDeleteEl.disabled = true;
    setGroupModalError('');

    const targetGroupId = Number(groupModalState.groupId);

    try {
      await apiFetch(`/api/groups/${targetGroupId}`, { method: 'DELETE' });
      closeGroupModal();
      await loadGroups();
      if (Number(selectedGroupId) === targetGroupId) {
        await selectHome();
      } else {
        renderGroupTree();
      }
    } catch (e) {
      setGroupModalError(e.message || '削除に失敗しました。');
    } finally {
      if (groupSaveEl) groupSaveEl.disabled = false;
      if (groupDeleteEl) groupDeleteEl.disabled = false;
    }
  }

  async function inviteSelectedFriends() {
    if (!(groupModalState.formMode === 'edit' && groupModalState.groupId)) return;

    const friendIds = Array.from(document.querySelectorAll('.cf-group-friend-check:checked')).map((el) => Number(el.value)).filter((id) => id > 0);
    if (!friendIds.length) {
      setGroupModalError('招待するフレンドを選択してください。');
      return;
    }

    if (groupInviteEl) groupInviteEl.disabled = true;
    setGroupModalError('');

    try {
      const data = await apiFetch(`/api/groups/${groupModalState.groupId}/invite_friends`, {
        method: 'POST',
        body: { friend_ids: friendIds }
      });

      await loadGroupInviteCandidates(groupModalState.groupId);
      if (Number(selectedGroupId) === Number(groupModalState.groupId)) {
        await loadMembers(groupModalState.groupId);
      }

      alert(`${data.invited_count || 0}人を招待しました`);
    } catch (e) {
      setGroupModalError(e.message || 'フレンド招待に失敗しました。');
    } finally {
      if (groupInviteEl) groupInviteEl.disabled = false;
    }
  }

  function openSearchModal() {
    collapseChatComposer(true);
    closeMobilePanels();
    if (!searchModalEl) return;
    searchModalEl.classList.remove('hidden');
    if (searchInputEl) searchInputEl.value = '';
    runSearchModalSearch().catch((e) => console.error(e));
    setTimeout(() => {
      try {
        if (searchInputEl) searchInputEl.focus();
      } catch (e) {}
    }, 0);
  }

  function closeSearchModal() {
    if (!searchModalEl) return;
    searchModalEl.classList.add('hidden');
    searchRequestSeq += 1;
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
  }

  function renderSearchGroupResults(groups) {
    if (!searchGroupsEl) return;

    if (!groups.length) {
      searchGroupsEl.innerHTML = renderEmptyState('該当するグループはありません');
      return;
    }

    searchGroupsEl.innerHTML = groups.map((group) => `
      <div class="cf-search-row clickable cf-search-group-row" data-group-id="${group.id}">
        <div class="cf-search-row-main">
          <div class="cf-search-row-title">${escapeHtml(group.name)}</div>
          <div class="cf-search-row-meta">
            <span class="cf-tag">Group #${group.id}</span>
            ${group.parent_id == null ? '<span class="cf-tag">ルート</span>' : `<span class="cf-tag">親: ${group.parent_id}</span>`}
          </div>
        </div>
        <div class="cf-search-row-actions">
          ${mode === 'group' && Number(selectedGroupId) === Number(group.id) ? '<span class="cf-tag success">選択中</span>' : '<span class="cf-tag">開く</span>'}
        </div>
      </div>`).join('');

    searchGroupsEl.querySelectorAll('.cf-search-group-row').forEach((row) => {
      row.addEventListener('click', async () => {
        closeSearchModal();
        await selectGroup(Number(row.dataset.groupId));
      });
    });
  }

  function renderFriendAddSection() {
    const section = document.createElement('section');
    section.className = 'cf-friend-add';
    section.innerHTML = `
      <div class="cf-friend-add-title">フレンド追加</div>
      <form class="cf-friend-add-form">
        <div class="cf-friend-add-field">
          <label class="cf-friend-add-label" for="cf-friend-add-query">名前またはメールアドレス</label>
          <input id="cf-friend-add-query" class="cf-friend-add-input" type="search" autocomplete="off" placeholder="例: aaa@gmail.com">
        </div>
        <button class="cf-btn small" type="submit">フレンドを探す</button>
      </form>
      <div class="cf-friend-add-results cf-search-results hidden"></div>
    `;

    const form = section.querySelector('.cf-friend-add-form');
    const input = section.querySelector('.cf-friend-add-input');
    const results = section.querySelector('.cf-friend-add-results');

    if (form && input && results) {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        runFriendAddSearch(input.value.trim(), results).catch((e) => console.error(e));
      });

      input.addEventListener('input', () => {
        if (friendAddSearchDebounceTimer) clearTimeout(friendAddSearchDebounceTimer);
        friendAddSearchDebounceTimer = setTimeout(() => {
          runFriendAddSearch(input.value.trim(), results).catch((e) => console.error(e));
        }, 220);
      });
    }

    return section;
  }

  function renderFriendAddUserResults(resultsEl, users, query) {
    if (!resultsEl) return;

    if (!query) {
      resultsEl.innerHTML = '';
      resultsEl.classList.add('hidden');
      return;
    }

    resultsEl.classList.remove('hidden');

    if (!users.length) {
      resultsEl.innerHTML = renderEmptyState('該当するユーザーはありません');
      return;
    }

    resultsEl.innerHTML = users.map((user) => {
      const userId = Number(user.id);
      const requestSent = !!user.pending_sent || sentFriendRequestUserIds.has(userId);
      const meta = [];
      if (user.email) meta.push(escapeHtml(user.email));
      if (Number(user.shared_group_count || 0) > 0) meta.push(`共通グループ ${Number(user.shared_group_count)}`);

      let actions = '';
      if (userId === currentUserId) {
        actions = '<span class="cf-tag">自分</span>';
      } else if (user.is_friend) {
        actions = '<span class="cf-tag success">フレンド</span>';
      } else if (user.pending_received) {
        actions = '<span class="cf-tag pending">申請が届いています</span>';
      } else if (requestSent) {
        actions = '<span class="cf-tag pending">申請済み</span>';
      } else {
        actions = `<button class="cf-btn small cf-friend-add-request" data-user-id="${userId}">申請する</button>`;
      }

      return `
        <div class="cf-search-row">
          <div class="cf-search-row-main">
            <div class="cf-search-row-title">${escapeHtml(user.name || user.email || `User#${userId}`)}</div>
            <div class="cf-search-row-meta">${meta.length ? meta.map((part) => `<span>${part}</span>`).join('') : '<span>ユーザー</span>'}</div>
          </div>
          <div class="cf-search-row-actions">${actions}</div>
        </div>`;
    }).join('');

    resultsEl.querySelectorAll('.cf-friend-add-request').forEach((btn) => {
      btn.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        btn.disabled = true;
        try {
          const data = await sendFriendRequest(Number(btn.dataset.userId), { reloadFriends: false });
          if (data && data.auto_accepted) {
            await loadFriends();
            return;
          }
          await runFriendAddSearch(friendAddLastQuery, resultsEl);
        } catch (e) {
          console.error(e);
        } finally {
          btn.disabled = false;
        }
      });
    });
  }

  async function runFriendAddSearch(query, resultsEl) {
    if (!resultsEl) return;

    const normalizedQuery = String(query || '').trim();
    const seq = ++friendAddSearchRequestSeq;
    friendAddLastQuery = normalizedQuery;

    if (!normalizedQuery) {
      renderFriendAddUserResults(resultsEl, [], '');
      return;
    }

    resultsEl.classList.remove('hidden');
    resultsEl.innerHTML = renderEmptyState('読み込み中...');

    try {
      const data = await apiFetch(`/api/users?q=${encodeURIComponent(normalizedQuery)}`);
      if (seq !== friendAddSearchRequestSeq) return;
      renderFriendAddUserResults(resultsEl, Array.isArray(data) ? data : (data.users || []), normalizedQuery);
    } catch (e) {
      if (seq !== friendAddSearchRequestSeq) return;
      resultsEl.innerHTML = renderEmptyState(`ユーザー検索に失敗: ${e.message}`);
    }
  }

  async function sendFriendRequest(userId, { reloadFriends = true } = {}) {
    try {
      const data = await apiFetch('/api/friend_requests', {
        method: 'POST',
        body: { user_id: Number(userId) }
      });

      if (!(data.auto_accepted || data.already_friend)) {
        sentFriendRequestUserIds.add(Number(userId));
        alert('フレンドリクエストを送信しました');
      } else if (data.auto_accepted) {
        alert('相手からの申請を自動承認してフレンドになりました');
      }

      if (reloadFriends && mode === 'home') await loadFriends();
      await loadShareRequests();
      await refreshSearchResultsIfOpen();
      return data;
    } catch (e) {
      alert(`フレンドリクエスト送信に失敗: ${e.message}`);
      throw e;
    }
  }

  function renderSearchUserResults(users, query) {
    if (!searchUsersEl) return;

    if (!query) {
      searchUsersEl.innerHTML = renderEmptyState('ユーザー名またはメールを入力すると表示されます');
      return;
    }

    if (!users.length) {
      searchUsersEl.innerHTML = renderEmptyState('該当するユーザーはありません');
      return;
    }

    searchUsersEl.innerHTML = users.map((user) => {
      const userId = Number(user.id);
      const requestSent = !!user.pending_sent || sentFriendRequestUserIds.has(userId);
      const meta = [];
      if (user.email) meta.push(escapeHtml(user.email));
      if (Number(user.shared_group_count || 0) > 0) meta.push(`共通グループ ${Number(user.shared_group_count)}`);

      let actions = '';
      if (user.is_friend) {
        actions = `<button class="cf-btn small cf-search-dm" data-user-id="${userId}">DM</button>`;
      } else if (user.pending_received) {
        actions = '<span class="cf-tag pending">受信中</span>';
      } else if (requestSent) {
        actions = '<span class="cf-tag pending">送信済み</span>';
      } else {
        actions = `<button class="cf-btn small cf-search-request" data-user-id="${userId}">申請</button>`;
      }

      return `
        <div class="cf-search-row">
          <div class="cf-search-row-main">
            <div class="cf-search-row-title">${escapeHtml(user.name || user.email || `User#${userId}`)}</div>
            <div class="cf-search-row-meta">${meta.length ? meta.map((part) => `<span>${part}</span>`).join('') : '<span>ユーザー</span>'}</div>
          </div>
          <div class="cf-search-row-actions">${actions}</div>
        </div>`;
    }).join('');

    searchUsersEl.querySelectorAll('.cf-search-dm').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const row = btn.closest('.cf-search-row');
        const label = row ? (row.querySelector('.cf-search-row-title')?.textContent || '') : '';
        closeSearchModal();
        await startDirectChat(Number(btn.dataset.userId), label);
      });
    });

    searchUsersEl.querySelectorAll('.cf-search-request').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await sendFriendRequest(Number(btn.dataset.userId));
      });
    });
  }

  async function runSearchModalSearch() {
    if (!searchGroupsEl || !searchUsersEl) return;

    const query = searchInputEl ? searchInputEl.value.trim() : '';
    const seq = ++searchRequestSeq;

    searchGroupsEl.innerHTML = renderEmptyState('読み込み中...');
    searchUsersEl.innerHTML = query ? renderEmptyState('読み込み中...') : renderEmptyState('ユーザー名またはメールを入力すると表示されます');

    try {
      const [groupsData, usersData] = await Promise.all([
        apiFetch(query ? `/api/groups?q=${encodeURIComponent(query)}` : '/api/groups'),
        query ? apiFetch(`/api/users?q=${encodeURIComponent(query)}`) : Promise.resolve({ users: [] })
      ]);

      if (seq !== searchRequestSeq) return;

      renderSearchGroupResults(Array.isArray(groupsData) ? groupsData : (groupsData.groups || []));
      renderSearchUserResults(Array.isArray(usersData) ? usersData : (usersData.users || []), query);
    } catch (e) {
      if (seq !== searchRequestSeq) return;
      searchGroupsEl.innerHTML = renderEmptyState(`グループ検索に失敗: ${e.message}`);
      searchUsersEl.innerHTML = renderEmptyState(`ユーザー検索に失敗: ${e.message}`);
    }
  }

  async function refreshSearchResultsIfOpen() {
    if (!searchModalEl || searchModalEl.classList.contains('hidden')) return;
    await runSearchModalSearch();
  }

  if (groupModalEl) {
    groupModalEl.addEventListener('click', (e) => {
      if (e.target && e.target.dataset && e.target.dataset.closeGroup) closeGroupModal();
    });
  }
  if (groupModalCloseEl) groupModalCloseEl.addEventListener('click', closeGroupModal);
  if (groupSaveEl) groupSaveEl.addEventListener('click', saveGroupModal);
  if (groupDeleteEl) groupDeleteEl.addEventListener('click', deleteCurrentGroup);
  if (groupInviteEl) groupInviteEl.addEventListener('click', inviteSelectedFriends);
  if (groupFriendFilterEl) groupFriendFilterEl.addEventListener('input', renderGroupInviteCandidates);

  if (searchModalEl) {
    searchModalEl.addEventListener('click', (e) => {
      if (e.target && e.target.dataset && e.target.dataset.closeSearch) closeSearchModal();
    });
  }
  if (searchModalCloseEl) searchModalCloseEl.addEventListener('click', closeSearchModal);
  if (btnOpenSearch) btnOpenSearch.addEventListener('click', openSearchModal);
  if (searchInputEl) {
    searchInputEl.addEventListener('input', () => {
      if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        runSearchModalSearch().catch((e) => console.error(e));
      }, 180);
    });
  }

  if (mobileOverlayEl) {
    mobileOverlayEl.addEventListener('click', closeMobilePanels);
  }
  if (mobileMenuHomeEl) {
    mobileMenuHomeEl.addEventListener('click', async () => {
      closeMobilePanels();
      await selectHome();
    });
  }
  if (mobileMenuGroupsEl) {
    mobileMenuGroupsEl.addEventListener('click', () => {
      openMobileLeftSidebar();
    });
  }
  if (mobileMenuMembersEl) {
    mobileMenuMembersEl.addEventListener('click', () => {
      openMobileRightSidebar();
    });
  }
  if (mobileMenuCreateEl) {
    mobileMenuCreateEl.addEventListener('click', async () => {
      closeMobilePanels();
      const parentId = (mode === 'group' && selectedGroupId) ? selectedGroupId : null;
      await openGroupModal({ formMode: 'create', parentId });
    });
  }
  if (mobileMenuSearchEl) {
    mobileMenuSearchEl.addEventListener('click', () => {
      closeMobilePanels();
      openSearchModal();
    });
  }

  if (mobileLayoutMq) {
    if (typeof mobileLayoutMq.addEventListener === 'function') {
      mobileLayoutMq.addEventListener('change', handleMobileLayoutChange);
    } else if (typeof mobileLayoutMq.addListener === 'function') {
      mobileLayoutMq.addListener(handleMobileLayoutChange);
    }
  }

  document.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      collapseChatComposer(true);
      closeMobilePanels();
    }
  });

  const notifications = mountNotifications(root, apiFetch, syncMobileActiveState);
  exposeChronoFlowMobileBridge();

  ensureColorPalette();
  syncMobileMenuState();
  handleMobileLayoutChange();

  // ---- group tree helpers ----
  function buildChildrenMap(groups) {
    const map = new Map();
    groups.forEach((g) => {
      const key = g.parent_id == null ? 'root' : String(g.parent_id);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(g);
    });

    for (const [, arr] of map.entries()) {
      arr.sort((a, b) => {
        const ap = a.position ?? 0;
        const bp = b.position ?? 0;
        if (ap !== bp) return ap - bp;
        return Number(a.id) - Number(b.id);
      });
    }
    return map;
  }

  function collectSubtreeIds(rootId) {
    const map = buildChildrenMap(groupsCache);
    const out = new Set([Number(rootId)]);
    const stack = [String(rootId)];

    while (stack.length) {
      const key = stack.pop();
      const children = map.get(key) || [];
      children.forEach((child) => {
        const childId = Number(child.id);
        if (out.has(childId)) return;
        out.add(childId);
        stack.push(String(child.id));
      });
    }

    return out;
  }

  function flattenGroups(excludeIds = new Set()) {
    const childrenMap = buildChildrenMap(groupsCache);
    const rows = [];
    const seenGroupIds = new Set();
    const stack = [{ parentKey: 'root', depth: 0 }];

    while (stack.length) {
      const { parentKey, depth } = stack.pop();
      const children = (childrenMap.get(parentKey) || []).slice().reverse();

      children.forEach((group) => {
        const groupId = Number(group.id);
        if (seenGroupIds.has(groupId)) return;

        seenGroupIds.add(groupId);
        if (!excludeIds.has(groupId)) {
          rows.push({ group, depth });
        }

        stack.push({ parentKey: String(group.id), depth: depth + 1 });
      });
    }

    groupsCache.forEach((group) => {
      const groupId = Number(group.id);
      if (seenGroupIds.has(groupId)) return;
      if (!excludeIds.has(groupId)) rows.push({ group, depth: 0 });
    });

    return rows;
  }

  async function loadGroups() {
    const data = await apiFetch('/api/groups');
    groupsCache = Array.isArray(data) ? data : (data.groups || []);
    renderGroupTree();
  }

  function renderGroupTree() {
    if (!groupTreeEl) return;
    groupTreeEl.innerHTML = '';

    const childrenMap = buildChildrenMap(groupsCache);
    const renderedIds = new Set();

    function appendNode(g, depth) {
      const gid = Number(g.id);
      const childKey = String(g.id);
      const hasChildren = (childrenMap.get(childKey) || []).length > 0;
      const isCollapsed = !!collapsed[gid];

      const li = document.createElement('li');
      li.className = 'cf-tree-item';
      li.dataset.groupId = String(g.id);
      li.dataset.depth = String(depth);
      if (mode === 'group' && Number(selectedGroupId) === gid) li.classList.add('active');

      const indent = document.createElement('span');
      indent.className = 'indent';
      indent.style.width = `${depth * 14}px`;

      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'cf-tree-toggle';
      if (hasChildren) {
        toggle.textContent = isCollapsed ? '▶' : '▼';
        toggle.addEventListener('click', (e) => {
          e.stopPropagation();
          collapsed[gid] = !collapsed[gid];
          saveCollapsed();
          renderGroupTree();
        });
      } else {
        toggle.classList.add('placeholder');
        toggle.textContent = '';
      }

      const name = document.createElement('span');
      name.className = 'cf-tree-name';
      name.textContent = g.name;

      const actions = document.createElement('span');
      actions.className = 'cf-tree-actions';

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'cf-tree-action cf-tree-add-action';
      addBtn.title = '子グループを追加';
      addBtn.setAttribute('aria-label', '子グループを追加');
      addBtn.textContent = '+';
      addBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await openGroupModal({ formMode: 'create', parentId: gid });
      });

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'cf-tree-action cf-tree-edit-action';
      editBtn.title = 'グループ編集';
      editBtn.setAttribute('aria-label', 'グループを編集');
      editBtn.textContent = '編集';
      editBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await openGroupModal({ formMode: 'edit', group: g });
      });

      actions.appendChild(addBtn);
      actions.appendChild(editBtn);

      li.appendChild(indent);
      li.appendChild(toggle);
      li.appendChild(name);
      li.appendChild(actions);

      li.addEventListener('click', () => selectGroup(gid));
      groupTreeEl.appendChild(li);

      if (hasChildren && !isCollapsed) {
        renderNodes(childKey, depth + 1);
      }
    }

    function renderNodes(parentKey, depth) {
      const nodes = childrenMap.get(parentKey) || [];

      nodes.forEach((g) => {
        const gid = Number(g.id);
        if (renderedIds.has(gid)) return;
        renderedIds.add(gid);
        appendNode(g, depth);
      });
    }

    renderNodes('root', 0);

    groupsCache.forEach((g) => {
      const gid = Number(g.id);
      if (renderedIds.has(gid)) return;
      renderedIds.add(gid);
      appendNode(g, 0);
    });
  }

  // ---- sidebar (members / friends) ----
  async function loadMembers(groupId = selectedGroupId) {
    if (!membersEl) return;

    if (!groupId) {
      membersEl.innerHTML = '<div class="cf-muted">未選択</div>';
      return;
    }

    membersEl.innerHTML = '<div class="cf-muted">読み込み中...</div>';

    try {
      const data = await apiFetch(`/api/groups/${groupId}/members`);
      const members = data.members || [];
      const ownerId = data.owner_user_id || data.owner_id || null;
      const canManage = !!data.can_manage_roles || (data.current_user_role === 'admin');
      const currentUser = data.current_user_id || null;
      const isCurrentOwner = ownerId && Number(ownerId) === Number(currentUser || 0);
      groupOwnerId = ownerId;

      membersEl.innerHTML = '';

      if (!members.length) {
        membersEl.innerHTML = '<div class="cf-muted">メンバーがいません</div>';
        return;
      }

      members.forEach((m) => {
        const uid = Number(m.user_id || m.id || 0);
        const role = (m.role || '').toString();
        const isOwner = !!m.is_owner || (ownerId && Number(ownerId) === uid);

        const row = document.createElement('div');
        row.className = 'cf-member-row';

        const left = document.createElement('div');
        left.innerHTML = `
          <div class="cf-member-name">${escapeHtml(m.name || m.email || `User#${uid}`)}</div>
          <div class="cf-member-role">${escapeHtml(role)}${isOwner ? ' (owner)' : ''}</div>
        `;

        const right = document.createElement('div');
        right.className = 'cf-member-actions';

        const dmBtn = document.createElement('button');
        dmBtn.type = 'button';
        dmBtn.className = 'cf-btn small';
        dmBtn.textContent = '💬';
        dmBtn.title = 'ダイレクトメッセージ';
        dmBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          startDirectChat(uid, m.name || m.email || `User#${uid}`);
        });
        right.appendChild(dmBtn);

        if (canManage && uid && !isOwner && uid !== Number(currentUser || 0)) {
          const sel = document.createElement('select');
          sel.className = 'cf-select';
          sel.innerHTML = `
            <option value="member">member</option>
            <option value="admin">admin</option>
          `;
          sel.value = role;
          sel.addEventListener('change', async () => {
            const nextRole = sel.value;
            try {
              await apiFetch(`/api/groups/${groupId}/members/${uid}/role`, {
                method: 'PATCH',
                body: { role: nextRole }
              });
              await loadMembers(groupId);
            } catch (e) {
              alert(`更新に失敗: ${e.message}`);
              sel.value = role;
            }
          });
          right.appendChild(sel);
        }

        if (isCurrentOwner && uid && !isOwner && uid !== Number(currentUser || 0)) {
          const ownerBtn = document.createElement('button');
          ownerBtn.type = 'button';
          ownerBtn.className = 'cf-btn small';
          ownerBtn.textContent = 'オーナーにする';
          ownerBtn.title = 'このメンバーをグループ管理者（owner）に変更';
          ownerBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const label = m.name || m.email || `User#${uid}`;
            if (!window.confirm(`${label} をこのグループの管理者（owner）に変更しますか？`)) return;

            ownerBtn.disabled = true;
            try {
              await apiFetch(`/api/groups/${groupId}/members/${uid}/owner`, { method: 'PATCH' });
              await loadGroups();
              await loadMembers(groupId);
            } catch (e) {
              alert(`管理者変更に失敗: ${e.message}`);
              ownerBtn.disabled = false;
            }
          });
          right.appendChild(ownerBtn);
        }

        row.appendChild(left);
        row.appendChild(right);

        row.addEventListener('click', () => {
          startDirectChat(uid, m.name || m.email || `User#${uid}`);
        });

        membersEl.appendChild(row);
      });
    } catch (e) {
      console.error(e);
      membersEl.innerHTML = `<div class="cf-muted">読み込み失敗: ${escapeHtml(e.message)}</div>`;
    }
  }

  async function loadFriends() {
    if (!membersEl) return;

    if (friendAddSearchDebounceTimer) {
      clearTimeout(friendAddSearchDebounceTimer);
      friendAddSearchDebounceTimer = null;
    }
    friendAddSearchRequestSeq += 1;
    friendAddLastQuery = '';

    membersEl.innerHTML = '<div class="cf-muted">読み込み中...</div>';

    try {
      const data = await apiFetch('/api/friends');
      const friends = Array.isArray(data) ? data : (data.friends || data.users || []);

      membersEl.innerHTML = '';
      membersEl.appendChild(renderFriendAddSection());

      const friendListEl = document.createElement('div');
      friendListEl.className = 'cf-friend-list';
      membersEl.appendChild(friendListEl);

      if (!friends.length) {
        friendListEl.innerHTML = renderEmptyState('フレンドがいません');
        return;
      }

      friends.forEach((f) => {
        const uid = Number(f.id);
        const label = f.name || f.email || `User#${uid}`;

        const row = document.createElement('div');
        row.className = 'cf-friend-row';
        row.innerHTML = `
          <div>
            <div class="cf-member-name">${escapeHtml(label)}</div>
            <div class="cf-member-role">${escapeHtml(f.email || '')}</div>
          </div>
          <div class="cf-member-actions">
            <button type="button" class="cf-btn small cf-dm-btn">💬</button>
          </div>
        `;

        row.addEventListener('click', () => {
          startDirectChat(uid, label);
        });

        const dm = row.querySelector('.cf-dm-btn');
        if (dm) {
          dm.addEventListener('click', (e) => {
            e.stopPropagation();
            startDirectChat(uid, label);
          });
        }

        friendListEl.appendChild(row);
      });
    } catch (e) {
      console.error(e);
      membersEl.innerHTML = `<div class="cf-muted">フレンド取得失敗: ${escapeHtml(e.message)}</div>`;
    }
  }

  async function selectGroup(groupId) {
    closeMobilePanels();
    mode = 'group';
    selectedGroupId = Number(groupId);

    const g = groupsCache.find((x) => Number(x.id) === Number(groupId));
    if (selectedGroupLabelEl) {
      selectedGroupLabelEl.textContent = g ? g.name : `Group#${groupId}`;
    }
    if (rightTitleEl) rightTitleEl.textContent = 'メンバー';

    renderGroupTree();
    await loadMembers(selectedGroupId);
    await loadShareRequests();
    activeChatTab = 'human';
    setChatContext({ type: 'group', groupId: selectedGroupId });

    if (calendar) calendar.refetchEvents();
    syncMobileActiveState();
  }

  async function selectHome() {
    closeMobilePanels();
    mode = 'home';
    selectedGroupId = null;
    groupOwnerId = null;

    if (selectedGroupLabelEl) selectedGroupLabelEl.textContent = '個人';
    if (rightTitleEl) rightTitleEl.textContent = 'フレンド';

    renderGroupTree();
    await loadFriends();
    await loadShareRequests();
    activeChatTab = 'ai';
    setChatContext({ type: 'none' });

    if (calendar) calendar.refetchEvents();
    syncMobileActiveState();
  }

  if (chatFormEl) {
    chatFormEl.addEventListener('focusin', () => expandChatComposer());
    chatFormEl.addEventListener('keydown', (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Tab') expandChatComposer();
      if (event.key === 'Escape') collapseChatComposer();
    });
  }

  if (chatInputEl) {
    chatInputEl.addEventListener('focus', () => expandChatComposer());
    chatInputEl.addEventListener('click', () => expandChatComposer());
    chatInputEl.addEventListener('input', () => {
      resizeChatInput();
      if (chatInputEl.value.trim()) setChatInlineError('');
      updateChatSubmitState();
    });
    resizeChatInput();
    updateChatSubmitState();
  }

  function maybeCollapseExpandedChat(e) {
    const bar = document.querySelector('.cf-chatbar');
    if (!bar || !bar.classList.contains('expanded')) return;
    if (bar.contains(e.target)) return;
    collapseChatComposer(true);
  }

  document.addEventListener('mousedown', maybeCollapseExpandedChat);
  document.addEventListener('touchstart', maybeCollapseExpandedChat, { passive: true });

  const chatBarEl = chatBarElement();
  if (chatBarEl && !chatBarEl.dataset.cfBackgroundCloseBound) {
    chatBarEl.dataset.cfBackgroundCloseBound = '1';
    chatBarEl.addEventListener('mousedown', (event) => {
      if (!chatBarEl.classList.contains('expanded')) return;
      if (event.target === chatBarEl) collapseChatComposer(true);
    });
    chatBarEl.addEventListener('touchstart', (event) => {
      if (!chatBarEl.classList.contains('expanded')) return;
      if (event.target === chatBarEl) collapseChatComposer(true);
    }, { passive: true });
  }

  if (btnModeHome) {
    btnModeHome.addEventListener('click', () => { closeMobilePanels(); selectHome(); });
  }

  if (btnCreateGroup && !btnCreateGroup.dataset.cfBound) {
    btnCreateGroup.dataset.cfBound = '1';
    btnCreateGroup.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (toggleMobileMenu()) return;
      toggleCreateMenu();
    });
  }

  if (createGroupFromMenuEl && !createGroupFromMenuEl.dataset.cfBound) {
    createGroupFromMenuEl.dataset.cfBound = '1';
    createGroupFromMenuEl.addEventListener('click', async () => {
      closeCreateMenu();
      const parentId = (mode === 'group' && selectedGroupId) ? selectedGroupId : null;
      await openGroupModal({ formMode: 'create', parentId });
    });
  }

  if (openProblemReportEl && !openProblemReportEl.dataset.cfBound) {
    openProblemReportEl.dataset.cfBound = '1';
    openProblemReportEl.addEventListener('click', openProblemReportModal);
  }

  if (toggleThemeFromMenuEl && !toggleThemeFromMenuEl.dataset.cfBound) {
    toggleThemeFromMenuEl.dataset.cfBound = '1';
    toggleThemeFromMenuEl.addEventListener('click', (event) => {
      event.preventDefault();
      toggleBackgroundTheme();
    });
  }

  if (mobileMenuThemeEl && !mobileMenuThemeEl.dataset.cfBound) {
    mobileMenuThemeEl.dataset.cfBound = '1';
    mobileMenuThemeEl.addEventListener('click', (event) => {
      event.preventDefault();
      toggleBackgroundTheme();
    });
  }

  if (problemReportModalEl && !problemReportModalEl.dataset.cfBound) {
    problemReportModalEl.dataset.cfBound = '1';
    problemReportModalEl.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      if (target === problemReportModalEl || target.closest('[data-close-problem-report]')) {
        event.preventDefault();
        closeProblemReportModal();
      }
    });
  }

  if (problemReportCloseEl && !problemReportCloseEl.dataset.cfBound) {
    problemReportCloseEl.dataset.cfBound = '1';
    problemReportCloseEl.addEventListener('click', closeProblemReportModal);
  }

  if (problemReportFormEl && !problemReportFormEl.dataset.cfBound) {
    problemReportFormEl.dataset.cfBound = '1';
    problemReportFormEl.addEventListener('submit', submitProblemReport);
  }

  if (!root.dataset.cfProblemReportGlobalBound) {
    root.dataset.cfProblemReportGlobalBound = '1';

    document.addEventListener('click', (event) => {
      if (!createMenuEl || createMenuEl.classList.contains('hidden')) return;
      if (event.target && event.target.closest('#cf-create-menu, #cf-create-group')) return;
      closeCreateMenu();
    });

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      closeCreateMenu();
      closeProblemReportModal();
    });
  }

  // ---- chat ----
  function chatEndpointFor(ctx) {
    if (!ctx || ctx.type === 'none') return null;
    if (ctx.type === 'group' && ctx.groupId) return `/api/groups/${ctx.groupId}/chat_messages`;
    if (ctx.type === 'event' && ctx.eventId) return `/api/events/${ctx.eventId}/chat_messages`;
    if (ctx.type === 'direct' && ctx.directChatId) return `/api/direct_chats/${ctx.directChatId}/chat_messages`;
    return null;
  }

  function stopChat() {
    if (chatPollTimer) {
      clearInterval(chatPollTimer);
      chatPollTimer = null;
    }
  }

  function humanChatAvailable() {
    return !!chatEndpointFor(chatContext);
  }

  function aiScopeForCurrentState() {
    if (mode === 'group' && selectedGroupId) {
      const group = groupsCache.find((item) => Number(item.id) === Number(selectedGroupId));
      return {
        scope: 'group',
        groupId: Number(selectedGroupId),
        label: group ? `（${group.name} / AI補助）` : `（Group#${selectedGroupId} / AI補助）`,
        tabLabel: 'AI補助',
        placeholder: 'AIに相談…（返信案 / 会議候補 / 調整案）'
      };
    }

    return {
      scope: 'home',
      groupId: null,
      label: '（個人AI秘書）',
      tabLabel: 'AI秘書',
      placeholder: 'AI秘書に相談…（空き時間 / 会議候補 / 予定整理）'
    };
  }

  function aiScopeKey() {
    const scope = aiScopeForCurrentState();
    return `${scope.scope}:${scope.groupId || 'home'}`;
  }

  function aiTabAvailable() {
    if (mode === 'group' && selectedGroupId) return true;
    return mode === 'home' && chatContext.type === 'none';
  }

  function updateChatHeader() {
    if (!chatScopeEl) return;

    if (activeChatTab === 'ai' && aiTabAvailable()) {
      const scope = aiScopeForCurrentState();
      chatScopeEl.textContent = scope.label;
      if (chatBackBtn) {
        chatBackBtn.textContent = '← カレンダー';
        chatBackBtn.classList.remove('hidden');
      }
      return;
    }

    if (chatContext.type === 'none') {
      chatScopeEl.textContent = '（グループ未選択）';
      if (chatBackBtn) chatBackBtn.classList.add('hidden');
      return;
    }

    if (chatContext.type === 'group') {
      const g = groupsCache.find((x) => Number(x.id) === Number(chatContext.groupId));
      chatScopeEl.textContent = g ? `（${g.name}）` : `（Group#${chatContext.groupId}）`;
      if (chatBackBtn) chatBackBtn.classList.add('hidden');
      return;
    }

    if (chatContext.type === 'event') {
      const title = (chatContext.eventTitle || '').toString().trim();
      chatScopeEl.textContent = title ? `（${title}）` : `（Event#${chatContext.eventId}）`;
      if (chatBackBtn) {
        chatBackBtn.textContent = '← AI秘書';
        chatBackBtn.classList.remove('hidden');
      }
      return;
    }

    if (chatContext.type === 'direct') {
      const name = (chatContext.userName || '').toString().trim();
      chatScopeEl.textContent = name ? `（${name}）` : '（ダイレクトメッセージ）';
      if (chatBackBtn) {
        chatBackBtn.textContent = '← カレンダー';
        chatBackBtn.classList.remove('hidden');
      }
    }
  }

  function renderEmptyChat(message) {
    if (!chatMessagesEl) return;
    chatMessagesEl.innerHTML = `<div class="cf-muted">${escapeHtml(message)}</div>`;
    scrollChatToLatest();
  }

  function ensureChatErrorElement() {
    if (chatErrorEl || !chatFormEl || !chatFormEl.parentNode) return chatErrorEl;

    chatErrorEl = document.createElement('div');
    chatErrorEl.id = 'cf-chat-error';
    chatErrorEl.className = 'cf-chat-error hidden';
    chatErrorEl.setAttribute('aria-live', 'polite');
    chatFormEl.parentNode.insertBefore(chatErrorEl, chatFormEl.nextSibling);
    return chatErrorEl;
  }

  function setChatInlineError(message) {
    const el = ensureChatErrorElement();
    if (!el) return;

    const text = (message || '').toString().trim();
    el.textContent = text;
    el.classList.toggle('hidden', !text);
  }

  function updateChatSubmitState() {
    if (!chatSubmitBtnEl || !chatInputEl) return;

    chatSubmitBtnEl.disabled = chatSendInProgress || !chatInputEl.value.trim();
  }

  function setChatSubmitting(isSubmitting) {
    chatSendInProgress = !!isSubmitting;
    if (aiRefreshBtnEl) aiRefreshBtnEl.disabled = chatSendInProgress;
    if (chatSubmitBtnEl) {
      chatSubmitBtnEl.textContent = chatSendInProgress
        ? ((activeChatTab === 'ai' && aiTabAvailable()) ? '相談中...' : '送信中...')
        : ((activeChatTab === 'ai' && aiTabAvailable()) ? '相談' : '送信');
    }
    updateChatSubmitState();
  }

  function updateChatUi({ load = true } = {}) {
    const humanVisible = humanChatAvailable();
    const aiVisible = aiTabAvailable();
    const aiScope = aiScopeForCurrentState();

    if (activeChatTab === 'ai' && !aiVisible) activeChatTab = humanVisible ? 'human' : 'ai';
    if (activeChatTab === 'human' && !humanVisible) activeChatTab = aiVisible ? 'ai' : 'human';

    if (chatHumanTabEl) {
      chatHumanTabEl.classList.toggle('hidden', !humanVisible);
      chatHumanTabEl.classList.toggle('active', humanVisible && activeChatTab === 'human');
      chatHumanTabEl.textContent = 'チャット';
    }

    if (chatAiTabEl) {
      chatAiTabEl.classList.toggle('hidden', !aiVisible);
      chatAiTabEl.classList.toggle('active', aiVisible && activeChatTab === 'ai');
      chatAiTabEl.textContent = aiScope.tabLabel;
    }

    if (aiRefreshBtnEl) {
      aiRefreshBtnEl.classList.toggle('hidden', !(aiVisible && activeChatTab === 'ai'));
    }

    if (chatInputEl) {
      chatInputEl.placeholder = (activeChatTab === 'ai' && aiVisible) ? aiScope.placeholder : 'メッセージ...';
    }

    if (chatSubmitBtnEl) {
      chatSubmitBtnEl.textContent = chatSendInProgress
        ? ((activeChatTab === 'ai' && aiVisible) ? '相談中...' : '送信中...')
        : ((activeChatTab === 'ai' && aiVisible) ? '相談' : '送信');
      updateChatSubmitState();
    }

    updateChatHeader();
    syncMobileActiveState();

    if (load) {
      renderActiveChatPanel().catch((e) => console.error(e));
    }
  }

  async function loadHumanChatMessages() {
    const endpoint = chatEndpointFor(chatContext);
    if (!endpoint) {
      renderEmptyChat('送信先がありません');
      return;
    }

    const data = await apiFetch(`${endpoint}?limit=80`);
    if (activeChatTab !== 'human' || endpoint !== chatEndpointFor(chatContext)) return;
    const msgs = data.messages || [];

    chatMessagesEl.innerHTML = '';
    msgs.forEach((m) => {
      const p = document.createElement('p');
      p.className = 'cf-chat-line';

      const t = m.created_at ? new Date(m.created_at) : null;
      const at = t && !Number.isNaN(t.getTime()) ? `${pad2(t.getHours())}:${pad2(t.getMinutes())}` : '';

      const who = m.user_name || (m.user && (m.user.name || m.user.email)) || 'user';
      p.innerHTML = `<span class="who">${escapeHtml(who)}</span><span class="at">${escapeHtml(at)}</span>：${escapeHtml(m.body)}`;
      chatMessagesEl.appendChild(p);
    });

    scrollChatToLatest();
  }

  function formatAiDate(date) {
    if (!date || Number.isNaN(date.getTime())) return '';
    return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`;
  }

  function formatAiMonthDay(date) {
    if (!date || Number.isNaN(date.getTime())) return '';
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }

  function formatAiRecommendationRange(recommendation, fullDate = false) {
    if (!recommendation || !recommendation.start_at || !recommendation.end_at) return '';

    const startAt = new Date(recommendation.start_at);
    const endAt = new Date(recommendation.end_at);
    if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime())) return '';

    if (recommendation.all_day) {
      const inclusiveEnd = new Date(endAt.getTime());
      inclusiveEnd.setDate(inclusiveEnd.getDate() - 1);
      const endForDisplay = inclusiveEnd < startAt ? startAt : inclusiveEnd;
      const sameDay = startAt.getFullYear() === endForDisplay.getFullYear() &&
        startAt.getMonth() === endForDisplay.getMonth() &&
        startAt.getDate() === endForDisplay.getDate();
      return sameDay
        ? `${formatAiDate(startAt)} 終日`
        : `${formatAiDate(startAt)}〜${formatAiDate(endForDisplay)} 終日`;
    }

    const dateLabel = fullDate ? formatAiDate : formatAiMonthDay;
    const endDateLabel = formatAiDate(startAt) === formatAiDate(endAt) ? '' : `${dateLabel(endAt)} `;
    return `${dateLabel(startAt)} ${pad2(startAt.getHours())}:${pad2(startAt.getMinutes())} - ${endDateLabel}${pad2(endAt.getHours())}:${pad2(endAt.getMinutes())}`;
  }

  function aiRecommendationBundleView(recommendation) {
    const events = recommendation.payload && recommendation.payload.events;
    if (!Array.isArray(events) || events.length < 2) return null;

    const dates = events.map((event) => {
      const startAt = event && event.start_at ? new Date(event.start_at) : null;
      const endAt = event && event.end_at ? new Date(event.end_at) : null;
      if (!startAt || !endAt || Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime()) || endAt <= startAt) return null;
      if (event.all_day) endAt.setDate(endAt.getDate() - 1);
      return { startAt, endAt: endAt < startAt ? startAt : endAt };
    });
    const period = dates.every(Boolean)
      ? `${formatAiDate(new Date(Math.min(...dates.map((date) => date.startAt.getTime()))))}〜${formatAiDate(new Date(Math.max(...dates.map((date) => date.endAt.getTime()))))}`
      : '日時を確認してください';
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const summary = `全${events.length}件 / 対象期間: ${period} / 表示時刻: ${timeZone}`;
    const rows = events.map((event, index) => {
      const range = dates[index] ? formatAiRecommendationRange(event, true) : '日時を確認してください';
      return `<li><div>${escapeHtml(range)}</div><div>${escapeHtml((event && event.title) || recommendation.title || '候補イベント')}</div></li>`;
    }).join('');

    return {
      count: events.length,
      summary,
      html: `<details class="cf-ai-bundle"><summary>全${events.length}件の日時を確認</summary><ol class="cf-ai-bundle-list">${rows}</ol></details>`
    };
  }

  function aiRecommendationActionLabel(recommendation) {
    switch ((recommendation && recommendation.kind) || '') {
      case 'group_event_copy':
        return '追加（コピー）';
      case 'event_update':
        return '変更する';
      case 'event_delete':
        return '削除する';
      case 'event_reminder':
        return 'リマインダー追加';
      case 'memory_save':
        return '記憶する';
      default:
        return '予定に追加';
    }
  }

  function aiRecommendationConfirmQuestion(kind) {
    switch (kind || '') {
      case 'event_update':
        return 'この変更を実行しますか？';
      case 'event_delete':
        return 'この予定を削除しますか？';
      case 'event_reminder':
        return 'このリマインダーを設定しますか？';
      case 'memory_save':
        return 'この内容をAI秘書のメモリーに保存しますか？';
      default:
        return 'この予定を追加しますか？';
    }
  }

  function aiRecommendationRequiresConfirmation(kind) {
    return ['event_update', 'event_delete', 'event_reminder', 'group_event_copy', 'memory_save'].includes(kind || '');
  }

  function aiRecommendationDoneMessage(kind, data) {
    if (['archived', 'dismissed'].includes(data?.recommendation?.status)) {
      return 'この候補はすでに無効です。操作は行われませんでした。';
    }
    if (data?.recommendation?.status === 'accepted_copy' && !('events' in data)) {
      return 'この候補はすでに反映済みです。';
    }
    switch (kind) {
      case 'event_update':
        return '予定を変更しました';
      case 'event_delete':
        return '予定を削除しました';
      case 'event_reminder':
        return data && data.reminder ? 'リマインダーを追加しました' : 'リマインダーを設定しました';
      case 'memory_save':
        return data && data.memory ? 'メモリーに保存しました' : '保存しました';
      default:
        return data && data.event ? '予定に追加しました' : '予定を追加しました';
    }
  }

  function renderAiConversation(data) {
    if (!chatMessagesEl) return;

    const messages = data.messages || [];
    const recommendations = data.recommendations || [];
    chatMessagesEl.innerHTML = '';

    if (!messages.length && !recommendations.length) {
      renderEmptyChat('AI秘書に相談するか、「AI更新」を押してください。');
      return;
    }

    messages.forEach((message) => {
      const line = document.createElement('div');
      line.className = `cf-ai-line ${message.role || 'assistant'}`;

      const t = message.created_at ? new Date(message.created_at) : null;
      const at = t && !Number.isNaN(t.getTime()) ? `${pad2(t.getHours())}:${pad2(t.getMinutes())}` : '';
      const roleLabel = message.role === 'user' ? 'あなた' : 'AI';
      const bodyHtml = escapeHtml(message.body || '').replaceAll('\n', '<br>');

      line.innerHTML = `
        <div class="cf-ai-meta">
          <span class="cf-ai-role">${escapeHtml(roleLabel)}</span>
          <span class="cf-ai-at">${escapeHtml(at)}</span>
        </div>
        <div class="cf-ai-body">${bodyHtml}</div>
      `;
      chatMessagesEl.appendChild(line);
    });

    if (recommendations.length) {
      const section = document.createElement('div');
      section.className = 'cf-ai-recommendations';
      const hasOnlyMemories = recommendations.every((recommendation) => recommendation.kind === 'memory_save');
      section.innerHTML = `<div class="cf-ai-section-title">${hasOnlyMemories ? '保存候補' : 'おすすめ予定'}</div>`;

      recommendations.forEach((recommendation) => {
        const item = document.createElement('div');
        item.className = 'cf-ai-card';
        item.dataset.recommendationId = String(recommendation.id);

        item.dataset.recommendationKind = recommendation.kind || '';

        const meta = [];
        const bundleView = aiRecommendationBundleView(recommendation);
        const rangeLabel = bundleView ? bundleView.summary : formatAiRecommendationRange(recommendation);
        if (rangeLabel) meta.push(rangeLabel);
        if (recommendation.status === 'later') meta.push('あとで');

        const confirmParts = [recommendation.title || '候補イベント'];
        if (meta.length) confirmParts.push(meta.join(' / '));
        if (recommendation.description) confirmParts.push(recommendation.description);
        item.dataset.aiConfirmMessage = `${confirmParts.join('\n')}\n\n${aiRecommendationConfirmQuestion(recommendation.kind || '')}`;

        const actionLabel = bundleView && recommendation.kind === 'draft_event'
          ? `${bundleView.count}件を予定に追加`
          : aiRecommendationActionLabel(recommendation);

        item.innerHTML = `
          <div class="cf-ai-card-title">${escapeHtml(recommendation.title || '候補イベント')}</div>
          ${recommendation.description ? `<div class="cf-ai-card-desc">${escapeHtml(recommendation.description)}</div>` : ''}
          ${meta.length ? `<div class="cf-ai-card-meta">${escapeHtml(meta.join(' / '))}</div>` : ''}
          ${recommendation.reason ? `<div class="cf-ai-card-reason">${escapeHtml(recommendation.reason)}</div>` : ''}
          ${bundleView ? bundleView.html : ''}
          ${recommendation.payload?.route_attribution === 'Google Maps' ? '<div class="cf-route-attribution" translate="no">Google Maps</div>' : ''}
          <div class="cf-ai-card-actions">
            <button class="cf-btn small" type="button" data-ai-rec-action="accept" data-ai-rec-id="${recommendation.id}">${escapeHtml(actionLabel)}</button>
            <button class="cf-btn small" type="button" data-ai-rec-action="later" data-ai-rec-id="${recommendation.id}">あとで</button>
            <button class="cf-btn small danger" type="button" data-ai-rec-action="dismiss" data-ai-rec-id="${recommendation.id}">興味なし</button>
          </div>
        `;
        section.appendChild(item);
      });

      chatMessagesEl.appendChild(section);
    }

    scrollChatToLatest();
  }

  // Loading, refreshing and sending all replace the same conversation view.
  let aiProgress;
  async function showAiResponse(request, { progress, requireReply = false } = {}) {
    const requestId = ++aiLoadSeq;
    const scope = aiScopeKey();
    const current = () => requestId === aiLoadSeq && activeChatTab === 'ai' && aiTabAvailable() && aiScopeKey() === scope;
    aiProgress?.remove();
    aiProgress = null;
    if (progress) {
      aiProgress = document.createElement('div');
      aiProgress.className = 'cf-muted';
      aiProgress.setAttribute('role', 'status');
      aiProgress.innerHTML = escapeHtml(progress);
      chatMessagesEl.appendChild(aiProgress);
      scrollChatToLatest();
    }

    try {
      const data = await request();
      if (!current()) return;
      if (!Array.isArray(data?.messages) || !Array.isArray(data.recommendations) ||
          !data.messages.every(message => typeof message?.body === 'string' && ['user', 'assistant', 'system'].includes(message.role)) ||
          !data.recommendations.every(item => Number.isSafeInteger(item?.id) && item.id > 0) ||
          (requireReply && !data.messages.some(message => message.role === 'assistant' && message.body.trim()))) {
        throw new Error('AIの応答を読み取れませんでした。');
      }
      renderAiConversation(data);
      return data;
    } catch (error) {
      if (current()) throw error;
    } finally {
      if (requestId === aiLoadSeq) {
        aiProgress?.remove();
        aiProgress = null;
      }
    }
  }

  async function fetchAiConversation() {
    const scope = aiScopeForCurrentState();
    const params = new URLSearchParams();
    params.set('scope', scope.scope);
    if (scope.groupId) params.set('group_id', String(scope.groupId));
    return apiFetch(`/api/ai_chat?${params.toString()}`);
  }

  async function loadAiConversation({ allowSeed = true } = {}) {
    if (!aiTabAvailable()) {
      renderEmptyChat('AIを利用できる文脈ではありません。');
      return;
    }

    chatMessagesEl.innerHTML = '';
    const data = await showAiResponse(fetchAiConversation, { progress: 'AIを読み込み中...' });
    if (!data) return;

    const key = aiScopeKey();
    if (allowSeed && !aiSeededScopes.has(key) && !(data.messages || []).length && !(data.recommendations || []).length) {
      if (await refreshAiConversation()) aiSeededScopes.add(key);
    }
  }

  async function refreshAiConversation() {
    if (!aiTabAvailable() || chatSendInProgress) return;

    const scope = aiScopeForCurrentState();
    return showAiResponse(() => apiFetch('/api/ai_chat/refresh', {
      method: 'POST',
      body: { scope: scope.scope, group_id: scope.groupId }
    }), { progress: 'AIが候補を更新中...' });
  }

  function removeAiRecommendationCard(recommendationId) {
    if (!chatMessagesEl || !recommendationId) return;

    const card = chatMessagesEl.querySelector(`[data-recommendation-id="${recommendationId}"]`);
    if (!card) return;

    const section = card.closest('.cf-ai-recommendations');
    card.remove();

    if (section && !section.querySelector('[data-recommendation-id]')) {
      section.remove();
    }

    scrollChatToLatest();
  }

  async function acceptAiRecommendation(recommendationId) {
    const path = `/api/ai_recommendations/${recommendationId}/accept_copy`;
    const scope = aiScopeKey();
    try {
      return await apiFetch(path, { method: 'POST' });
    } catch (error) {
      const token = error.data?.confirmation_token;
      if (error.status !== 409 || error.data?.code !== 'conflict' || typeof token !== 'string' || !token) throw error;
      if (activeChatTab !== 'ai' || !aiTabAvailable() || scope !== aiScopeKey() ||
          !chatMessagesEl.querySelector(`[data-recommendation-id="${recommendationId}"]`)) return;
      if (!window.confirm(error.data.error || '既存の予定と時間が重なります。重ねて追加しますか？')) return;
      // The confirmation applies only to the exact conflict returned by the server.
      return apiFetch(path, { method: 'POST', body: { confirmation_token: token } });
    }
  }

  async function handleAiRecommendationAction(action, recommendationId) {
    if (!recommendationId) return;

    if (action === 'accept') {
      const card = chatMessagesEl ? chatMessagesEl.querySelector(`[data-recommendation-id="${recommendationId}"]`) : null;
      const confirmMessage = card && card.dataset.aiConfirmMessage ? card.dataset.aiConfirmMessage : 'この操作を実行しますか？';
      const recommendationKind = card && card.dataset.recommendationKind ? card.dataset.recommendationKind : '';
      if (aiRecommendationRequiresConfirmation(recommendationKind) && !window.confirm(confirmMessage)) return;

      const data = await acceptAiRecommendation(recommendationId);
      if (data === undefined) return;
      if (!data?.event && !(data?.ok && data.recommendation)) throw new Error('操作結果を確認できませんでした。');
      if (calendar && mode === 'home') calendar.refetchEvents();
      removeAiRecommendationCard(recommendationId);
      alert(aiRecommendationDoneMessage(recommendationKind, data));
      keepChatComposerOpenAfterSend();
      return;
    }

    const feedbackAction = action === 'later' ? 'later' : 'dismissed';
    const result = await apiFetch(`/api/ai_recommendations/${recommendationId}/feedback`, {
      method: 'POST',
      body: { feedback_action: feedbackAction, status: feedbackAction }
    });
    if (!result?.ok) throw new Error('操作結果を確認できませんでした。');
    if (activeChatTab === 'ai' && !chatSendInProgress) await loadAiConversation({ allowSeed: false });
  }

  async function renderActiveChatPanel() {
    stopChat();

    if (activeChatTab === 'ai' && aiTabAvailable()) {
      await loadAiConversation();
      return;
    }

    const endpoint = chatEndpointFor(chatContext);
    if (!endpoint) {
      if (aiTabAvailable()) renderEmptyChat('AI秘書に相談してください。');
      else renderEmptyChat('送信先がありません');
      return;
    }

    await loadHumanChatMessages();
    chatPollTimer = setInterval(() => {
      if (activeChatTab !== 'human') return;
      loadHumanChatMessages().catch((e) => console.error(e));
    }, 5000);
    root._cfChatPollTimer = chatPollTimer;
  }

  function setChatContext(ctx) {
    chatContext = ctx || { type: 'none' };
    updateChatUi({ load: true });
    syncMobileActiveState();
  }

  function resetChatAfterEventMutation() {
    if (!chatContext || chatContext.type !== 'event') return;

    if (mode === 'group' && selectedGroupId) {
      activeChatTab = 'human';
      setChatContext({ type: 'group', groupId: Number(selectedGroupId) });
    } else {
      activeChatTab = 'ai';
      setChatContext({ type: 'none' });
    }
  }

  async function startDirectChat(userId, userLabel) {
    closeMobilePanels();
    try {
      const data = await apiFetch('/api/direct_chats', {
        method: 'POST',
        body: { user_id: Number(userId) }
      });

      const directChatId =
        (data && data.direct_chat && data.direct_chat.id) ||
        data.id ||
        data.direct_chat_id;

      if (!directChatId) throw new Error('direct_chat_id not returned');

      activeChatTab = 'human';
      setChatContext({
        type: 'direct',
        directChatId: Number(directChatId),
        userId: Number(userId),
        userName: userLabel || (data.peer && data.peer.name) || ''
      });
    } catch (e) {
      alert(`DM開始に失敗: ${e.message}`);
    }
  }

  if (chatBackBtn) {
    chatBackBtn.addEventListener('click', () => {
      const screen = currentMobileScreen();

      if (screen === 'event_chat') {
        openPersonalAiFromMobileBack();
        return;
      }

      if (screen === 'personal_ai' || screen === 'group_ai' || screen === 'direct_chat' || screen === 'group_chat') {
        goCalendarFromMobileBack();
        return;
      }

      if (mode === 'group' && selectedGroupId) {
        activeChatTab = 'human';
        setChatContext({ type: 'group', groupId: Number(selectedGroupId) });
      } else {
        activeChatTab = 'ai';
        setChatContext({ type: 'none' });
      }
    });
  }

  if (chatHumanTabEl) {
    chatHumanTabEl.addEventListener('click', () => {
      if (!humanChatAvailable()) return;
      activeChatTab = 'human';
      expandChatComposer();
      updateChatUi({ load: true });
    });
  }

  if (chatAiTabEl) {
    chatAiTabEl.addEventListener('click', () => {
      if (!aiTabAvailable()) return;
      activeChatTab = 'ai';
      expandChatComposer();
      updateChatUi({ load: true });
    });
  }

  if (aiRefreshBtnEl) {
    aiRefreshBtnEl.addEventListener('click', () => {
      if (!aiTabAvailable()) return;
      expandChatComposer();
      refreshAiConversation().catch((e) => {
        console.error(e);
        alert(`AI更新に失敗: ${e.message}`);
      });
    });
  }

  if (chatMinimizeBtnEl) {
    chatMinimizeBtnEl.addEventListener('click', () => collapseChatComposer(true));
  }

  if (chatMessagesEl && !chatMessagesEl.dataset.cfAiBound) {
    chatMessagesEl.dataset.cfAiBound = '1';
    const pendingActions = new Set();
    chatMessagesEl.addEventListener('click', (event) => {
      const target = event.target.closest('[data-ai-rec-action]');
      if (!target) return;
      const action = target.dataset.aiRecAction;
      const recommendationId = Number(target.dataset.aiRecId || '0');
      if (!recommendationId || pendingActions.has(recommendationId)) return;
      const card = chatMessagesEl.querySelector(`[data-recommendation-id="${recommendationId}"]`);
      const buttons = card?.querySelectorAll?.('[data-ai-rec-action]') || [target];
      pendingActions.add(recommendationId);
      buttons.forEach(button => { button.disabled = true; });
      handleAiRecommendationAction(action, recommendationId).catch((e) => {
        if (e.status === 409 && e.data?.code === 'duplicate') {
          alert(e.data.error || '同じ予定がすでにあります。');
          return;
        }
        if (e.status === 409 && e.data?.code === 'conflict') {
          alert('予定の重なりが変わりました。もう一度確認してください。');
          return;
        }
        console.error(e);
        alert(`AI操作に失敗: ${e.message}`);
      }).finally(() => {
        pendingActions.delete(recommendationId);
        buttons.forEach(button => { button.disabled = false; });
      });
    });
  }

  if (chatFormEl) {
    chatFormEl.addEventListener('submit', async (e) => {
      e.preventDefault();
      const draft = chatInputEl.value;
      const text = draft.trim();

      if (!text) {
        setChatInlineError('入力してください。');
        updateChatSubmitState();
        return;
      }

      if (chatSendInProgress) return;

      setChatInlineError('');
      setChatSubmitting(true);

      try {
        if (activeChatTab === 'ai' && aiTabAvailable()) {
          const scope = aiScopeForCurrentState();
          const data = await showAiResponse(() => apiFetch('/api/ai_chat/messages', {
            method: 'POST',
            body: { scope: scope.scope, group_id: scope.groupId, body: text }
          }), { requireReply: true });
          if (!data) return;
          if (chatInputEl.value === draft) chatInputEl.value = '';
          resizeChatInput();
          keepChatComposerOpenAfterSend();
          return;
        }

        const endpoint = chatEndpointFor(chatContext);
        if (!endpoint) {
          setChatInlineError('送信先がありません。');
          return;
        }

        const data = await apiFetch(endpoint, {
          method: 'POST',
          body: { body: text }
        });
        if (activeChatTab !== 'human' || endpoint !== chatEndpointFor(chatContext)) return;
        if (!data?.message) throw new Error('送信結果を確認できませんでした。');
        if (chatInputEl.value === draft) chatInputEl.value = '';
        resizeChatInput();
        await loadHumanChatMessages();
        keepChatComposerOpenAfterSend();
      } catch (err) {
        console.error(err);
        setChatInlineError('送信に失敗しました。少し待って再度お試しください。');
      } finally {
        setChatSubmitting(false);
      }
    });
  }

  // ---- calendar ----
  if (!calendarEl) return;

  if (calendarEl._cfCalendar) {
    try { calendarEl._cfCalendar.destroy(); } catch (e) {}
    calendarEl._cfCalendar = null;
    calendarEl.innerHTML = '';
  }

  function ensureFullCalendarReady() {
    return typeof window.FullCalendar !== 'undefined' && window.FullCalendar && window.FullCalendar.Calendar;
  }

  function applyMonthViewSizing() {
    if (!calendarEl) return;

    if (!isMobileLayout()) {
      calendarEl.style.removeProperty('--cf-month-cell-size');
      return;
    }

    const usableWidth = Math.max(280, calendarEl.clientWidth || window.innerWidth || 0);
    const squareSize = Math.max(38, Math.floor((usableWidth - 8) / 7));
    calendarEl.style.setProperty('--cf-month-cell-size', `${squareSize}px`);
  }


  function cfParseIso(value) {
    return parseCalendarDateValue(value);
  }

  function cfBarPad2(value) {
    return String(value).padStart(2, '0');
  }

  function cfDateKey(date) {
    return `${date.getFullYear()}-${cfBarPad2(date.getMonth() + 1)}-${cfBarPad2(date.getDate())}`;
  }

  function cfKeyToDate(key) {
    const parts = String(key || '').split('-').map((value) => Number(value));
    if (parts.length !== 3 || parts.some((value) => !Number.isFinite(value))) return null;
    return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
  }

  function cfAddDaysToKey(key, days) {
    const d = cfKeyToDate(key);
    if (!d) return key;
    d.setDate(d.getDate() + days);
    return cfDateKey(d);
  }

  function cfIsMidnight(date) {
    return !!date &&
      date.getHours() === 0 &&
      date.getMinutes() === 0 &&
      date.getSeconds() === 0;
  }

  function cfIsMonthView() {
    return !!(calendar && calendar.view && calendar.view.type === 'dayGridMonth');
  }

  function cfNeedsMonthBarFix(raw) {
    if (!raw || raw.allDay) return false;

    const ext = raw.extendedProps || {};
    const start = cfParseIso(ext.actual_start || raw.start);
    const end = cfParseIso(ext.actual_end || raw.end);

    if (!start || !end) return false;
    if (!cfIsMidnight(start) || !cfIsMidnight(end)) return false;

    return cfDateKey(end) > cfDateKey(start);
  }

  function cfNormalizeMonthBars(events) {
    if (!cfIsMonthView()) return events || [];

    return (events || []).map((raw) => {
      if (!cfNeedsMonthBarFix(raw)) return raw;

      const ext = raw.extendedProps || {};
      const originalStart = ext.actual_start || raw.start;
      const originalEnd = ext.actual_end || raw.end;

      const start = cfParseIso(originalStart);
      const end = cfParseIso(originalEnd);
      if (!start || !end) return raw;

      const startKey = cfDateKey(start);
      const endKey = cfDateKey(end);

      return {
        ...raw,
        start: `${startKey}T00:00:00`,
        end: `${cfAddDaysToKey(endKey, 1)}T00:00:00`,
        allDay: true,
        extendedProps: {
          ...ext,
          __cf_barfix: true,
          __originalStart: originalStart,
          __originalEnd: originalEnd,
          __originalAllDay: !!raw.allDay
        }
      };
    });
  }



  function cfMonthBarParseDate(value) {
    return parseCalendarDateValue(value);
  }

  function cfMonthBarPad2(value) {
    return String(value).padStart(2, '0');
  }

  function cfMonthBarDateKey(date) {
    return `${date.getFullYear()}-${cfMonthBarPad2(date.getMonth() + 1)}-${cfMonthBarPad2(date.getDate())}`;
  }

  function cfMonthBarKeyToDate(key) {
    const parts = String(key || '').split('-').map((value) => Number(value));
    if (parts.length !== 3 || parts.some((value) => !Number.isFinite(value))) return null;
    return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
  }

  function cfMonthBarAddDays(key, days) {
    const d = cfMonthBarKeyToDate(key);
    if (!d) return key;
    d.setDate(d.getDate() + days);
    return cfMonthBarDateKey(d);
  }

  function cfMonthBarIsMonthView() {
    return !!(calendar && calendar.view && calendar.view.type === 'dayGridMonth');
  }

  function cfMonthBarSegmentKeys(raw) {
    if (!raw) return [];

    const ext = raw.extendedProps || {};
    const start = cfMonthBarParseDate(ext.actual_start || raw.start);
    const end = cfMonthBarParseDate(ext.actual_end || raw.end);

    if (!start || !end) return [];

    const startKey = cfMonthBarDateKey(start);
    const endKey = cfMonthBarDateKey(end);

    if (endKey <= startKey) return [];

    let lastKey = endKey;

    // FullCalendar の allDay end は排他的なので、allDay の場合だけ最終日を1日前にする。
    // timed の 0:00〜0:00 複数日イベントは、ユーザー指定の終了日を含めて表示する。
    if (raw.allDay) {
      lastKey = cfMonthBarAddDays(endKey, -1);
    }

    if (lastKey < startKey) return [];

    const keys = [];
    let cursor = startKey;
    let safety = 0;

    while (cursor <= lastKey && safety < 45) {
      keys.push(cursor);
      cursor = cfMonthBarAddDays(cursor, 1);
      safety += 1;
    }

    return keys;
  }

  function cfSplitMonthEventBarsByDay(events) {
    if (!cfMonthBarIsMonthView()) return events || [];

    const out = [];

    (events || []).forEach((raw) => {
      const keys = cfMonthBarSegmentKeys(raw);

      if (keys.length <= 1) {
        out.push(raw);
        return;
      }

      const ext = raw.extendedProps || {};
      const originalStart = ext.actual_start || raw.start;
      const originalEnd = ext.actual_end || raw.end;
      const originalId = raw.id;

      keys.forEach((key) => {
        out.push({
          ...raw,
          id: `${originalId}__cf_month_day__${key}`,
          start: `${key}T00:00:00`,
          end: `${cfMonthBarAddDays(key, 1)}T00:00:00`,
          allDay: true,
          extendedProps: {
            ...ext,
            original_id: originalId,
            actual_start: originalStart,
            actual_end: originalEnd,
            actual_all_day: !!raw.allDay,
            cf_month_day_segment: true,
            cf_month_segment_date: key
          }
        });
      });
    });

    return out;
  }



  function cfConnectedBarParseDate(value) {
    return parseCalendarDateValue(value);
  }

  function cfConnectedBarPad2(value) {
    return String(value).padStart(2, '0');
  }

  function cfConnectedBarDateKey(date) {
    return `${date.getFullYear()}-${cfConnectedBarPad2(date.getMonth() + 1)}-${cfConnectedBarPad2(date.getDate())}`;
  }

  function cfConnectedBarKeyToDate(key) {
    const parts = String(key || '').split('-').map((value) => Number(value));
    if (parts.length !== 3 || parts.some((value) => !Number.isFinite(value))) return null;
    return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
  }

  function cfConnectedBarAddDays(key, days) {
    const d = cfConnectedBarKeyToDate(key);
    if (!d) return key;
    d.setDate(d.getDate() + days);
    return cfConnectedBarDateKey(d);
  }

  function cfConnectedBarIsMonthView() {
    return !!(calendar && calendar.view && calendar.view.type === 'dayGridMonth');
  }

  function cfConnectedMonthRange(raw) {
    if (!raw) return null;

    const ext = raw.extendedProps || {};
    const actualStartValue =
      ext.actual_start ||
      ext.__originalStart ||
      raw.start;

    const actualEndValue =
      ext.actual_end ||
      ext.__originalEnd ||
      raw.end ||
      raw.start;

    const start = cfConnectedBarParseDate(actualStartValue);
    const end = cfConnectedBarParseDate(actualEndValue);

    if (!start) return null;

    const startKey = cfConnectedBarDateKey(start);
    let endKey = startKey;

    if (end) {
      endKey = cfConnectedBarDateKey(end);
    }

    let displayEndKey;

    if (raw.allDay || ext.actual_all_day || ext.__originalAllDay) {
      // allDay は FullCalendar 標準どおり「終了日は排他的」。
      displayEndKey = endKey > startKey ? endKey : cfConnectedBarAddDays(startKey, 1);
    } else if (endKey > startKey) {
      // timed の日跨ぎは、ユーザーが指定した終了日も月表示に含める。
      displayEndKey = cfConnectedBarAddDays(endKey, 1);
    } else {
      // 単日 timed event も月表示ではバーとして1日分表示する。
      displayEndKey = cfConnectedBarAddDays(startKey, 1);
    }

    return {
      startKey,
      displayEndKey,
      actualStartValue,
      actualEndValue,
      actualAllDay: !!raw.allDay
    };
  }

  function cfNormalizeConnectedMonthBars(events) {
    if (!cfConnectedBarIsMonthView()) return events || [];

    return (events || []).map((raw) => {
      const range = cfConnectedMonthRange(raw);
      if (!range) return raw;

      const ext = raw.extendedProps || {};

      return {
        ...raw,
        start: `${range.startKey}T00:00:00`,
        end: `${range.displayEndKey}T00:00:00`,
        allDay: true,
        extendedProps: {
          ...ext,
          cf_connected_month_bar: true,
          actual_start: range.actualStartValue,
          actual_end: range.actualEndValue,
          actual_all_day: range.actualAllDay
        }
      };
    });
  }



  function cfLaneParseDate(value) {
    return parseCalendarDateValue(value);
  }

  function cfLanePad2(value) {
    return String(value).padStart(2, '0');
  }

  function cfLaneDateKey(date) {
    return `${date.getFullYear()}-${cfLanePad2(date.getMonth() + 1)}-${cfLanePad2(date.getDate())}`;
  }

  function cfLaneKeyToDate(key) {
    const parts = String(key || '').split('-').map((value) => Number(value));
    if (parts.length !== 3 || parts.some((value) => !Number.isFinite(value))) return null;
    return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
  }

  function cfLaneAddDays(key, days) {
    const d = cfLaneKeyToDate(key);
    if (!d) return key;
    d.setDate(d.getDate() + days);
    return cfLaneDateKey(d);
  }

  function cfLaneIsMonthView() {
    return !!(calendar && calendar.view && calendar.view.type === 'dayGridMonth');
  }

  function cfLaneClassNames(raw, extraClass) {
    const values = [];

    if (Array.isArray(raw.classNames)) {
      values.push(...raw.classNames);
    } else if (typeof raw.className === 'string') {
      values.push(...raw.className.split(/\s+/));
    }

    values.push(extraClass);

    return Array.from(new Set(values.filter(Boolean)));
  }

  function cfLaneMonthRange(raw) {
    if (!raw) return null;

    const ext = raw.extendedProps || {};
    const actualStartValue = ext.actual_start || ext.__originalStart || raw.start;
    const actualEndValue = ext.actual_end || ext.__originalEnd || raw.end || raw.start;

    const start = cfLaneParseDate(actualStartValue);
    const end = cfLaneParseDate(actualEndValue);

    if (!start) return null;

    const startKey = cfLaneDateKey(start);
    const endKey = end ? cfLaneDateKey(end) : startKey;

    let displayEndKey;

    if (raw.allDay || ext.actual_all_day || ext.__originalAllDay) {
      displayEndKey = endKey > startKey ? endKey : cfLaneAddDays(startKey, 1);
    } else if (endKey > startKey) {
      displayEndKey = cfLaneAddDays(endKey, 1);
    } else {
      displayEndKey = cfLaneAddDays(startKey, 1);
    }

    const multiDay = cfLaneAddDays(startKey, 1) < displayEndKey;

    return {
      startKey,
      displayEndKey,
      actualStartValue,
      actualEndValue,
      actualAllDay: !!raw.allDay,
      multiDay
    };
  }

  function cfLaneDateCovered(range, key) {
    return !!range && range.startKey <= key && key < range.displayEndKey;
  }

  function cfNormalizeMonthBarsWithLanes(events) {
    if (!cfLaneIsMonthView()) return events || [];

    const normalized = (events || []).map((raw) => {
      const range = cfLaneMonthRange(raw);
      if (!range) return raw;

      return {
        ...raw,
        start: `${range.startKey}T00:00:00`,
        end: `${range.displayEndKey}T00:00:00`,
        allDay: true,
        classNames: cfLaneClassNames(raw, range.multiDay ? 'cf-month-lane-top' : 'cf-month-lane-normal'),
        extendedProps: {
          ...(raw.extendedProps || {}),
          cf_month_lane_ready: true,
          cf_month_start_key: range.startKey,
          cf_month_display_end_key: range.displayEndKey,
          cf_month_multi_day: range.multiDay,
          actual_start: range.actualStartValue,
          actual_end: range.actualEndValue,
          actual_all_day: range.actualAllDay
        }
      };
    });

    const multiRanges = normalized
      .filter((event) => event.extendedProps && event.extendedProps.cf_month_multi_day)
      .map((event) => ({
        id: String(event.id),
        startKey: event.extendedProps.cf_month_start_key,
        displayEndKey: event.extendedProps.cf_month_display_end_key
      }));

    return normalized.map((event) => {
      const ext = event.extendedProps || {};
      if (ext.cf_month_multi_day) return event;

      const eventId = String(ext.original_id || event.id);
      const key = ext.cf_month_start_key;

      const coveredByMultiDay = multiRanges.some((range) => {
        return range.id !== eventId && cfLaneDateCovered(range, key);
      });

      if (!coveredByMultiDay) return event;

      return {
        ...event,
        classNames: cfLaneClassNames(event, 'cf-month-lane-lower'),
        extendedProps: {
          ...ext,
          cf_month_lower_lane: true
        }
      };
    });
  }



  function cfActiveViewBoolean(value) {
    if (value === true || value === 1) return true;
    if (value === false || value === 0 || value == null) return false;

    const normalized = String(value).trim().toLowerCase();
    return ['true', '1', 'yes', 'on'].includes(normalized);
  }

  function cfViewTypeFromFetchInfo(fetchInfo) {
    const currentType = calendar && calendar.view && calendar.view.type ? calendar.view.type : null;
    const start = fetchInfo && fetchInfo.start;
    const end = fetchInfo && fetchInfo.end;

    let spanDays = null;
    if (start && end) {
      spanDays = Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000));
    }

    // view切替直後は calendar.view.type が古いviewのままになることがある。
    // fetchInfoの期間から、実際に今取得しているviewを補正する。
    if (spanDays != null) {
      if (spanDays <= 1) return 'timeGridDay';
      if (spanDays <= 8 && currentType === 'dayGridMonth') return 'timeGridWeek';
      if (spanDays > 10 && currentType && currentType !== 'dayGridMonth') return 'dayGridMonth';
    }

    return currentType || (spanDays && spanDays <= 8 ? 'timeGridWeek' : 'dayGridMonth');
  }


  function cfRestoreActualEventForNonMonthView(raw, viewType = null) {
    if (!raw || !raw.extendedProps) return raw;

    const activeViewType = viewType || (calendar && calendar.view && calendar.view.type);
    if (activeViewType === 'dayGridMonth') return raw;

    const ext = raw.extendedProps || {};
    const actualStart = ext.actual_start || ext.__originalStart;
    const actualEnd = ext.actual_end || ext.__originalEnd;
    const hasActualAllDay =
      Object.prototype.hasOwnProperty.call(ext, 'actual_all_day') ||
      Object.prototype.hasOwnProperty.call(ext, '__originalAllDay');

    if (!actualStart && !actualEnd && !hasActualAllDay) return raw;

    return {
      ...raw,
      start: actualStart || raw.start,
      end: actualEnd || raw.end,
      allDay: hasActualAllDay
        ? cfActiveViewBoolean(
            Object.prototype.hasOwnProperty.call(ext, 'actual_all_day')
              ? ext.actual_all_day
              : ext.__originalAllDay
          )
        : raw.allDay
    };
  }

  function cfEventsForActiveView(evs, viewType = null) {
    const rows = evs || [];
    const activeViewType = viewType || (calendar && calendar.view && calendar.view.type);

    if (activeViewType === 'dayGridMonth') {
      // 月表示だけ、timed eventを月カレンダー上の見やすいバーに変換する。
      if (typeof cfNormalizeMonthBarsWithLanes === 'function') return cfNormalizeMonthBarsWithLanes(rows);
      if (typeof cfNormalizeConnectedMonthBars === 'function') return cfNormalizeConnectedMonthBars(rows);
      if (typeof cfNormalizeMonthBars === 'function') return cfNormalizeMonthBars(rows);
    }

    // 週/日表示では、月表示用のallDay変換を必ず元の時刻付きイベントへ戻す。
    return rows.map((row) => cfRestoreActualEventForNonMonthView(row, activeViewType));
  }



  let cfLastRenderedViewType = null;
  let cfViewSwitchRefetchTimer = null;

  function cfRefetchEventsAfterViewSwitch(viewType) {
    if (cfViewSwitchRefetchTimer) clearTimeout(cfViewSwitchRefetchTimer);

    cfViewSwitchRefetchTimer = setTimeout(() => {
      if (!calendar || !calendar.view || calendar.view.type !== viewType) return;
      calendar.refetchEvents();
    }, 0);
  }

  const cfJapaneseWeekdays = ['日', '月', '火', '水', '木', '金', '土'];

  function cfCalendarMonthDay(date) {
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }

  function cfCalendarAddDays(date, days) {
    const copy = new Date(date.getTime());
    copy.setDate(copy.getDate() + days);
    return copy;
  }

  function cfCalendarCompactTitle(info) {
    const view = info && info.view ? info.view : null;
    const viewType = view && view.type ? view.type : '';
    const start = (view && view.currentStart) || (info && info.start);

    if (!start) return '';

    if (viewType === 'dayGridMonth') {
      return `${start.getFullYear()}年${start.getMonth() + 1}月`;
    }

    if (viewType === 'timeGridWeek') {
      const endExclusive = (view && view.currentEnd) || (info && info.end);
      const end = endExclusive ? cfCalendarAddDays(endExclusive, -1) : cfCalendarAddDays(start, 6);
      return `${cfCalendarMonthDay(start)}〜${cfCalendarMonthDay(end)}`;
    }

    if (viewType === 'timeGridDay') {
      return `${start.getMonth() + 1}月${start.getDate()}日`;
    }

    return '';
  }

  function cfUpdateCalendarTitle(info) {
    const title = cfCalendarCompactTitle(info);
    const titleEl = calendarEl ? calendarEl.querySelector('.fc-toolbar-title') : null;
    if (title && titleEl) titleEl.textContent = title;
  }

  function cfDayHeaderContent(arg) {
    const date = arg && arg.date ? arg.date : null;
    if (!date) return '';

    const weekday = cfJapaneseWeekdays[date.getDay()];
    const viewType = arg.view && arg.view.type ? arg.view.type : '';

    if (viewType === 'dayGridMonth') return weekday;
    return `${date.getMonth() + 1}/${date.getDate()}(${weekday})`;
  }

  function cfCalendarSwipeBlockedTarget(target) {
    if (!(target instanceof Element)) return false;

    return !!target.closest([
      'a',
      'button',
      'input',
      'textarea',
      'select',
      '[contenteditable="true"]',
      '.cf-chatbar',
      '.cf-modal',
      '.fc-event',
      '.fc-popover',
      '.fc-more-popover',
      '.fc-highlight',
      '.fc-daygrid-event-harness'
    ].join(','));
  }

  function installCalendarSwipeNavigation() {
    if (!calendarEl || calendarEl.dataset.cfSwipeNavigationBound === '1') return;

    calendarEl.dataset.cfSwipeNavigationBound = '1';

    let startX = 0;
    let startY = 0;
    let blocked = false;

    calendarEl.addEventListener('touchstart', (event) => {
      if (!mobileLayoutMq.matches || event.touches.length !== 1 || anyModalOpen() || chatComposerIsOpen()) {
        blocked = true;
        return;
      }

      blocked = cfCalendarSwipeBlockedTarget(event.target);
      const touch = event.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
    }, { passive: true });

    calendarEl.addEventListener('touchend', (event) => {
      if (blocked || !mobileLayoutMq.matches || anyModalOpen() || chatComposerIsOpen()) return;

      const touch = event.changedTouches && event.changedTouches[0];
      if (!touch) return;

      const diffX = touch.clientX - startX;
      const diffY = touch.clientY - startY;
      const absX = Math.abs(diffX);
      const absY = Math.abs(diffY);

      if (absX < 50 || absX <= absY * 1.4) return;

      const activeCalendar = calendarEl._cfCalendar || calendar;
      if (!activeCalendar) return;

      if (diffX < 0) activeCalendar.next();
      else activeCalendar.prev();
    }, { passive: true });

    calendarEl.addEventListener('touchcancel', () => {
      blocked = true;
    }, { passive: true });
  }

  function initCalendar() {
    calendar = new window.FullCalendar.Calendar(calendarEl, {
      initialView: 'dayGridMonth',
      height: '100%',
      fixedWeekCount: true,
      expandRows: true,
      dayMaxEventRows: false,
      dayMaxEvents: false,
      moreLinkClick: 'popover',
      headerToolbar: {
        left: 'prev,next today',
        center: 'title',
        right: 'dayGridMonth,timeGridWeek,timeGridDay'
      },
      locale: 'ja',
      titleFormat: { year: 'numeric', month: 'numeric' },
      dayHeaderFormat: { weekday: 'short', month: 'numeric', day: 'numeric', omitCommas: true },
      dayHeaderContent: cfDayHeaderContent,
      buttonText: {
        today: '今日',
        month: '月',
        week: '週',
        day: '日'
      },
      nowIndicator: true,
      lazyFetching: false,
      selectable: true,
      eventDisplay: 'block',
      nextDayThreshold: '00:00:00',
      dayMaxEventRows: false,
      dayMaxEvents: false,
      eventOrderStrict: true,
      eventOrder: 'allDay,start,-duration,title',
      eventOrder: 'allDay,start,-duration,title',
      eventTimeFormat: { hour: '2-digit', minute: '2-digit', hour12: false },

      views: {
        dayGridMonth: {
          fixedWeekCount: true,
          dayMaxEventRows: false,
          dayMaxEvents: false,
          moreLinkClick: 'popover',
          displayEventTime: false
        },
        timeGridWeek: {
          slotMinTime: '06:00:00',
          slotMaxTime: '24:00:00',
          slotDuration: '00:30:00',
          slotEventOverlap: false,
          eventMaxStack: 12,
          allDaySlot: true
        },
        timeGridDay: {
          slotMinTime: '06:00:00',
          slotMaxTime: '24:00:00',
          slotDuration: '00:30:00',
          slotEventOverlap: false,
          eventMaxStack: 12,
          allDaySlot: true
        }
      },

      datesSet: (info) => {
        const cfPreviousViewType = cfLastRenderedViewType;
        cfLastRenderedViewType = info.view.type;

        calendarEl.classList.toggle('cf-month-view', info.view.type === 'dayGridMonth');
        calendarEl.classList.toggle('cf-week-view', info.view.type === 'timeGridWeek');
        calendarEl.classList.toggle('cf-day-view', info.view.type === 'timeGridDay');
        applyMonthViewSizing();
        cfUpdateCalendarTitle(info);

        if (cfPreviousViewType && cfPreviousViewType !== info.view.type) {
          cfRefetchEventsAfterViewSwitch(info.view.type);
        }
      },

      // Week pseudo gantt for same-day timed events
      eventDidMount: (info) => {
        try {
          if (!info || !info.view || info.view.type !== 'dayGridWeek') return;
          const ev = info.event;
          if (!ev || ev.allDay) return;

          const start = ev.start;
          if (!start) return;
          const end0 = ev.end ? ev.end : new Date(start.getTime() + 30 * 60 * 1000);

          const startKey = start.toISOString().slice(0, 10);
          const endKey = end0.toISOString().slice(0, 10);
          const endsAtMidnight = (end0.getHours() === 0 && end0.getMinutes() === 0);
          const endMinus1Key = new Date(end0.getTime() - 1).toISOString().slice(0, 10);
          const sameDay = (startKey === endKey) || (endsAtMidnight && endMinus1Key === startKey);
          if (!sameDay) return;

          let startMin = start.getHours() * 60 + start.getMinutes();
          let endMin = end0.getHours() * 60 + end0.getMinutes();
          if (startKey !== endKey && endsAtMidnight) endMin = 1440;

          const dur = Math.max(5, endMin - startMin);
          const startPct = (startMin / 1440) * 100;
          const widthPct = (dur / 1440) * 100;

          const el = info.el;
          el.classList.add('cf-week-timed');
          el.style.setProperty('--cf-start-pct', startPct.toFixed(2));
          el.style.setProperty('--cf-width-pct', widthPct.toFixed(2));

          const cs = window.getComputedStyle(el);
          const bg = cs && cs.backgroundColor ? cs.backgroundColor : null;
          if (bg) el.style.setProperty('--cf-bar-color', bg);

          const endLabelH = (startKey !== endKey && endsAtMidnight) ? 24 : end0.getHours();
          const endLabelM = (startKey !== endKey && endsAtMidnight) ? 0 : end0.getMinutes();
          const label = `${pad2(start.getHours())}:${pad2(start.getMinutes())}–${pad2(endLabelH)}:${pad2(endLabelM)}`;
          const timeEl = el.querySelector('.fc-event-time');
          if (timeEl) timeEl.textContent = label;
        } catch (e) {
          console.warn('[cf-week-gantt] eventDidMount error', e);
        }
      },

      events: async (fetchInfo, success, failure) => {
        try {
          const params = new URLSearchParams();
          params.set('start', fetchInfo.startStr);
          params.set('end', fetchInfo.endStr);

          let data;
          if (mode === 'group' && selectedGroupId) {
            data = await apiFetch(`/api/groups/${selectedGroupId}/events?${params.toString()}`);
          } else {
            params.set('scope', 'home');
            data = await apiFetch(`/api/events?${params.toString()}`);
          }

          const evs = Array.isArray(data) ? data : ((data && data.events) ? data.events : []);
          success(cfEventsForActiveView(evs, cfViewTypeFromFetchInfo(fetchInfo)));
        } catch (err) {
          console.error(err);
          failure(err);
        }
      },

      dateClick: (info) => {
        openCreateModal(info.date);
      },

      eventClick: (info) => {
        openEditModal(info.event);

        const eventId = Number((info.event.extendedProps || {}).original_id || info.event.id);
        activeChatTab = 'human';
        setChatContext({
          type: 'event',
          eventId,
          eventTitle: info.event.title || ''
        });
        syncMobileActiveState();
      }
    });

    calendarEl._cfCalendar = calendar;
    calendar.render();
    installCalendarSwipeNavigation();
    applyMonthViewSizing();

    loadGroups()
      .then(() => selectHome())
      .catch((e) => {
        console.error(e);
        alert('グループ読み込みに失敗しました。ログイン状態を確認してください。');
      });
  }

  if (!ensureFullCalendarReady()) {
    const t0 = Date.now();
    const timer = setInterval(() => {
      if (ensureFullCalendarReady() || Date.now() - t0 > 3000) {
        clearInterval(timer);
        initCalendar();
      }
    }, 50);
  } else {
    initCalendar();
  }

  let monthSizingTimer = null;
  const onCalendarViewportChange = () => {
    if (monthSizingTimer) clearTimeout(monthSizingTimer);
    monthSizingTimer = setTimeout(() => {
      applyMonthViewSizing();
      if (calendar) calendar.updateSize();
    }, 40);
  };

  window.addEventListener('resize', onCalendarViewportChange);
  if (mobileLayoutMq && typeof mobileLayoutMq.addEventListener === 'function') {
    mobileLayoutMq.addEventListener('change', onCalendarViewportChange);
  } else if (mobileLayoutMq && typeof mobileLayoutMq.addListener === 'function') {
    mobileLayoutMq.addListener(onCalendarViewportChange);
  }

  // ---- modal ----
  function openCreateModal(date) {
    modalEventId = null;
    modalTitleEl.textContent = 'イベント作成';

    evTitleEl.value = '';
    evStartEl.value = toLocalInputValue(date);
    const endDate = new Date(date);
    endDate.setHours(endDate.getHours() + 1);
    evEndEl.value = toLocalInputValue(endDate);
    evAllDayEl.checked = false;
    if (evLocationEl) evLocationEl.value = '';
    setEventColor('#3b82f6');
    if (evNotesEl) evNotesEl.value = '';

    evDeleteEl.style.display = 'none';
    evAddLinkEl.style.display = 'none';
    evAddCopyEl.style.display = 'none';
    if (evShareEl) evShareEl.style.display = 'none';

    if (modalMetaEl) {
      const cg = (mode === 'group' && selectedGroupId)
        ? groupsCache.find(x => Number(x.id) === Number(selectedGroupId))
        : null;

      modalMetaEl.textContent = (mode === 'group' && selectedGroupId)
        ? `作成先：${cg ? cg.name : 'グループ'}`
        : '作成先：個人';
    }

    openModal();
    syncAllDayInputs({ allDayEl: evAllDayEl, startEl: evStartEl, endEl: evEndEl });
  }

  function openEditModal(fcEvent) {
    modalEventId = Number((fcEvent.extendedProps || {}).original_id || fcEvent.id);
    modalTitleEl.textContent = 'イベント編集';

    evTitleEl.value = fcEvent.title || '';
    const ext = fcEvent.extendedProps || {};
    const actualStart = cfMonthBarParseDate(ext.actual_start || ext.__originalStart) || fcEvent.start;
    const actualEnd = cfMonthBarParseDate(ext.actual_end || ext.__originalEnd) || fcEvent.end;
    let actualAllDay = !!fcEvent.allDay;
    if (Object.prototype.hasOwnProperty.call(ext, 'actual_all_day')) {
      actualAllDay = cfModalBooleanValue(ext.actual_all_day);
    } else if (Object.prototype.hasOwnProperty.call(ext, '__originalAllDay')) {
      actualAllDay = cfModalBooleanValue(ext.__originalAllDay);
    }

    evAllDayEl.checked = actualAllDay;
    if (actualAllDay) {
      const startDate = actualStart ? startOfLocalDay(actualStart) : null;
      const endDate = actualEnd ? actualEnd : (actualStart ? endOfLocalDay(actualStart) : null);
      evStartEl.value = toLocalInputValue(startDate);
      evEndEl.value = toLocalInputValue(endDate, { allDayEndInclusive: true });
    } else {
      evStartEl.value = toLocalInputValue(actualStart);
      evEndEl.value = toLocalInputValue(actualEnd);
    }
    if (evLocationEl) evLocationEl.value = ext.location || '';
    setEventColor(fcEvent.backgroundColor || ext.color || '#3b82f6');
    if (evNotesEl) evNotesEl.value = ext.description || '';

    evDeleteEl.style.display = 'inline-block';
    evAddLinkEl.style.display = 'inline-block';
    evAddCopyEl.style.display = 'inline-block';
    if (evShareEl) evShareEl.style.display = 'inline-block';
    const gids = Array.isArray(ext.group_ids) ? ext.group_ids : [];
    const groupNames = gids.map((id) => {
      const g = groupsCache.find(x => Number(x.id) === Number(id));
      return g ? g.name : null;
    }).filter(Boolean);

    if (modalMetaEl) {
      modalMetaEl.textContent = groupNames.length
        ? `共有先：${groupNames.join(' / ')}`
        : '';
    }

    cfApplyActualEventDatesToModal(fcEvent);
    openModal();
  }

  if (evSaveEl) {
    evSaveEl.addEventListener('click', async () => {
      const title = evTitleEl.value.trim();
      if (!title) {
        alert('タイトルは必須です');
        return;
      }

      const datePayload = buildEventDatePayload(evStartEl.value, evEndEl.value, !!evAllDayEl.checked);
      if (!datePayload.start_at || !datePayload.end_at) {
        alert('開始・終了日時を正しく入力してください');
        return;
      }

      const payload = {
        event: {
          title,
          start_at: datePayload.start_at,
          end_at: datePayload.end_at,
          all_day: !!evAllDayEl.checked,
          location: evLocationEl ? evLocationEl.value.trim() : '',
          color: evColorEl ? evColorEl.value : '',
          description: evNotesEl ? evNotesEl.value : ''
        }
      };

      if (mode === 'group' && selectedGroupId && modalEventId === null) {
        payload.group_ids = [selectedGroupId];
      }

      try {
        if (modalEventId === null) {
          await apiFetch('/api/events', { method: 'POST', body: payload });
        } else {
          await apiFetch(`/api/events/${modalEventId}`, { method: 'PATCH', body: payload });
        }

        closeModal();
        resetChatAfterEventMutation();
        if (calendar) calendar.refetchEvents();
      } catch (e) {
        alert(`保存に失敗: ${e.message}`);
      }
    });
  }

  if (evAllDayEl) {
    evAllDayEl.addEventListener('change', () => {
      syncAllDayInputs({ allDayEl: evAllDayEl, startEl: evStartEl, endEl: evEndEl });
    });
  }

  if (evDeleteEl) {
    evDeleteEl.addEventListener('click', async () => {
      if (!modalEventId) return;
      if (!confirm('削除しますか？')) return;

      try {
        await apiFetch(`/api/events/${modalEventId}`, { method: 'DELETE' });
        closeModal();
        resetChatAfterEventMutation();
        if (calendar) calendar.refetchEvents();
      } catch (e) {
        alert(`削除に失敗: ${e.message}`);
      }
    });
  }

  if (evAddLinkEl) {
    evAddLinkEl.addEventListener('click', async () => {
      if (!modalEventId) return;
      try {
        await apiFetch(`/api/events/${modalEventId}/add_to_my_calendar`, {
          method: 'POST',
          body: { mode: 'link' }
        });
        alert('取り込みました（リンク）');
        if (calendar) calendar.refetchEvents();
      } catch (e) {
        alert(`取り込みに失敗: ${e.message}`);
      }
    });
  }

  if (evAddCopyEl) {
    evAddCopyEl.addEventListener('click', async () => {
      if (!modalEventId) return;
      try {
        await apiFetch(`/api/events/${modalEventId}/add_to_my_calendar`, {
          method: 'POST',
          body: { mode: 'copy' }
        });
        alert('取り込みました（コピー）');
        closeModal();
        resetChatAfterEventMutation();
        if (calendar) calendar.refetchEvents();
      } catch (e) {
        alert(`取り込みに失敗: ${e.message}`);
      }
    });
  }

  if (evShareEl) {
    evShareEl.addEventListener('click', async () => {
      await openShareModalForEvent();
    });
  }

  if (shareSubmitEl) {
    shareSubmitEl.addEventListener('click', async () => {
      if (!modalEventId) return;

      const groupIds = Array.from(document.querySelectorAll('.cf-share-group:checked')).map((el) => Number(el.value));
      const userIds = Array.from(document.querySelectorAll('.cf-share-user:checked')).map((el) => Number(el.value));

      try {
        await apiFetch(`/api/events/${modalEventId}/share_requests`, {
          method: 'POST',
          body: { group_ids: groupIds, user_ids: userIds }
        });
        alert('共有リクエストを送信しました');
        closeShareModal();
        await loadShareRequests();
      } catch (e) {
        alert(`共有に失敗: ${e.message}`);
      }
    });
  }
}

// ---- boot / turbo ----
(function() {
  const boot = () => {
    try { cfBootHome(); } catch (e) { console.error(e); }
  };

  document.addEventListener('DOMContentLoaded', boot);
  document.addEventListener('turbo:load', boot);

  document.addEventListener('turbo:before-cache', () => {
    try {
      const root = document.querySelector('.cf-root[data-page="home"]');
      if (root) {
        delete root.dataset.cfBooted;
        if (root._cfChatPollTimer) {
          clearInterval(root._cfChatPollTimer);
          root._cfChatPollTimer = null;
        }
      }

      const calEl = document.getElementById('cf-calendar');
      if (calEl && calEl._cfCalendar) {
        try { calEl._cfCalendar.destroy(); } catch (e) {}
        calEl._cfCalendar = null;
        calEl.innerHTML = '';
      }
    } catch (e) {}
  });
})();

/* === CF_CHAT_EXPAND_HIDE_LINK_PATCH === */
(function() {
  function bootChatExpandPatch() {
    const root = document.querySelector('.cf-root[data-page="home"]');
    const chatbar = document.querySelector('.cf-chatbar');
    const linkBtn = document.getElementById('cf-ev-add-link');
    const mobile = window.matchMedia('(max-width: 900px)').matches;

    if (chatbar) {
      if (!mobile) {
        chatbar.classList.remove('expanded');
      }
      if (root && !mobile) {
        root.classList.remove('cf-mobile-chat-open');
      }
      chatbar.dataset.cfExpandPatchBound = '1';
    }

    if (linkBtn) {
      linkBtn.style.display = 'none';
    }
  }

  document.addEventListener('DOMContentLoaded', bootChatExpandPatch);
  document.addEventListener('turbo:load', bootChatExpandPatch);
})();
/* === END CF_CHAT_EXPAND_HIDE_LINK_PATCH === */
