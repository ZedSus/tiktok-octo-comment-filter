'use strict';

const STORAGE_KEY = 'blocked-words';
const WINDOW_ID = 'word-manager';
const PAGE_UPDATE_CHANNEL = 'octo-comment-filter:update';
const PAGE_CODE = String.raw`(() => {
  const GLOBAL_KEY = '__octoCommentFilterController';
  const ITEM_SELECTOR = '[class*="DivCommentItemWrapper"]';
  const CONTENT_SELECTOR = '[class*="DivCommentContentWrapper"]';
  const PANEL_SELECTOR = 'div[class*="DivCommentSidebarTransitionWrapper"], aside[class*="AsideOneColumnSidebar"]';
  const LIST_SELECTOR = '[class*="DivCommentListContainer"]';
  const HEADER_SELECTOR = '[class*="DivCommentHeaderWrapper"]';
  const OVERLAY_SELECTOR = '[data-octo-comment-filter-overlay="1"]';
  const SKIP_SELECTOR = [
    HEADER_SELECTOR,
    '[class*="DivCommentSubContentSplitWrapper"]',
    '[class*="DivLikeContainer"]',
    '[class*="DivReply"]',
    'button',
    '[role="button"]',
    'svg',
    'input',
    'textarea',
    'script',
    'style',
    OVERLAY_SELECTOR
  ].join(',');

  const previous = globalThis[GLOBAL_KEY];
  if (previous && typeof previous.stop === 'function') {
    try { previous.stop(); } catch (_) {}
  }

  function normalizeWords(value) {
    if (!Array.isArray(value)) return [];
    const result = [];
    const seen = new Set();
    for (const raw of value) {
      const word = String(raw == null ? '' : raw).normalize('NFC').trim();
      if (!word) continue;
      const key = word.toLocaleLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(word);
    }
    return result;
  }

  function escapeRegExp(value) {
    return value.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&');
  }

  function makeWordPattern(word) {
    const startsWord = /^[\p{L}\p{N}_]/u.test(word);
    const endsWord = /[\p{L}\p{N}_]$/u.test(word);
    const left = startsWord ? '(^|[^\\p{L}\\p{N}_])' : '';
    const right = endsWord ? '(?![\\p{L}\\p{N}_])' : '';
    try {
      return new RegExp(left + escapeRegExp(word) + right, 'iu');
    } catch (_) {
      return null;
    }
  }

  let words = normalizeWords(args && args.words);
  let patterns = words.map(makeWordPattern).filter(Boolean);
  let listObserver = null;
  let pageObserver = null;
  let currentPanel = null;
  let currentList = null;
  let bindTimer = 0;
  let scanFrame = 0;
  let stopped = false;
  let offBridge = null;
  let wordsRevision = 0;
  let revealedItems = new WeakSet();
  const itemState = new WeakMap();
  const originalPosition = new WeakMap();
  const pendingItems = new Set();

  function hasBlockedWord(text) {
    if (!text || patterns.length === 0) return false;
    const normalized = String(text).normalize('NFC');
    return patterns.some((pattern) => pattern.test(normalized));
  }

  function findPanel() {
    return document.querySelector(PANEL_SELECTOR);
  }

  function findList(panel) {
    if (!panel) return null;
    return panel.querySelector(LIST_SELECTOR) || panel.querySelector('[class*="DivCommentMain"]');
  }

  function getDirectContent(item) {
    const candidates = item.querySelectorAll(CONTENT_SELECTOR);
    for (const candidate of candidates) {
      if (candidate.closest(ITEM_SELECTOR) === item) return candidate;
    }
    return null;
  }

  function findDirectHeader(item, content) {
    const headers = content.querySelectorAll(HEADER_SELECTOR);
    for (const header of headers) {
      if (header.closest(ITEM_SELECTOR) === item) return header;
    }
    return null;
  }

  // Читаем только текстовые узлы комментария. Не измеряем каждый узел через Range
  // и не вызываем getComputedStyle для каждого слова — это было одной из причин лагов.
  function readCommentText(item, content) {
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    const parts = [];
    let node;
    while ((node = walker.nextNode())) {
      const value = node.nodeValue;
      const parent = node.parentElement;
      if (!parent || !value || !value.trim()) continue;
      if (parent.closest(ITEM_SELECTOR) !== item) continue;
      if (parent.closest(SKIP_SELECTOR)) continue;
      parts.push(value);
    }
    return parts.join(' ').replace(/\s+/gu, ' ').trim();
  }

  function removeOverlay(item, restorePosition) {
    const overlay = item.querySelector(OVERLAY_SELECTOR);
    if (overlay) overlay.remove();
    if (restorePosition && originalPosition.has(item)) {
      item.style.position = originalPosition.get(item);
      originalPosition.delete(item);
    }
  }

  function showComment(item) {
    revealedItems.add(item);
    item.setAttribute('data-octo-comment-filter-revealed', '1');
    removeOverlay(item, true);
  }

  function createOverlay(item, content) {
    const itemRect = item.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    if (!itemRect.width || !contentRect.width || !contentRect.height) return;

    const header = findDirectHeader(item, content);
    const headerRect = header ? header.getBoundingClientRect() : null;
    let overlayTop = headerRect ? headerRect.bottom - itemRect.top : contentRect.top - itemRect.top;
    let overlayHeight = headerRect ? contentRect.bottom - headerRect.bottom : contentRect.height;

    if (overlayHeight < 36) {
      overlayHeight = Math.min(contentRect.height, 42);
      overlayTop = Math.max(contentRect.top - itemRect.top, contentRect.bottom - itemRect.top - overlayHeight);
    }

    const overlay = document.createElement('div');
    overlay.setAttribute('data-octo-comment-filter-overlay', '1');
    overlay.setAttribute('role', 'group');
    overlay.setAttribute('aria-label', 'Скрытый комментарий');
    overlay.style.cssText = [
      'position:absolute',
      'box-sizing:border-box',
      'z-index:30',
      'display:flex',
      'flex-direction:row',
      'align-items:center',
      'justify-content:space-between',
      'gap:7px',
      'padding:5px 7px',
      'background:#000',
      'color:#fff',
      'border-radius:6px',
      'font:500 10px/1.25 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
      'pointer-events:auto',
      'overflow:hidden'
    ].join(';');

    overlay.style.left = Math.max(0, contentRect.left - itemRect.left) + 'px';
    overlay.style.top = Math.max(0, overlayTop) + 'px';
    overlay.style.width = Math.max(120, Math.min(contentRect.width, itemRect.right - contentRect.left)) + 'px';
    overlay.style.height = Math.max(36, overlayHeight) + 'px';

    const message = document.createElement('div');
    message.textContent = 'В этом комментарии обнаружено одно из заблокированных вами слов';
    message.style.cssText = 'display:block;min-width:0;flex:1 1 auto;overflow-wrap:anywhere;';

    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Показать';
    button.setAttribute('aria-label', 'Показать скрытый комментарий');
    button.style.cssText = [
      'appearance:none',
      'border:1px solid rgba(255,255,255,.3)',
      'border-radius:6px',
      'background:#292929',
      'color:#fff',
      'padding:5px 10px',
      'font:600 11px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
      'cursor:pointer',
      'min-height:26px',
      'flex:0 0 auto',
      'white-space:nowrap'
    ].join(';');

    const stopPageEvent = (event) => event.stopPropagation();
    button.addEventListener('pointerdown', stopPageEvent, true);
    button.addEventListener('mousedown', stopPageEvent, true);
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      showComment(item);
    }, true);
    overlay.addEventListener('click', (event) => event.stopPropagation(), false);

    overlay.append(message, button);
    if (getComputedStyle(item).position === 'static') {
      if (!originalPosition.has(item)) originalPosition.set(item, item.style.position);
      item.style.position = 'relative';
    }
    item.appendChild(overlay);
  }

  function processItem(item, force) {
    if (!(item instanceof Element) || !item.isConnected || !currentList || !currentList.contains(item)) return;
    const content = getDirectContent(item);
    if (!content) return;

    const text = readCommentText(item, content);
    const stateKey = text + '\u0000' + wordsRevision;
    if (!force && itemState.get(item) === stateKey) return;
    itemState.set(item, stateKey);

    if (revealedItems.has(item) || item.getAttribute('data-octo-comment-filter-revealed') === '1') {
      removeOverlay(item, true);
      return;
    }

    if (!hasBlockedWord(text)) {
      removeOverlay(item, true);
      item.removeAttribute('data-octo-comment-filter-revealed');
      return;
    }

    removeOverlay(item, false);
    createOverlay(item, content);
  }

  function scanAll() {
    if (!currentList || !currentList.isConnected || !words.length) return;
    const items = currentList.querySelectorAll(ITEM_SELECTOR);
    for (const item of items) processItem(item, true);
  }

  function enqueueItem(item) {
    if (!(item instanceof Element) || !currentList || !currentList.contains(item)) return;
    pendingItems.add(item);
    if (scanFrame) return;
    scanFrame = requestAnimationFrame(() => {
      scanFrame = 0;
      if (stopped || !words.length) {
        pendingItems.clear();
        return;
      }
      const batch = Array.from(pendingItems);
      pendingItems.clear();
      for (const queuedItem of batch) processItem(queuedItem, false);
    });
  }

  function handleListMutations(records) {
    if (stopped || !words.length) return;
    for (const record of records) {
      if (record.type === 'childList') {
        const changedNodes = [...record.addedNodes, ...record.removedNodes];
        if (changedNodes.length && changedNodes.every((node) => {
          return node instanceof Element && (node.matches(OVERLAY_SELECTOR) || node.closest(OVERLAY_SELECTOR));
        })) continue;
      }

      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      if (target && !target.closest(OVERLAY_SELECTOR)) {
        const owner = target.closest(ITEM_SELECTOR);
        if (owner) enqueueItem(owner);
      }

      if (record.type === 'childList') {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element) || node.matches(OVERLAY_SELECTOR) || node.closest(OVERLAY_SELECTOR)) continue;
          if (node.matches(ITEM_SELECTOR)) enqueueItem(node);
          node.querySelectorAll(ITEM_SELECTOR).forEach(enqueueItem);
        }
      }
    }
  }

  function attachListObserver() {
    if (!currentList || listObserver || !words.length) return;
    listObserver = new MutationObserver(handleListMutations);
    // Важно: только текст и структура комментариев. Не следим за style/class:
    // TikTok часто меняет их на всей панели, что приводило к повторным полным сканам.
    listObserver.observe(currentList, { childList: true, subtree: true, characterData: true });
  }

  function watchPanelStructure(panel, list) {
    if (!pageObserver) {
      pageObserver = new MutationObserver(() => {
        if (!currentPanel || !currentPanel.isConnected || !currentList || !currentList.isConnected) scheduleBind();
      });
    }
    pageObserver.disconnect();
    const roots = [panel && panel.parentElement, list && list.parentElement]
      .filter((root, index, array) => root && root.isConnected && array.indexOf(root) === index);
    if (roots.length) {
      // Следим только за непосредственными родителями панели и списка.
      // Содержимое списка отслеживает отдельный listObserver.
      for (const root of roots) pageObserver.observe(root, { childList: true });
    } else if (document.documentElement) {
      pageObserver.observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  function bindPanel() {
    if (stopped) return;
    const panel = findPanel();
    if (!panel) return;
    const list = findList(panel);
    if (!list) return;

    if (panel === currentPanel && list === currentList) {
      attachListObserver();
      watchPanelStructure(panel, list);
      return;
    }

    if (listObserver) {
      listObserver.disconnect();
      listObserver = null;
    }
    pendingItems.clear();
    if (scanFrame) {
      cancelAnimationFrame(scanFrame);
      scanFrame = 0;
    }
    currentPanel = panel;
    currentList = list;
    attachListObserver();
    watchPanelStructure(panel, list);
    scanAll();
  }

  function scheduleBind() {
    if (stopped || bindTimer) return;
    bindTimer = setTimeout(() => {
      bindTimer = 0;
      if (!currentPanel || !currentPanel.isConnected || !currentList || !currentList.isConnected) {
        currentPanel = null;
        currentList = null;
        if (listObserver) listObserver.disconnect();
        listObserver = null;
        bindPanel();
      }
    }, 250);
  }

  function clearAllOverlays() {
    const root = currentList && currentList.isConnected ? currentList : document;
    root.querySelectorAll(OVERLAY_SELECTOR).forEach((overlay) => {
      const item = overlay.closest(ITEM_SELECTOR);
      overlay.remove();
      if (item && originalPosition.has(item)) {
        item.style.position = originalPosition.get(item);
        originalPosition.delete(item);
      }
    });
    root.querySelectorAll(ITEM_SELECTOR + '[data-octo-comment-filter-revealed="1"]').forEach((item) => {
      item.removeAttribute('data-octo-comment-filter-revealed');
    });
    revealedItems = new WeakSet();
    pendingItems.clear();
    if (scanFrame) {
      cancelAnimationFrame(scanFrame);
      scanFrame = 0;
    }
  }

  function updateWords(nextWords) {
    words = normalizeWords(nextWords);
    patterns = words.map(makeWordPattern).filter(Boolean);
    wordsRevision += 1;
    if (!words.length) {
      if (listObserver) {
        listObserver.disconnect();
        listObserver = null;
      }
      clearAllOverlays();
      return;
    }
    const previousList = currentList;
    bindPanel();
    if (currentList && currentList === previousList) scanAll();
  }

  function stop() {
    stopped = true;
    if (listObserver) listObserver.disconnect();
    if (pageObserver) pageObserver.disconnect();
    if (typeof offBridge === 'function') {
      try { offBridge(); } catch (_) {}
      offBridge = null;
    }
    if (scanFrame) cancelAnimationFrame(scanFrame);
    if (bindTimer) clearTimeout(bindTimer);
    clearAllOverlays();
    try { delete globalThis[GLOBAL_KEY]; } catch (_) { globalThis[GLOBAL_KEY] = null; }
  }

  const controller = { stop, updateWords };
  globalThis[GLOBAL_KEY] = controller;

  if (typeof octoBridge !== 'undefined' && octoBridge && typeof octoBridge.on === 'function') {
    offBridge = octoBridge.on('octo-comment-filter:update', (payload) => {
      if (!stopped && payload && Array.isArray(payload.words)) updateWords(payload.words);
    });
  }

  pageObserver = new MutationObserver(() => {
    if (!currentPanel || !currentPanel.isConnected || !currentList || !currentList.isConnected) scheduleBind();
  });
  if (document.documentElement) {
    pageObserver.observe(document.documentElement, { childList: true, subtree: true });
  }
  bindPanel();
  return { installed: true, wordCount: words.length };
})();`;

