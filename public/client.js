(() => {
  const MAX_TAGS = 10;
  const MAX_TAG_LENGTH = 24;
  const TYPING_IDLE_MS = 1500;
  const NEXT_CONFIRM_TIMEOUT_MS = 4000;
  const SEARCH_STATUS_INTERVAL_MS = 2500;
  const THEME_STORAGE_KEY = 'textmingle-theme';
  const SOUND_STORAGE_KEY = 'textmingle-muted';
  const RULES_STORAGE_KEY = 'textmingle-rules-accepted';
  const SHARE_URL = 'https://text-mingle.onrender.com';

  const SEARCH_SUBTITLES = [
    'Finding your vibe...',
    'Waving at strangers nearby...',
    'Brewing a fresh conversation...',
    'Looking for a kindred spirit...',
    'Warming up the chat room...',
  ];

  const ICEBREAKERS = [
    'If you could teleport anywhere for dinner tonight, where are we going?',
    'What is a movie, show, or game you wish you could experience for the first time again?',
    'What song has been stuck in your head lately?',
    'Are you a night owl or an early bird, and how is that working out for you?',
    'What is a random hobby or skill you would love to learn this year?',
    'Unpopular food opinion — what is a meal everyone loves that you secretly dislike?',
    'If you had an extra free hour every single day, how would you spend it?',
    'What is the best trip or weekend adventure you have ever been on?',
    'Coffee, tea, or something completely chaotic?',
    'What is a small thing that always puts you in a good mood?',
    'If your life right now had a soundtrack genre, what would it be?',
    'What is the most interesting rabbit hole you fell down recently?',
  ];

  const socket = io();

  // DOM Elements
  const onlineCountEl = document.getElementById('online-count');
  const soundToggleBtn = document.getElementById('sound-toggle-btn');
  const themeToggleBtn = document.getElementById('theme-toggle-btn');
  const bellOnIcon = soundToggleBtn.querySelector('.icon-bell-on');
  const bellOffIcon = soundToggleBtn.querySelector('.icon-bell-off');
  const sunIcon = themeToggleBtn.querySelector('.icon-sun');
  const moonIcon = themeToggleBtn.querySelector('.icon-moon');

  const lobbyScreen = document.getElementById('lobby-screen');
  const chatScreen = document.getElementById('chat-screen');

  const tagInput = document.getElementById('tag-input');
  const addTagBtn = document.getElementById('add-tag-btn');
  const tagListEl = document.getElementById('tag-list');
  const tagCounterEl = document.getElementById('tag-counter');
  const tagFeedbackEl = document.getElementById('tag-feedback');
  const trendingPills = Array.from(document.querySelectorAll('.trending-pill'));
  const rulesCheckbox = document.getElementById('rules-checkbox');
  const rulesToggleBtn = document.getElementById('rules-toggle-btn');
  const rulesSummaryEl = document.getElementById('rules-summary');
  const banBannerEl = document.getElementById('ban-banner');
  const startChatBtn = document.getElementById('start-chat-btn');

  const chatStatusEl = document.getElementById('chat-status');
  const reportBtn = document.getElementById('report-btn');
  const lobbyBtn = document.getElementById('lobby-btn');
  const messagesEl = document.getElementById('messages');
  const searchingOverlayEl = document.getElementById('searching-overlay');
  const searchingTitleEl = document.getElementById('searching-title');
  const searchingSubtitleEl = document.getElementById('searching-subtitle');
  const cancelSearchBtn = document.getElementById('cancel-search-btn');
  const typingIndicatorEl = document.getElementById('typing-indicator');

  const chatForm = document.getElementById('chat-form');
  const nextBtn = document.getElementById('next-btn');
  const emojiBtn = document.getElementById('emoji-btn');
  const icebreakerBtn = document.getElementById('icebreaker-btn');
  const emojiPicker = document.getElementById('emoji-picker');
  const emojiOptions = Array.from(document.querySelectorAll('.emoji-option'));
  const messageInput = document.getElementById('message-input');
  const sendBtn = document.getElementById('send-btn');
  const shareButtons = Array.from(document.querySelectorAll('.js-share-btn'));
  const toastBannerEl = document.getElementById('toast-banner');

  // Application State
  const tags = [];
  let chatState = 'lobby'; // 'lobby' | 'waiting' | 'connected' | 'disconnected'
  let confirmNext = false;
  let confirmTimer = null;
  let isTyping = false;
  let typingTimer = null;
  let lastIcebreakerIndex = -1;
  let searchSubtitleTimer = null;
  let searchSubtitleIndex = 0;
  let toastTimer = null;
  let audioCtx = null;
  let isMuted = false;
  let isBanned = false;

  // Toast & Share Link
  function showToast(message) {
    toastBannerEl.textContent = message;
    toastBannerEl.classList.remove('hidden');
    if (toastTimer) {
      clearTimeout(toastTimer);
    }
    toastTimer = setTimeout(() => {
      toastBannerEl.classList.add('hidden');
      toastTimer = null;
    }, 3000);
  }

  async function copyToClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }

    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    if (!ok) {
      throw new Error('Clipboard copy failed');
    }
  }

  async function handleShareClick() {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'TextMingle',
          text: 'Chat anonymously with strangers on TextMingle!',
          url: SHARE_URL,
        });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }

    try {
      await copyToClipboard(SHARE_URL);
      showToast('Link copied! Share it to match faster');
    } catch (_err) {
      showToast(`Share: ${SHARE_URL}`);
    }
  }

  shareButtons.forEach((btn) => {
    btn.addEventListener('click', handleShareClick);
  });

  // Theme Handling
  function applyTheme(theme) {
    const resolved = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', resolved);

    if (resolved === 'light') {
      sunIcon.classList.add('hidden');
      moonIcon.classList.remove('hidden');
      themeToggleBtn.setAttribute('aria-label', 'Switch to dark mode');
      themeToggleBtn.title = 'Theme: Light';
    } else {
      moonIcon.classList.add('hidden');
      sunIcon.classList.remove('hidden');
      themeToggleBtn.setAttribute('aria-label', 'Switch to light mode');
      themeToggleBtn.title = 'Theme: Dark';
    }

    try {
      localStorage.setItem(THEME_STORAGE_KEY, resolved);
    } catch (_err) {
      // Ignore storage errors in restricted browsing contexts.
    }
  }

  function initTheme() {
    let savedTheme = 'dark';
    try {
      savedTheme = localStorage.getItem(THEME_STORAGE_KEY) || 'dark';
    } catch (_err) {
      savedTheme = 'dark';
    }
    applyTheme(savedTheme);
  }

  themeToggleBtn.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    applyTheme(current === 'light' ? 'dark' : 'light');
  });

  // Sound & Web Audio API Notification Pop
  function applySoundPreference(muted) {
    isMuted = Boolean(muted);
    soundToggleBtn.classList.toggle('muted', isMuted);
    soundToggleBtn.setAttribute('aria-pressed', String(isMuted));

    if (isMuted) {
      bellOnIcon.classList.add('hidden');
      bellOffIcon.classList.remove('hidden');
      soundToggleBtn.setAttribute('aria-label', 'Unmute notification sounds');
      soundToggleBtn.title = 'Notification sounds: Muted';
    } else {
      bellOffIcon.classList.add('hidden');
      bellOnIcon.classList.remove('hidden');
      soundToggleBtn.setAttribute('aria-label', 'Mute notification sounds');
      soundToggleBtn.title = 'Notification sounds: On';
    }

    try {
      localStorage.setItem(SOUND_STORAGE_KEY, String(isMuted));
    } catch (_err) {
      // Ignore storage errors.
    }
  }

  function initSound() {
    let savedMuted = false;
    try {
      savedMuted = localStorage.getItem(SOUND_STORAGE_KEY) === 'true';
    } catch (_err) {
      savedMuted = false;
    }
    applySoundPreference(savedMuted);
  }

  function ensureAudioContext() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;
    if (!audioCtx) {
      audioCtx = new AudioContextClass();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playNotificationSound(kind) {
    if (isMuted) return;
    const ctx = ensureAudioContext();
    if (!ctx || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (kind === 'match') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.exponentialRampToValueAtTime(783.99, now + 0.09);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.08, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.start(now);
      osc.stop(now + 0.24);
      return;
    }

    // Subtle message pop
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(480, now + 0.07);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.06, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  soundToggleBtn.addEventListener('click', () => {
    ensureAudioContext();
    applySoundPreference(!isMuted);
    if (!isMuted) {
      playNotificationSound('message');
    }
  });

  // Unlock AudioContext on first user interaction.
  document.addEventListener('pointerdown', ensureAudioContext, { once: true });
  document.addEventListener('keydown', ensureAudioContext, { once: true });

  // Interests & Trending Topics
  function setTagFeedback(message = '') {
    tagFeedbackEl.textContent = message;
  }

  function syncTrendingPills() {
    trendingPills.forEach((pill) => {
      const tag = pill.dataset.tag;
      const active = tags.includes(tag);
      pill.classList.toggle('active', active);
      pill.setAttribute('aria-pressed', String(active));
    });
  }

  function renderTags() {
    tagListEl.textContent = '';
    tagCounterEl.textContent = `${tags.length} / ${MAX_TAGS}`;

    tags.forEach((tag, index) => {
      const pill = document.createElement('span');
      pill.className = 'tag-pill';

      const label = document.createElement('span');
      label.textContent = tag;

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'tag-remove';
      removeBtn.setAttribute('aria-label', `Remove ${tag}`);
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', () => {
        tags.splice(index, 1);
        setTagFeedback('');
        renderTags();
      });

      pill.append(label, removeBtn);
      tagListEl.appendChild(pill);
    });

    syncTrendingPills();
  }

  function addTag(rawValue) {
    const raw = String(rawValue || '').trim().toLowerCase().replace(/,+$/g, '').trim();
    if (!raw) return false;

    if (tags.length >= MAX_TAGS) {
      setTagFeedback(`Maximum of ${MAX_TAGS} interests allowed.`);
      return false;
    }

    const normalized = raw.slice(0, MAX_TAG_LENGTH);
    if (tags.includes(normalized)) {
      setTagFeedback(`"${normalized}" is already added.`);
      return false;
    }

    tags.push(normalized);
    setTagFeedback('');
    renderTags();
    return true;
  }

  function addTagFromInput() {
    if (!tagInput.value.trim()) {
      tagInput.value = '';
      return;
    }
    addTag(tagInput.value);
    tagInput.value = '';
  }

  trendingPills.forEach((pill) => {
    pill.addEventListener('click', () => {
      const tag = pill.dataset.tag;
      if (!tag) return;

      const existingIdx = tags.indexOf(tag);
      if (existingIdx !== -1) {
        tags.splice(existingIdx, 1);
        setTagFeedback('');
        renderTags();
      } else {
        addTag(tag);
      }
    });
  });

  // UI View & Controls Helpers
  function closeEmojiPicker() {
    emojiPicker.classList.add('hidden');
    emojiBtn.setAttribute('aria-expanded', 'false');
  }

  function stopSearchSubtitleRotation() {
    if (searchSubtitleTimer) {
      clearInterval(searchSubtitleTimer);
      searchSubtitleTimer = null;
    }
  }

  function setSearchingVisible(visible) {
    stopSearchSubtitleRotation();
    if (visible) {
      searchingTitleEl.textContent = tags.length > 0
        ? `Matching on ${tags.slice(0, 3).join(', ')}${tags.length > 3 ? '…' : ''}...`
        : 'Scanning for a stranger...';
      searchSubtitleIndex = 0;
      searchingSubtitleEl.textContent = SEARCH_SUBTITLES[0];
      searchingOverlayEl.classList.remove('hidden');

      searchSubtitleTimer = setInterval(() => {
        searchSubtitleIndex = (searchSubtitleIndex + 1) % SEARCH_SUBTITLES.length;
        searchingSubtitleEl.textContent = SEARCH_SUBTITLES[searchSubtitleIndex];
      }, SEARCH_STATUS_INTERVAL_MS);
    } else {
      searchingOverlayEl.classList.add('hidden');
    }
  }

  function showLobby() {
    chatState = 'lobby';
    resetNextConfirm();
    stopTypingSignal();
    setPartnerTyping(false);
    setSearchingVisible(false);
    closeEmojiPicker();

    chatScreen.classList.add('hidden');
    chatScreen.setAttribute('aria-hidden', 'true');
    lobbyScreen.classList.remove('hidden');
    lobbyScreen.removeAttribute('aria-hidden');
  }

  function showChatScreen() {
    lobbyScreen.classList.add('hidden');
    lobbyScreen.setAttribute('aria-hidden', 'true');
    chatScreen.classList.remove('hidden');
    chatScreen.removeAttribute('aria-hidden');
  }

  function setControlsEnabled(enabled) {
    messageInput.disabled = !enabled;
    sendBtn.disabled = !enabled;
    emojiBtn.disabled = !enabled;
    icebreakerBtn.disabled = !enabled;
    reportBtn.classList.toggle('hidden', !enabled);
    if (!enabled) {
      closeEmojiPicker();
    } else {
      messageInput.focus();
    }
  }

  function resetNextConfirm() {
    confirmNext = false;
    if (confirmTimer) {
      clearTimeout(confirmTimer);
      confirmTimer = null;
    }
    nextBtn.classList.remove('confirming');
    nextBtn.disabled = chatState === 'waiting';
    nextBtn.textContent = chatState === 'disconnected' ? 'New Chat' : 'Next';
  }

  function setPartnerTyping(active) {
    if (active && chatState === 'connected') {
      typingIndicatorEl.classList.remove('hidden');
    } else {
      typingIndicatorEl.classList.add('hidden');
    }
  }

  function stopTypingSignal() {
    if (typingTimer) {
      clearTimeout(typingTimer);
      typingTimer = null;
    }
    if (isTyping) {
      isTyping = false;
      socket.emit('typing', false);
    }
  }

  function updateTypingSignal() {
    if (chatState !== 'connected') return;

    const hasText = messageInput.value.trim().length > 0;
    if (hasText) {
      if (!isTyping) {
        isTyping = true;
        socket.emit('typing', true);
      }
      if (typingTimer) clearTimeout(typingTimer);
      typingTimer = setTimeout(stopTypingSignal, TYPING_IDLE_MS);
    } else {
      stopTypingSignal();
    }
  }

  function formatTime(timestamp) {
    const date = timestamp ? new Date(timestamp) : new Date();
    return date.toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
  }

  function appendSystemMessage(text) {
    const el = document.createElement('div');
    el.className = 'msg-system';
    el.textContent = text;
    messagesEl.appendChild(el);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function appendChatMessage(sender, text, timestamp) {
    const row = document.createElement('div');
    row.className = `msg-row ${sender}`;

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    const label = sender === 'you' ? 'You' : 'Stranger';
    meta.textContent = `${label} · ${formatTime(timestamp)}`;

    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';
    bubble.textContent = text;

    row.append(meta, bubble);
    messagesEl.appendChild(row);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function renderStatusBanner(state, sharedTags = []) {
    chatStatusEl.textContent = '';

    if (state === 'waiting') {
      chatStatusEl.textContent = tags.length > 0
        ? 'Looking for a stranger with similar interests...'
        : 'Looking for a random stranger...';
      return;
    }

    if (state === 'connected') {
      if (sharedTags.length > 0) {
        const prefix = document.createElement('span');
        prefix.textContent = 'Connected! Shared interests:';
        chatStatusEl.appendChild(prefix);

        sharedTags.forEach((tag) => {
          const chip = document.createElement('span');
          chip.className = 'shared-tag-chip';
          chip.textContent = tag;
          chatStatusEl.appendChild(chip);
        });
      } else {
        chatStatusEl.textContent = 'Connected with a random stranger. Say hello!';
      }
      return;
    }

    if (state === 'disconnected') {
      chatStatusEl.textContent = 'Stranger disconnected. Click New Chat to match again.';
    }
  }

  function beginSearch(eventName = 'find-partner') {
    messagesEl.textContent = '';
    chatState = 'waiting';
    resetNextConfirm();
    stopTypingSignal();
    setPartnerTyping(false);
    setControlsEnabled(false);
    renderStatusBanner('waiting');
    setSearchingVisible(true);
    showChatScreen();

    socket.emit(eventName, { tags });
  }

  function handleNextAction() {
    if (chatState === 'waiting') return;

    if (chatState === 'disconnected') {
      beginSearch('next');
      return;
    }

    if (!confirmNext) {
      confirmNext = true;
      nextBtn.classList.add('confirming');
      nextBtn.textContent = 'Sure?';
      confirmTimer = setTimeout(resetNextConfirm, NEXT_CONFIRM_TIMEOUT_MS);
      return;
    }

    beginSearch('next');
  }

  function insertTextAtCursor(textToInsert) {
    const start = typeof messageInput.selectionStart === 'number'
      ? messageInput.selectionStart
      : messageInput.value.length;
    const end = typeof messageInput.selectionEnd === 'number'
      ? messageInput.selectionEnd
      : messageInput.value.length;

    const before = messageInput.value.slice(0, start);
    const after = messageInput.value.slice(end);
    messageInput.value = `${before}${textToInsert}${after}`;

    const nextCursor = start + textToInsert.length;
    messageInput.focus();
    messageInput.setSelectionRange(nextCursor, nextCursor);
    updateTypingSignal();
  }

  // Rules Gate & Lobby Events
  function syncStartButtonState() {
    startChatBtn.disabled = !rulesCheckbox.checked || isBanned;
  }

  function initRulesGate() {
    let accepted = false;
    try {
      accepted = localStorage.getItem(RULES_STORAGE_KEY) === 'true';
    } catch (_err) {
      accepted = false;
    }
    rulesCheckbox.checked = accepted;
    syncStartButtonState();
  }

  rulesCheckbox.addEventListener('change', () => {
    try {
      localStorage.setItem(RULES_STORAGE_KEY, String(rulesCheckbox.checked));
    } catch (_err) {
      // Ignore storage errors.
    }
    syncStartButtonState();
  });

  rulesToggleBtn.addEventListener('click', (event) => {
    event.preventDefault();
    rulesSummaryEl.classList.toggle('hidden');
  });

  addTagBtn.addEventListener('click', addTagFromInput);

  tagInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      addTagFromInput();
    }
  });

  startChatBtn.addEventListener('click', () => {
    if (!rulesCheckbox.checked || isBanned) return;
    ensureAudioContext();
    if (tagInput.value.trim()) {
      addTagFromInput();
    }
    beginSearch('find-partner');
  });

  // Chat Controls
  function returnToLobby() {
    socket.emit('stop-chat');
    showLobby();
  }

  lobbyBtn.addEventListener('click', returnToLobby);
  cancelSearchBtn.addEventListener('click', returnToLobby);

  reportBtn.addEventListener('click', () => {
    if (chatState !== 'connected') return;
    socket.emit('report-partner');
  });

  nextBtn.addEventListener('click', handleNextAction);

  emojiBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (chatState !== 'connected') return;
    const isHidden = emojiPicker.classList.toggle('hidden');
    emojiBtn.setAttribute('aria-expanded', String(!isHidden));
  });

  emojiOptions.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (chatState !== 'connected') return;
      const emoji = btn.dataset.emoji;
      if (!emoji) return;
      insertTextAtCursor(emoji);
      closeEmojiPicker();
    });
  });

  document.addEventListener('click', (event) => {
    if (emojiPicker.classList.contains('hidden')) return;
    if (!emojiPicker.contains(event.target) && event.target !== emojiBtn) {
      closeEmojiPicker();
    }
  });

  icebreakerBtn.addEventListener('click', () => {
    if (chatState !== 'connected') return;
    closeEmojiPicker();

    let nextIndex = Math.floor(Math.random() * ICEBREAKERS.length);
    if (ICEBREAKERS.length > 1 && nextIndex === lastIcebreakerIndex) {
      nextIndex = (nextIndex + 1) % ICEBREAKERS.length;
    }
    lastIcebreakerIndex = nextIndex;

    messageInput.value = ICEBREAKERS[nextIndex];
    messageInput.focus();
    const len = messageInput.value.length;
    messageInput.setSelectionRange(len, len);
    updateTypingSignal();
  });

  // Double-Esc Shortcut for Next -> Sure?
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;

    if (!emojiPicker.classList.contains('hidden')) {
      event.preventDefault();
      closeEmojiPicker();
      return;
    }

    if (chatState === 'connected' || chatState === 'disconnected') {
      event.preventDefault();
      handleNextAction();
    }
  });

  function scrollMessagesToBottom() {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function updateAppHeight() {
    const height = window.visualViewport
      ? window.visualViewport.height
      : window.innerHeight;
    document.documentElement.style.setProperty('--app-height', `${height}px`);
    if (chatState === 'connected') {
      scrollMessagesToBottom();
    }
  }

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', updateAppHeight);
    window.visualViewport.addEventListener('scroll', updateAppHeight);
  }
  window.addEventListener('resize', updateAppHeight);

  messageInput.addEventListener('input', updateTypingSignal);
  messageInput.addEventListener('focus', () => {
    scrollMessagesToBottom();
    setTimeout(scrollMessagesToBottom, 150);
  });

  chatForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (chatState !== 'connected') return;

    const text = messageInput.value.trim();
    if (!text) return;

    closeEmojiPicker();
    socket.emit('send-message', { text }, (ack) => {
      if (ack && ack.ok) {
        messageInput.value = '';
        stopTypingSignal();
        appendChatMessage('you', ack.text || text, ack.timestamp);
      } else if (ack && ack.error === 'rate-limited') {
        appendSystemMessage('Slow down — please wait a moment before sending again.');
      }
    });
  });

  // Socket.io Events
  socket.on('online-count', (count) => {
    onlineCountEl.textContent = String(count);
  });

  socket.on('waiting', () => {
    chatState = 'waiting';
    resetNextConfirm();
    setControlsEnabled(false);
    setPartnerTyping(false);
    renderStatusBanner('waiting');
    setSearchingVisible(true);
  });

  socket.on('chat-start', (payload = {}) => {
    chatState = 'connected';
    messagesEl.textContent = '';
    setSearchingVisible(false);
    resetNextConfirm();
    setPartnerTyping(false);
    setControlsEnabled(true);

    const sharedTags = Array.isArray(payload.sharedTags) ? payload.sharedTags : [];
    renderStatusBanner('connected', sharedTags);
    appendSystemMessage(
      sharedTags.length > 0
        ? `Matched on shared interest${sharedTags.length > 1 ? 's' : ''}: ${sharedTags.join(', ')}`
        : 'You are now chatting with a random stranger.'
    );
    playNotificationSound('match');
  });

  socket.on('chat-message', (payload = {}) => {
    if (chatState !== 'connected' || typeof payload.text !== 'string') return;
    setPartnerTyping(false);
    appendChatMessage('stranger', payload.text, payload.timestamp);
    playNotificationSound('message');
  });

  socket.on('partner-typing', (typing) => {
    setPartnerTyping(Boolean(typing));
  });

  socket.on('partner-disconnected', () => {
    if (chatState !== 'connected') return;
    chatState = 'disconnected';
    stopTypingSignal();
    setPartnerTyping(false);
    setSearchingVisible(false);
    setControlsEnabled(false);
    resetNextConfirm();
    renderStatusBanner('disconnected');
    appendSystemMessage('Stranger has disconnected.');
  });

  socket.on('report-submitted', () => {
    chatState = 'disconnected';
    stopTypingSignal();
    setPartnerTyping(false);
    setSearchingVisible(false);
    setControlsEnabled(false);
    resetNextConfirm();
    chatStatusEl.textContent = 'Stranger reported. Chat disconnected.';
    appendSystemMessage('You reported this stranger and ended the chat.');
  });

  socket.on('system-notice', (payload = {}) => {
    if (typeof payload.text === 'string' && payload.text) {
      appendSystemMessage(payload.text);
    }
  });

  socket.on('banned', (payload = {}) => {
    isBanned = true;
    const message = typeof payload.message === 'string'
      ? payload.message
      : 'You have been temporarily banned due to multiple user reports.';

    stopTypingSignal();
    setPartnerTyping(false);
    setSearchingVisible(false);
    setControlsEnabled(false);
    syncStartButtonState();

    banBannerEl.textContent = message;
    banBannerEl.classList.remove('hidden');

    if (chatState !== 'lobby') {
      chatState = 'disconnected';
      resetNextConfirm();
      nextBtn.disabled = true;
      chatStatusEl.textContent = message;
      appendSystemMessage(message);
    }

    socket.disconnect();
  });

  socket.on('disconnect', () => {
    if (isBanned) return;
    if (chatState === 'connected' || chatState === 'waiting') {
      chatState = 'disconnected';
      setPartnerTyping(false);
      setSearchingVisible(false);
      setControlsEnabled(false);
      resetNextConfirm();
      appendSystemMessage('Connection lost. Attempting to reconnect...');
    }
  });

  updateAppHeight();
  initTheme();
  initSound();
  initRulesGate();
  renderTags();
})();
