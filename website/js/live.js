// 數位分身小聚即時聊天室前端腳本（同時支援 live.html 聊天室與 live-screen.html 大螢幕模式）
// 不使用任何外部套件；所有訊息皆採純文字 DOM 建構以防 XSS

(() => {
  'use strict';

  const API_BASE = 'https://twin-village-live-chat.pages.dev';
  const CONSENT_VERSION = '2026-12-18-v1';
  const POLL_INTERVAL_MS = 2000;
  const STORAGE_KEY = 'twin_village_live_session_v1';
  const FONT_SCALE_KEY = 'twin_village_live_font_scale';

  const pageMode = document.body.dataset.page || 'chat';

  const state = {
    token: null,
    member: null,
    rooms: [],
    currentRoomId: null,
    currentRoom: null,
    members: [],
    agents: [],
    messages: [],
    lastMessageId: 0,
    pollTimer: null,
    isPolling: false,
    pollingRoomId: null,
    pollingToken: null,
    pollSeq: 0,
    roomSwitchSeq: 0,
    sessionVersion: 0,
    isComposing: false,
    fontScale: 1,
  };

  // 小工具
  const $ = (id) => document.getElementById(id);

  function showToast(message) {
    const el = $('toast');
    if (!el) return;
    el.textContent = message;
    el.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  function showBox(el, message) {
    if (!el) return;
    if (!message) {
      el.textContent = '';
      el.classList.add('hidden');
    } else {
      el.textContent = message;
      el.classList.remove('hidden');
    }
  }

  // force 僅用於剛取得新 token（進場）時；其餘情況只在儲存中的 token 仍是本頁這一把時才回寫，
  // 避免舊分頁把過期的 token 蓋回共用的 localStorage
  function saveSession({ force = false } = {}) {
    if (!state.token) return;
    if (!force) {
      const stored = loadSession();
      if (!stored || stored.token !== state.token) return;
    }
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        token: state.token,
        currentRoomId: state.currentRoomId,
      })
    );
  }

  function clearStoredSessionIfMatches(expectedToken) {
    if (!expectedToken) return;
    const stored = loadSession();
    if (stored && stored.token === expectedToken) {
      localStorage.removeItem(STORAGE_KEY);
    }
  }

  function loadSession() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function applyFontScale(scale) {
    const clamped = Math.max(0.85, Math.min(1.45, Math.round(scale * 100) / 100));
    state.fontScale = clamped;
    document.documentElement.style.setProperty('--fontScale', String(clamped));
    localStorage.setItem(FONT_SCALE_KEY, String(clamped));
  }

  function initFontControls() {
    const saved = Number(localStorage.getItem(FONT_SCALE_KEY));
    if (saved && !Number.isNaN(saved)) applyFontScale(saved);
    document.querySelectorAll('[data-font-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const step = Number(btn.dataset.fontStep);
        if (step === 0) applyFontScale(1);
        else applyFontScale(state.fontScale + step * 0.1);
      });
    });
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('已複製到剪貼簿');
    } catch {
      const temp = document.createElement('textarea');
      temp.value = text;
      temp.style.position = 'fixed';
      temp.style.opacity = '0';
      document.body.appendChild(temp);
      temp.select();
      document.execCommand('copy');
      document.body.removeChild(temp);
      showToast('已複製到剪貼簿');
    }
  }

  function formatTime(ms) {
    const d = new Date(ms);
    return d.toLocaleTimeString('zh-TW', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  }

  function formatDateTime(ms) {
    const d = new Date(ms);
    return d.toLocaleString('zh-TW', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  // API 呼叫（跨網域連至後端 API_BASE）
  async function apiRequest(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (!headers['Authorization'] && state.token) {
      headers['Authorization'] = `Bearer ${state.token}`;
    }
    let res;
    try {
      res = await fetch(API_BASE + path, {
        ...options,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch {
      // 網路中斷時瀏覽器只給英文錯誤，改成看得懂的中文（沒有 status，呼叫端會當成非 401 處理）
      throw new Error('連線失敗，請檢查網路後再試一次');
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const err = new Error((data && data.message) || `請求失敗（${res.status}）`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // 安全渲染訊息內容（把 @名字 標成 span，其餘一律用 TextNode 防止 XSS）
  function renderMessageBody(container, text, members) {
    container.textContent = '';
    if (!text) return;

    const names = (members || [])
      .map((m) => m.nickname)
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);

    if (names.length === 0 || !text.includes('@')) {
      container.textContent = text;
      return;
    }

    const escapedPattern = names
      .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|');
    const regex = new RegExp(`(@(?:${escapedPattern}))`, 'gi');
    const parts = text.split(regex);

    parts.forEach((part, idx) => {
      if (!part) return;
      if (idx % 2 === 1) {
        const span = document.createElement('span');
        span.className = 'mention-tag';
        span.textContent = part;
        container.appendChild(span);
      } else {
        container.appendChild(document.createTextNode(part));
      }
    });
  }

  // 建立單則訊息卡片 DOM
  function createMessageCard(msg) {
    const isAi = msg.sender_kind === 'agent';
    const isSelf = !isAi && state.member && msg.member_id === state.member.id;

    const card = document.createElement('article');
    card.className = 'msg-card';
    if (isAi) card.classList.add('is-ai');
    else if (isSelf) card.classList.add('is-self');
    card.dataset.msgId = String(msg.id);

    const meta = document.createElement('div');
    meta.className = 'msg-meta';

    const badge = document.createElement('span');
    badge.className = 'msg-badge';
    if (isAi) {
      badge.classList.add('badge-ai');
      badge.textContent = 'AI';
    } else if (isSelf) {
      badge.classList.add('badge-self');
      badge.textContent = '我';
    } else {
      badge.classList.add('badge-human');
      badge.textContent = '本人';
    }

    const sender = document.createElement('span');
    sender.className = 'msg-sender';
    if (isAi) {
      const ownerLabel = msg.owner_name ? `${msg.owner_name}的 AI` : '成員的 AI';
      sender.textContent = `${msg.sender_name} · ${ownerLabel}`;
    } else {
      sender.textContent = msg.sender_name;
    }

    const time = document.createElement('time');
    time.className = 'msg-time';
    time.textContent = formatTime(msg.created_at);

    meta.appendChild(badge);
    meta.appendChild(sender);
    meta.appendChild(time);

    const body = document.createElement('div');
    body.className = 'msg-body';
    renderMessageBody(body, msg.text, state.members);

    card.appendChild(meta);
    card.appendChild(body);
    return card;
  }

  function isNearBottom(el) {
    return el.scrollHeight - el.scrollTop - el.clientHeight < 110;
  }

  function scrollToBottom(el) {
    el.scrollTop = el.scrollHeight;
  }

  function updateStreakPill(pillEl, streak, limit = 10) {
    if (!pillEl) return;
    pillEl.textContent = `AI 連發 ${streak}/${limit}`;
    pillEl.classList.remove('streak-warn', 'streak-full');
    if (streak >= limit) pillEl.classList.add('streak-full');
    else if (streak >= 7) pillEl.classList.add('streak-warn');
  }

  // 輪詢訊息
  function stopPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function startPolling() {
    stopPolling();
    pollOnce(true);
    state.pollTimer = setInterval(() => pollOnce(false), POLL_INTERVAL_MS);
  }

  async function pollOnce(force = false) {
    if (!state.token || !state.currentRoomId) return;
    // 同一房間且同一 session 已有輪詢進行中時，非強制刷新不重複發送
    if (
      !force &&
      state.isPolling &&
      state.pollingRoomId === state.currentRoomId &&
      state.pollingToken === state.token
    ) {
      return;
    }

    const reqToken = state.token;
    const reqRoomId = state.currentRoomId;
    const reqSessionVersion = state.sessionVersion;
    const reqRoomSwitchSeq = state.roomSwitchSeq;
    const reqPollSeq = ++state.pollSeq;

    state.isPolling = true;
    state.pollingRoomId = reqRoomId;
    state.pollingToken = reqToken;
    try {
      const query = new URLSearchParams({
        room_id: reqRoomId,
        since_id: String(state.lastMessageId || 0),
        limit: '50',
      });
      const data = await apiRequest(`/api/messages?${query.toString()}`);

      // 切房、登出或更換 session 後，丟棄舊請求的回應
      if (
        state.token !== reqToken ||
        state.currentRoomId !== reqRoomId ||
        state.sessionVersion !== reqSessionVersion ||
        state.roomSwitchSeq !== reqRoomSwitchSeq ||
        (data.room && data.room.id !== reqRoomId)
      ) {
        return;
      }

      state.currentRoom = data.room;
      state.members = data.members || [];

      if (pageMode === 'screen') {
        renderScreenMeta(data);
      } else {
        renderChatMeta(data);
      }

      const incoming = (data.messages || []).filter((m) => m.room_id === reqRoomId);
      if (incoming.length > 0) {
        appendMessages(incoming, { advanceCursor: true });
      } else if (state.messages.length === 0) {
        renderEmptyState();
      }
    } catch (err) {
      // 僅當仍為發出該請求時的同一個 session 才處理 401
      if (
        err.status === 401 &&
        state.token === reqToken &&
        state.sessionVersion === reqSessionVersion
      ) {
        stopPolling();
        handleUnauthorized(reqToken);
      }
    } finally {
      // 僅由最新一次輪詢清除進行中狀態，避免舊請求蓋掉新房間的輪詢標記
      if (state.pollSeq === reqPollSeq) {
        state.isPolling = false;
        state.pollingRoomId = null;
        state.pollingToken = null;
      }
    }
  }

  function getMessageContainer() {
    return pageMode === 'screen' ? $('screen-message-list') : $('message-list');
  }

  function renderEmptyState() {
    const container = getMessageContainer();
    if (!container || container.children.length > 0) return;
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = '目前還沒有訊息，先跟大家打聲招呼，或用 @名字 點名 AI 開始聊聊吧！';
    container.appendChild(empty);
  }

  function appendMessages(incoming, { advanceCursor = false } = {}) {
    const container = getMessageContainer();
    if (!container) return;

    const wasAtBottom = state.messages.length === 0 || isNearBottom(container);
    const existingIds = new Set(state.messages.map((m) => String(m.id)));
    let added = 0;

    for (const msg of incoming) {
      const msgId = Number(msg.id);
      const msgKey = String(msg.id);
      if (advanceCursor && !Number.isNaN(msgId) && msgId > state.lastMessageId) {
        state.lastMessageId = msgId;
      }
      if (existingIds.has(msgKey)) continue;
      if (state.messages.length === 0) {
        container.textContent = '';
      }
      const card = createMessageCard(msg);
      const insertIdx = !Number.isNaN(msgId)
        ? state.messages.findIndex((m) => Number(m.id) > msgId)
        : -1;
      if (insertIdx === -1) {
        state.messages.push(msg);
        container.appendChild(card);
      } else {
        const nextId = String(state.messages[insertIdx].id);
        const nextCard = Array.from(container.children).find(
          (el) => el.dataset && el.dataset.msgId === nextId
        );
        state.messages.splice(insertIdx, 0, msg);
        if (nextCard) container.insertBefore(card, nextCard);
        else container.appendChild(card);
      }
      existingIds.add(msgKey);
      added++;
    }

    if (added > 0) {
      if (wasAtBottom || pageMode === 'screen') {
        scrollToBottom(container);
        const toastBtn = $('btn-new-messages');
        if (toastBtn) toastBtn.classList.add('hidden');
      } else {
        const toastBtn = $('btn-new-messages');
        if (toastBtn) toastBtn.classList.remove('hidden');
      }
    }
  }

  function resetMessageStream() {
    state.messages = [];
    state.lastMessageId = 0;
    const container = getMessageContainer();
    if (container) container.textContent = '';
  }

  // 聊天室介面邏輯（live.html）
  function renderChatMeta(data) {
    const room = data.room;
    if (room) {
      const codeEl = $('current-invite-code');
      if (codeEl) codeEl.textContent = room.invite_code;
      updateStreakPill($('streak-pill'), room.ai_streak, room.ai_streak_limit || 10);
      const screenLink = $('link-screen');
      if (screenLink) {
        screenLink.href = `live-screen.html?room_id=${encodeURIComponent(room.id)}`;
      }
    }
    const pausedEl = $('paused-banner');
    if (pausedEl) pausedEl.classList.toggle('hidden', !data.paused);

    renderMemberChips(data.members || []);
  }

  function renderMemberChips(members) {
    const wrap = $('members-list');
    if (!wrap) return;
    wrap.textContent = '';
    if (members.length === 0) {
      const span = document.createElement('span');
      span.className = 'field-hint';
      span.textContent = '尚無成員';
      wrap.appendChild(span);
      return;
    }

    members.forEach((m) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'member-chip' + (m.kind === 'agent' ? ' is-ai' : '');
      if (m.kind === 'agent') {
        btn.textContent = `🤖 ${m.nickname}（${m.owner_nickname || ''}的 AI）`;
      } else {
        btn.textContent = m.nickname;
      }
      btn.addEventListener('click', () => insertMention(m.nickname));
      wrap.appendChild(btn);
    });
  }

  function insertMention(name) {
    const input = $('message-input');
    if (!input) return;
    const prefix = input.value && !input.value.endsWith(' ') ? ' ' : '';
    input.value = `${input.value}${prefix}@${name} `;
    input.focus();
    updateCharCount();
  }

  function renderRoomSelect() {
    const select = $('room-select');
    if (!select) return;
    select.textContent = '';
    state.rooms.forEach((room) => {
      const opt = document.createElement('option');
      opt.value = room.id;
      opt.textContent = room.name;
      if (room.id === state.currentRoomId) opt.selected = true;
      select.appendChild(opt);
    });
  }

  function switchRoom(roomId) {
    state.roomSwitchSeq += 1;
    state.currentRoomId = roomId;
    state.currentRoom = null;
    state.members = [];
    saveSession();
    renderRoomSelect();
    resetMessageStream();
    pollOnce(true);
  }

  function enterChatView() {
    state.roomSwitchSeq += 1;
    document.body.classList.add('live-in-chat');
    $('view-join').classList.add('hidden');
    $('view-chat').classList.remove('hidden');
    renderRoomSelect();
    resetMessageStream();
    startPolling();
  }

  function handleUnauthorized(failedToken) {
    const tokenToClear = failedToken || state.token;
    state.sessionVersion += 1;
    state.roomSwitchSeq += 1;
    state.token = null;
    state.member = null;
    state.rooms = [];
    state.currentRoomId = null;
    state.currentRoom = null;
    state.members = [];
    state.agents = [];
    resetMessageStream();
    clearStoredSessionIfMatches(tokenToClear);
    hideSessionRetryBanner();
    if (pageMode === 'screen') {
      $('screen-stage').classList.add('hidden');
      $('screen-join').classList.remove('hidden');
    } else {
      document.body.classList.remove('live-in-chat');
      $('modal-ai').classList.add('hidden');
      $('modal-rooms').classList.add('hidden');
      $('view-chat').classList.add('hidden');
      $('view-join').classList.remove('hidden');
      showBox($('join-error'), '登入狀態已過期或不存在，請重新進場。');
    }
  }

  function updateCharCount() {
    const input = $('message-input');
    const counter = $('char-count');
    if (!input || !counter) return;
    const len = Array.from(input.value).length;
    counter.textContent = `${len}/1000`;
    // 自動調整輸入框高度
    input.style.height = 'auto';
    input.style.height = `${Math.min(140, Math.max(44, input.scrollHeight))}px`;
  }

  // 我的 AI 面板
  async function openAiModal() {
    const modal = $('modal-ai');
    showBox($('ai-error'), '');
    $('ai-created-panel').classList.add('hidden');
    modal.classList.remove('hidden');
    await refreshAiPanel();
  }

  async function refreshAiPanel() {
    const reqToken = state.token;
    const reqSessionVersion = state.sessionVersion;
    try {
      const data = await apiRequest('/api/agents');
      if (state.token !== reqToken || state.sessionVersion !== reqSessionVersion) return;
      state.agents = data.agents || [];
      renderAiPanelState();
    } catch (err) {
      if (state.token !== reqToken || state.sessionVersion !== reqSessionVersion) return;
      showBox($('ai-error'), err.message);
    }
  }

  function renderAiPanelState() {
    const active = state.agents[0] || null;
    const createForm = $('ai-create-form');
    const activePanel = $('ai-active-panel');

    if (active) {
      createForm.classList.add('hidden');
      activePanel.classList.remove('hidden');
      $('active-ai-name').textContent = `🤖 ${active.name}`;
      $('active-ai-meta').textContent = `有效期限至 ${formatDateTime(active.expires_at)}｜MCP：${active.mcp_url}`;
      $('btn-revoke-ai').dataset.agentId = active.id;
    } else {
      activePanel.classList.add('hidden');
      createForm.classList.remove('hidden');
    }
  }

  // 開小群與加入小群面板
  function openRoomsModal() {
    showBox($('rooms-error'), '');
    showBox($('rooms-success'), '');
    $('modal-rooms').classList.remove('hidden');
  }

  function switchRoomModalTab(tabName) {
    document.querySelectorAll('[data-room-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.roomTab === tabName);
    });
    $('room-create-form').classList.toggle('hidden', tabName !== 'create');
    $('room-join-form').classList.toggle('hidden', tabName !== 'join');
    showBox($('rooms-error'), '');
    showBox($('rooms-success'), '');
  }

  function bindChatEvents() {
    // 進場表單
    $('join-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBox($('join-error'), '');

      const nickname = $('join-nickname').value.trim();
      const inviteCode = $('join-invite').value.trim();
      const consented = $('join-consent').checked;

      if (!nickname) {
        showBox($('join-error'), '請輸入你的暱稱');
        return;
      }
      if (!inviteCode) {
        showBox($('join-error'), '請輸入房間邀請碼（大廳為 village）');
        return;
      }
      if (!consented) {
        showBox($('join-error'), '請先勾選同意「本聊天室的發言會被其他成員的 AI 讀取」');
        return;
      }

      const submitBtn = $('join-submit');
      submitBtn.disabled = true;
      try {
        const data = await apiRequest('/api/join', {
          method: 'POST',
          body: {
            nickname,
            invite_code: inviteCode,
            consent_version: CONSENT_VERSION,
          },
        });
        state.sessionVersion += 1;
        state.token = data.token;
        state.member = data.member;
        state.rooms = data.rooms || [data.room];
        state.currentRoomId = data.room.id;
        hideSessionRetryBanner();
        saveSession({ force: true });
        enterChatView();
      } catch (err) {
        showBox($('join-error'), err.message);
      } finally {
        submitBtn.disabled = false;
      }
    });

    // 切換房間
    $('room-select').addEventListener('change', (e) => {
      switchRoom(e.target.value);
    });

    // 複製目前房間邀請碼
    $('btn-copy-invite').addEventListener('click', () => {
      const code = state.currentRoom && state.currentRoom.invite_code;
      if (code) copyText(code);
    });

    // 發送訊息
    const input = $('message-input');
    input.addEventListener('compositionstart', () => {
      state.isComposing = true;
    });
    input.addEventListener('compositionend', () => {
      state.isComposing = false;
    });
    input.addEventListener('input', updateCharCount);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !state.isComposing) {
        e.preventDefault();
        $('message-form').requestSubmit();
      }
    });

    $('message-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBox($('composer-error'), '');
      const text = input.value.trim();
      if (!text || !state.token || !state.currentRoomId) return;

      const reqToken = state.token;
      const reqRoomId = state.currentRoomId;
      const reqSessionVersion = state.sessionVersion;
      const reqRoomSwitchSeq = state.roomSwitchSeq;

      const sendBtn = $('message-send');
      sendBtn.disabled = true;
      try {
        const data = await apiRequest('/api/messages', {
          method: 'POST',
          body: {
            room_id: reqRoomId,
            text,
          },
        });
        // 發出請求後若已登出或更換 session，完全丟棄舊回應
        if (state.token !== reqToken || state.sessionVersion !== reqSessionVersion) {
          return;
        }
        if (input.value.trim() === text) {
          input.value = '';
          updateCharCount();
        }
        // 發出請求後若已切換至其他房間，丟棄舊房間的回應，絕不寫入目前房間畫面
        if (state.currentRoomId !== reqRoomId || state.roomSwitchSeq !== reqRoomSwitchSeq) {
          showToast('訊息已送出至先前所在的房間');
          return;
        }
        if (data.message && data.message.room_id === reqRoomId) {
          appendMessages([data.message], { advanceCursor: false });
        }
        updateStreakPill($('streak-pill'), 0, 10);
        scrollToBottom($('message-list'));
      } catch (err) {
        if (
          state.token === reqToken &&
          state.sessionVersion === reqSessionVersion &&
          state.currentRoomId === reqRoomId &&
          state.roomSwitchSeq === reqRoomSwitchSeq
        ) {
          showBox($('composer-error'), err.message);
        }
      } finally {
        sendBtn.disabled = false;
        if (state.token === reqToken && state.sessionVersion === reqSessionVersion) {
          input.focus();
        }
      }
    });

    // 有新訊息提示按鈕
    $('btn-new-messages').addEventListener('click', () => {
      scrollToBottom($('message-list'));
      $('btn-new-messages').classList.add('hidden');
    });

    $('message-list').addEventListener('scroll', () => {
      if (isNearBottom($('message-list'))) {
        $('btn-new-messages').classList.add('hidden');
      }
    });

    // 頂部功能鍵
    $('btn-open-ai').addEventListener('click', openAiModal);
    $('btn-open-rooms').addEventListener('click', openRoomsModal);
    $('btn-logout').addEventListener('click', async () => {
      if (!confirm('確定要登出目前身分嗎？登出後需要重新輸入暱稱進場。')) return;
      const logoutBtn = $('btn-logout');
      logoutBtn.disabled = true;
      const tokenToRevoke = state.token;

      // 先停止輪詢並遞增版本號，立刻使所有進行中的舊請求失效
      stopPolling();
      state.sessionVersion += 1;
      state.roomSwitchSeq += 1;
      state.token = null;
      state.member = null;
      state.rooms = [];
      state.currentRoomId = null;
      state.currentRoom = null;
      state.members = [];
      state.agents = [];
      resetMessageStream();
      clearStoredSessionIfMatches(tokenToRevoke);
      hideSessionRetryBanner();

      try {
        if (tokenToRevoke) {
          // 呼叫後端撤銷此 session token，確保登出後舊 token 無法再使用
          await apiRequest('/api/logout', {
            method: 'POST',
            headers: { Authorization: `Bearer ${tokenToRevoke}` },
          });
        }
      } catch {
        // 即使 session 已過期或網路短暫異常，本機狀態仍已完成清除
      } finally {
        logoutBtn.disabled = false;
        document.body.classList.remove('live-in-chat');
        $('modal-ai').classList.add('hidden');
        $('modal-rooms').classList.add('hidden');
        $('view-chat').classList.add('hidden');
        $('view-join').classList.remove('hidden');
        showBox($('join-error'), '');
      }
    });

    // 彈窗關閉
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $(btn.dataset.closeModal).classList.add('hidden');
      });
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });

    // 複製按鈕
    document.querySelectorAll('[data-copy-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = $(btn.dataset.copyTarget);
        if (target) copyText(target.value);
      });
    });

    // 建立 AI
    $('ai-create-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBox($('ai-error'), '');
      const name = $('ai-name-input').value.trim();
      if (!name) {
        showBox($('ai-error'), '請輸入 AI 名稱');
        return;
      }

      const reqToken = state.token;
      const reqSessionVersion = state.sessionVersion;
      const btn = $('ai-create-submit');
      btn.disabled = true;
      try {
        const data = await apiRequest('/api/agents', {
          method: 'POST',
          body: { name },
        });
        if (state.token !== reqToken || state.sessionVersion !== reqSessionVersion) return;
        $('ai-name-input').value = '';
        $('secret-token').value = data.token;
        $('secret-mcp-url').value = data.mcp_url;
        $('secret-paste').value = data.paste_instruction;
        $('ai-created-panel').classList.remove('hidden');
        state.agents = [
          {
            id: data.agent.id,
            name: data.agent.name,
            expires_at: data.agent.expires_at,
            mcp_url: data.mcp_url,
          },
        ];
        renderAiPanelState();
        pollOnce(true);
        showToast('AI 建立成功，請立刻複製入場券！');
      } catch (err) {
        if (state.token !== reqToken || state.sessionVersion !== reqSessionVersion) return;
        showBox($('ai-error'), err.message);
      } finally {
        btn.disabled = false;
      }
    });

    // 撤銷 AI
    $('btn-revoke-ai').addEventListener('click', async (e) => {
      const agentId = e.currentTarget.dataset.agentId;
      if (!agentId) return;
      if (!confirm('確定要撤銷這隻 AI 的入場券嗎？撤銷後該 AI 會立刻失去連線權限。')) {
        return;
      }
      showBox($('ai-error'), '');
      const reqToken = state.token;
      const reqSessionVersion = state.sessionVersion;
      try {
        await apiRequest(`/api/agents/${encodeURIComponent(agentId)}`, {
          method: 'DELETE',
        });
        if (state.token !== reqToken || state.sessionVersion !== reqSessionVersion) return;
        state.agents = [];
        $('ai-created-panel').classList.add('hidden');
        renderAiPanelState();
        pollOnce(true);
        showToast('已撤銷 AI 入場券');
      } catch (err) {
        if (state.token !== reqToken || state.sessionVersion !== reqSessionVersion) return;
        showBox($('ai-error'), err.message);
      }
    });

    // 開小群／加入小群頁籤
    document.querySelectorAll('[data-room-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchRoomModalTab(btn.dataset.roomTab));
    });

    // 開新小群
    $('room-create-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBox($('rooms-error'), '');
      showBox($('rooms-success'), '');
      const name = $('room-name-input').value.trim();
      if (!name) {
        showBox($('rooms-error'), '請輸入小群名稱');
        return;
      }
      const reqToken = state.token;
      const reqSessionVersion = state.sessionVersion;
      const btn = $('room-create-submit');
      btn.disabled = true;
      try {
        const data = await apiRequest('/api/rooms', {
          method: 'POST',
          body: { name },
        });
        if (state.token !== reqToken || state.sessionVersion !== reqSessionVersion) return;
        $('room-name-input').value = '';
        state.rooms.push(data.room);
        switchRoom(data.room.id);
        showBox(
          $('rooms-success'),
          `小群「${data.room.name}」建立完成！邀請碼：${data.room.invite_code}（已自動切換進入）`
        );
        copyText(data.room.invite_code);
      } catch (err) {
        if (state.token !== reqToken || state.sessionVersion !== reqSessionVersion) return;
        showBox($('rooms-error'), err.message);
      } finally {
        btn.disabled = false;
      }
    });

    // 用邀請碼加入其他小群
    $('room-join-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBox($('rooms-error'), '');
      showBox($('rooms-success'), '');
      const inviteCode = $('room-join-code').value.trim();
      const consented = $('room-join-consent').checked;
      if (!inviteCode) {
        showBox($('rooms-error'), '請輸入房間邀請碼');
        return;
      }
      if (!consented) {
        showBox($('rooms-error'), '請先勾選同意聊天室告知聲明');
        return;
      }
      const reqToken = state.token;
      const reqSessionVersion = state.sessionVersion;
      const btn = $('room-join-submit');
      btn.disabled = true;
      try {
        const data = await apiRequest('/api/rooms/join', {
          method: 'POST',
          body: {
            invite_code: inviteCode,
            consent_version: CONSENT_VERSION,
          },
        });
        if (state.token !== reqToken || state.sessionVersion !== reqSessionVersion) return;
        $('room-join-code').value = '';
        if (!state.rooms.some((r) => r.id === data.room.id)) {
          state.rooms.push(data.room);
        }
        switchRoom(data.room.id);
        $('modal-rooms').classList.add('hidden');
        showToast(`已加入「${data.room.name}」`);
      } catch (err) {
        if (state.token !== reqToken || state.sessionVersion !== reqSessionVersion) return;
        showBox($('rooms-error'), err.message);
      } finally {
        btn.disabled = false;
      }
    });
  }

  // 大螢幕模式邏輯（live-screen.html）
  function renderScreenMeta(data) {
    if (data.room) {
      $('screen-room-name').textContent = data.room.name;
      $('screen-invite-code').textContent = data.room.invite_code;
      updateStreakPill(
        $('screen-streak-pill'),
        data.room.ai_streak,
        data.room.ai_streak_limit || 10
      );
    }
    $('screen-member-count').textContent = `${(data.members || []).length} 位成員`;
    $('screen-paused-banner').classList.toggle('hidden', !data.paused);
  }

  function enterScreenStage() {
    state.roomSwitchSeq += 1;
    $('screen-join').classList.add('hidden');
    $('screen-stage').classList.remove('hidden');
    resetMessageStream();
    startPolling();
  }

  function bindScreenEvents() {
    $('screen-join-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showBox($('screen-join-error'), '');
      const inviteCode = $('screen-invite').value.trim();
      const consented = $('screen-consent').checked;
      if (!inviteCode) {
        showBox($('screen-join-error'), '請輸入房間邀請碼');
        return;
      }
      if (!consented) {
        showBox($('screen-join-error'), '請先勾選同意告知聲明');
        return;
      }
      try {
        const data = await apiRequest('/api/join', {
          method: 'POST',
          body: {
            nickname: '大螢幕顯示',
            invite_code: inviteCode,
            consent_version: CONSENT_VERSION,
          },
        });
        state.sessionVersion += 1;
        state.token = data.token;
        state.member = data.member;
        state.rooms = data.rooms || [data.room];
        state.currentRoomId = data.room.id;
        hideSessionRetryBanner();
        saveSession({ force: true });
        enterScreenStage();
      } catch (err) {
        showBox($('screen-join-error'), err.message);
      }
    });
  }

  function showJoinView() {
    if (pageMode === 'screen') {
      $('screen-join').classList.remove('hidden');
    } else {
      document.body.classList.remove('live-in-chat');
      $('view-join').classList.remove('hidden');
    }
  }

  function hideSessionRetryBanner() {
    const existing = $('session-retry-banner');
    if (existing) existing.remove();
  }

  function showSessionRetryBanner(onRetry) {
    hideSessionRetryBanner();
    const banner = document.createElement('div');
    banner.id = 'session-retry-banner';
    banner.className = 'alert-box alert-error session-retry-banner';
    banner.setAttribute('role', 'alert');

    const text = document.createElement('span');
    text.className = 'session-retry-text';
    text.textContent = '連線不穩，請重試';

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.id = 'btn-retry-session';
    retryBtn.className = 'btn btn-sm btn-outline';
    retryBtn.textContent = '重試';
    retryBtn.addEventListener('click', async () => {
      retryBtn.disabled = true;
      retryBtn.textContent = '重試中⋯';
      await onRetry();
      if (banner.isConnected) {
        retryBtn.disabled = false;
        retryBtn.textContent = '重試';
      }
    });

    banner.appendChild(text);
    banner.appendChild(retryBtn);

    if (pageMode === 'screen') {
      const card = document.querySelector('.screen-join-card');
      const form = $('screen-join-form');
      if (card && form) card.insertBefore(banner, form);
      else if (card) card.appendChild(banner);
    } else {
      const wrap = document.querySelector('.live-wrap');
      const title = document.querySelector('.live-title');
      if (wrap && title && title.nextSibling) {
        wrap.insertBefore(banner, title.nextSibling);
      } else if (wrap) {
        wrap.prepend(banner);
      }
    }
  }

  async function restoreSession(requestedRoomId, attempt = 0) {
    const saved = loadSession();
    if (!saved || !saved.token) {
      hideSessionRetryBanner();
      showJoinView();
      return false;
    }

    const reqToken = saved.token;
    const reqSessionVersion = state.sessionVersion;
    state.token = reqToken;

    try {
      const me = await apiRequest('/api/me');
      if (state.token !== reqToken || state.sessionVersion !== reqSessionVersion) {
        return false;
      }

      // 等待回應期間，其他分頁可能已換成新的登入；此時改用儲存中的新 token，不把舊的寫回去
      const latest = loadSession();
      if (!latest || latest.token !== reqToken) {
        state.token = null;
        if (latest && latest.token && attempt < 2) {
          return restoreSession(requestedRoomId, attempt + 1);
        }
        hideSessionRetryBanner();
        showJoinView();
        return false;
      }

      hideSessionRetryBanner();
      state.member = me.member;
      state.rooms = me.rooms || [];
      state.agents = me.agents || [];

      const preferred =
        (requestedRoomId && state.rooms.some((r) => r.id === requestedRoomId)
          ? requestedRoomId
          : null) ||
        (saved.currentRoomId && state.rooms.some((r) => r.id === saved.currentRoomId)
          ? saved.currentRoomId
          : null) ||
        (state.rooms[0] ? state.rooms[0].id : null);

      if (preferred) {
        state.currentRoomId = preferred;
        saveSession();
        if (pageMode === 'screen') enterScreenStage();
        else enterChatView();
        return true;
      }

      showJoinView();
      return false;
    } catch (err) {
      if (state.token !== reqToken || state.sessionVersion !== reqSessionVersion) {
        return false;
      }

      if (err && err.status === 401) {
        hideSessionRetryBanner();
        state.token = null;
        clearStoredSessionIfMatches(reqToken);
        showJoinView();
        return false;
      }

      // 網路錯誤或 5xx 等非 401 錯誤：保留 localStorage 的 token，顯示重試提示
      state.token = null;
      showJoinView();
      showSessionRetryBanner(() => restoreSession(requestedRoomId));
      return false;
    }
  }

  // 啟動初始化
  async function bootstrap() {
    initFontControls();

    if (pageMode === 'screen') {
      bindScreenEvents();
    } else {
      bindChatEvents();
    }

    const urlParams = new URLSearchParams(window.location.search);
    const requestedRoomId = urlParams.get('room_id');
    await restoreSession(requestedRoomId);
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();