const PAGE_STOP_CODE = String.raw`(() => {
  const key = '__octoCommentFilterController';
  const controller = globalThis[key];
  if (controller && typeof controller.stop === 'function') controller.stop();
  return { stopped: true };
})();`;

let blockedWords = [];
let enabled = true;
let active = false;
let pageReady = false;
let pageInitialized = false;
let currentPageUrl = '';
let lastStartedUrl = '';
let saveQueue = Promise.resolve();
let windowMessageOff = null;
let pageStartQueue = Promise.resolve();

function normalizeWord(value) {
  return String(value == null ? '' : value).normalize('NFC').trim();
}

function normalizeWords(values) {
  if (!Array.isArray(values)) return [];
  const result = [];
  const seen = new Set();
  for (const raw of values) {
    const word = normalizeWord(raw);
    if (!word) continue;
    const key = word.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(word);
  }
  return result;
}

async function sendWindowState() {
  try {
    await octo.ui.window.postMessage(WINDOW_ID, {
      type: 'state',
      words: blockedWords,
      enabled,
    });
  } catch (error) {
    octo.log('Не удалось обновить окно списка слов:', error && error.message ? error.message : error);
  }
}

function notifyWordsChanged() {
  if (!active || !enabled || !pageReady) return;
  if (!pageInitialized) {
    startPageFilter();
    return;
  }
  octo.page.postMessage(PAGE_UPDATE_CHANNEL, { words: blockedWords }).catch((error) => {
    octo.log('Не удалось передать список слов на страницу:', error && error.message ? error.message : error);
    pageInitialized = false;
    startPageFilter();
  });
}

async function commitWords(nextWords) {
  blockedWords = normalizeWords(nextWords);
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    await octo.storage.set(STORAGE_KEY, blockedWords);
    await sendWindowState();
    notifyWordsChanged();
  });
  try {
    await saveQueue;
  } catch (error) {
    octo.log('Ошибка сохранения списка слов:', error && error.message ? error.message : error);
    await octo.notify('Не удалось сохранить список заблокированных слов.');
  }
}

function addWord(value) {
  const word = normalizeWord(value);
  if (!word) return commitWords(blockedWords);
  const key = word.toLocaleLowerCase();
  if (blockedWords.some((item) => item.toLocaleLowerCase() === key)) {
    sendWindowState();
    return Promise.resolve();
  }
  return commitWords([...blockedWords, word]);
}

function removeWord(value) {
  const key = normalizeWord(value).toLocaleLowerCase();
  return commitWords(blockedWords.filter((word) => word.toLocaleLowerCase() !== key));
}

async function openWordManager() {
  try {
    await octo.ui.window.open({
      id: WINDOW_ID,
      file: 'words.html',
      title: 'Заблокированные слова',
      width: 470,
      height: 560,
      minWidth: 360,
      minHeight: 420,
      resizable: true,
      closeOnEscape: true,
    });
    await sendWindowState();
  } catch (error) {
    octo.log('Не удалось открыть список слов:', error && error.message ? error.message : error);
    await octo.notify('Не удалось открыть окно управления словами. Проверьте разрешение «Свои окна».');
  }
}

function handleWindowMessage(event) {
  if (!event || event.id !== WINDOW_ID || !event.data || typeof event.data !== 'object') return;
  const data = event.data;
  if (data.type === 'ready' || data.type === 'request-state') {
    sendWindowState();
    return;
  }
  if (data.type === 'add-word') {
    addWord(data.word);
    return;
  }
  if (data.type === 'remove-word') {
    removeWord(data.word);
  }
}

function startPageFilter() {
  if (!active || !enabled || !pageReady) return Promise.resolve();
  if (pageInitialized && lastStartedUrl === currentPageUrl) return Promise.resolve();
  pageStartQueue = pageStartQueue.catch(() => {}).then(async () => {
    if (!active || !enabled || !pageReady) return;
    if (pageInitialized && lastStartedUrl === currentPageUrl) return;
    try {
      const result = await octo.page.run(PAGE_CODE, { words: blockedWords });
      pageInitialized = Boolean(result && result.installed);
      if (pageInitialized) lastStartedUrl = currentPageUrl;
      if (!pageInitialized) octo.log('Скрипт фильтра комментариев не подтвердил запуск.');
    } catch (error) {
      pageInitialized = false;
      octo.log('Ошибка запуска фильтра комментариев:', error && error.message ? error.message : error);
    }
  });
  return pageStartQueue;
}

async function stopPageFilter() {
  pageInitialized = false;
  lastStartedUrl = '';
  if (!pageReady) return;
  try {
    await octo.page.run(PAGE_STOP_CODE);
  } catch (error) {
    octo.log('Ошибка остановки фильтра комментариев:', error && error.message ? error.message : error);
  }
}

async function handlePageReady(page) {
  pageReady = true;
  currentPageUrl = page && page.url ? page.url : '';
  if (enabled) await startPageFilter();
}

async function activate() {
  active = true;
  const savedWords = await octo.storage.get(STORAGE_KEY);
  blockedWords = normalizeWords(savedWords);
  enabled = octo.settings.get().enabled !== false;

  if (!windowMessageOff) {
    windowMessageOff = octo.ui.window.onMessage(handleWindowMessage);
  }

  await octo.commands.add({
    id: 'manage-blocked-words',
    title: 'Управление заблокированными словами',
    description: 'Открыть список слов фильтра комментариев.',
    run: openWordManager,
  });

  await octo.ui.panelRow({
    id: 'comment-filter',
    label: 'Заблокированные слова',
    description: 'Настроить фильтр комментариев TikTok.',
    badge: String(blockedWords.length),
    run: openWordManager,
  });

  try {
    const state = await octo.app.getState();
    if (state && typeof state.pageUrl === 'string' && state.pageUrl.includes('tiktok.com')) {
      pageReady = true;
      currentPageUrl = state.pageUrl;
      if (enabled) await startPageFilter();
    }
  } catch (error) {
    octo.log('Не удалось получить состояние страницы:', error && error.message ? error.message : error);
  }
}

octo.onActivate(activate);

octo.onPageReady((page) => {
  handlePageReady(page);
});

octo.onPageNavigate((page) => {
  handlePageReady(page);
});

octo.onSettingsChange((values) => {
  const nextEnabled = values.enabled !== false;
  if (nextEnabled === enabled) return;
  enabled = nextEnabled;
  if (enabled) startPageFilter();
  else stopPageFilter();
});

octo.onSettingAction((key) => {
  if (key === 'manage_words') openWordManager();
});

octo.onDeactivate(async () => {
  active = false;
  await stopPageFilter();
  if (windowMessageOff) {
    try { windowMessageOff(); } catch (_) {}
    windowMessageOff = null;
  }
  await octo.commands.remove('manage-blocked-words').catch(() => {});
  await octo.ui.removePanelRow('comment-filter').catch(() => {});
  await octo.ui.window.close(WINDOW_ID).catch(() => {});
});
