import { api, getToken, setToken, uploadFile, uploadAvatar } from './api.js';
import { ICONS } from './icons.js';
import { createLocketController } from './locket.js';
import { createCallController } from './call.js';
import {
  REACTIONS,
  EMOJI_LIST,
  AVATAR_COLORS,
  escapeHtml,
  formatTime,
  formatShortRelative,
  formatLastSeen,
  formatDateSeparator,
  formatBytes,
  isEmojiOnly,
  renderAvatar,
  playNotifySound,
} from './utils.js';

const THEME_PRESETS = [
  { id: 'aquarius', label: 'Ngọc Lam & Tím', brand: '#0EA5E9', accent: '#8B5CF6' },
  { id: 'zalo', label: 'Xanh Zalo', brand: '#0068FF', accent: '#0EA5E9' },
  { id: 'lavender', label: 'Tím Lavender', brand: '#7C3AED', accent: '#EC4899' },
  { id: 'rose', label: 'Hồng Pastel', brand: '#EC4899', accent: '#8B5CF6' },
  { id: 'emerald', label: 'Xanh Mint', brand: '#059669', accent: '#06B6D4' },
  { id: 'sunset', label: 'Cam Sunset', brand: '#F97316', accent: '#EC4899' },
];

const DEFAULT_PREFS = {
  preset: 'aquarius',
  brandColor: '#0EA5E9',
  accentColor: '#8B5CF6',
  surfaceStyle: 'glass', // 'glass' | 'clean' | 'flat'
  bubbleStyle: 'zalo-soft', // 'zalo-soft' | 'messenger' | 'minimal'
  navLayout: 'top', // 'top' | 'rail'
  toolbarItems: {
    chats: true,
    groups: true,
    locket: true,
    contacts: true,
    vault: true,
  },
};

function loadPrefs() {
  try {
    const raw = localStorage.getItem('zchat_prefs');
    if (!raw) return structuredClone(DEFAULT_PREFS);
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      toolbarItems: { ...DEFAULT_PREFS.toolbarItems, ...(parsed.toolbarItems || {}) },
    };
  } catch {
    return structuredClone(DEFAULT_PREFS);
  }
}

const state = {
  user: null,
  socket: null,
  theme: localStorage.getItem('zchat_theme') || 'light',
  sound: localStorage.getItem('zchat_sound') !== 'off',
  prefs: loadPrefs(),

  // Auth UI
  authMode: 'login', // 'login' | 'register' | 'verify'
  pendingVerifyEmail: '',
  pendingDevCode: '',
  authError: '',

  // Workspace UI
  railTab: 'chats', // 'chats' | 'groups' | 'contacts' | 'vault'
  convFilter: 'all',
  vaultFilter: 'all', // 'all' | 'image' | 'file' | 'saved'
  vaultItems: [],
  savedItems: [],
  vaultLoading: false,
  blockedUsers: [],
  sidebarQuery: '',
  mobileChatOpen: false,
  showInfoPanel: window.innerWidth > 1280,
  showChatSearch: false,
  chatSearchQuery: '',
  chatSearchHits: [],
  showEmojiPicker: false,
  openReactionMsgId: null,
  replyToMsg: null,
  uploading: false,

  // Data
  conversations: [],
  activeConvId: null,
  messagesByConv: new Map(),
  hasMoreByConv: new Map(),
  mediaByConv: new Map(),
  typingByConv: new Map(),
  friendsData: { friends: [], incoming: [], outgoing: [] },
  contactSubTab: 'friends',
  discoverUsers: [],
  discoverQuery: '',
};

let typingStopTimer = null;
let isSendingTyping = false;
let discoverDebounce = null;
let chatSearchDebounce = null;
let deferredInstallPrompt = null;

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if (state.user) updateNavBadges();
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  if (state.user) updateNavBadges();
  showToast('Đã cài đặt ZChat thành ứng dụng! 🎉', 'success');
});

const appEl = document.getElementById('app');
const modalRoot = document.getElementById('modal-root');
const toastRoot = document.getElementById('toast-root');

const locket = createLocketController({
  getState: () => state,
  onToast: (msg, type) => showToast(msg, type),
  onOpenConversation: (convId) => openConversation(convId),
  onBadgeChange: () => {
    updateNavBadges();
  },
});

const callMgr = createCallController({
  getSocket: () => state.socket,
  onToast: (msg, type) => showToast(msg, type),
});

function hexToRgb(hex) {
  const clean = String(hex || '#0EA5E9').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return { r: 14, g: 165, b: 233 };
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

function darkenHex(hex, amount = 22) {
  const { r, g, b } = hexToRgb(hex);
  const clamp = (v) => Math.max(0, Math.min(255, v));
  return `#${[clamp(r - amount), clamp(g - amount), clamp(b - amount)].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

function applyAppearance() {
  const root = document.documentElement;
  root.setAttribute('data-theme', state.theme);
  root.setAttribute('data-surface', state.prefs.surfaceStyle || 'glass');
  root.setAttribute('data-bubble', state.prefs.bubbleStyle || 'zalo-soft');

  const brand = state.prefs.brandColor || '#0EA5E9';
  const accent = state.prefs.accentColor || '#8B5CF6';
  const { r, g, b } = hexToRgb(brand);
  const dark = state.theme === 'dark';

  root.style.setProperty('--brand', brand);
  root.style.setProperty('--brand-hover', darkenHex(brand, 20));
  root.style.setProperty('--brand-accent', accent);
  root.style.setProperty('--brand-soft', `rgba(${r}, ${g}, ${b}, ${dark ? 0.2 : 0.13})`);
  root.style.setProperty('--brand-soft-2', `rgba(${r}, ${g}, ${b}, ${dark ? 0.28 : 0.2})`);
  root.style.setProperty('--brand-glow', `rgba(${r}, ${g}, ${b}, 0.3)`);

  if (state.prefs.bubbleStyle === 'zalo-soft') {
    root.style.setProperty('--bubble-me', `rgba(${r}, ${g}, ${b}, ${dark ? 0.25 : 0.17})`);
    root.style.setProperty('--bubble-me-text', dark ? '#eef7ff' : '#0b2438');
    root.style.setProperty('--bubble-me-border', `rgba(${r}, ${g}, ${b}, ${dark ? 0.36 : 0.28})`);
  } else if (state.prefs.bubbleStyle === 'messenger') {
    root.style.setProperty('--bubble-me', brand);
    root.style.setProperty('--bubble-me-text', '#ffffff');
    root.style.setProperty('--bubble-me-border', 'transparent');
  } else {
    root.style.setProperty('--bubble-me', 'transparent');
    root.style.setProperty('--bubble-me-text', dark ? '#eef4fc' : '#0f1c2e');
    root.style.setProperty('--bubble-me-border', brand);
  }

  localStorage.setItem('zchat_theme', state.theme);
  localStorage.setItem('zchat_prefs', JSON.stringify(state.prefs));
}

function showToast(message, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'error' : type === 'success' ? 'success' : ''}`;
  el.textContent = message;
  toastRoot.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 3000);
}

function getActiveConv() {
  return state.conversations.find((c) => c.id === state.activeConvId) || null;
}

function totalUnreadCount() {
  return state.conversations.reduce((sum, c) => sum + (c.unreadCount || 0), 0);
}

function groupUnreadCount() {
  return state.conversations.filter((c) => c.type === 'group').reduce((sum, c) => sum + (c.unreadCount || 0), 0);
}

function incomingRequestCount() {
  return state.friendsData.incoming.length;
}

function formatConvPreview(conv) {
  const typingMap = state.typingByConv.get(conv.id);
  if (typingMap && typingMap.size > 0) {
    const names = [...typingMap.values()].map((t) => t.displayName);
    return { text: conv.type === 'group' ? `${names[0]} đang nhập...` : 'Đang nhập...', typing: true };
  }
  const msg = conv.lastMessage;
  if (!msg) return { text: 'Bắt đầu cuộc trò chuyện', typing: false };
  if (msg.isRecalled) return { text: 'Tin nhắn đã bị thu hồi', typing: false };
  if (msg.type === 'system') return { text: msg.content, typing: false };

  const prefix = msg.senderId === state.user?.id
    ? 'Bạn: '
    : (conv.type === 'group' && msg.sender ? `${msg.sender.displayName.split(' ').slice(-1)[0]}: ` : '');

  if (msg.type === 'image') return { text: `${prefix}[Hình ảnh]${msg.content ? ' ' + msg.content : ''}`, typing: false };
  if (msg.type === 'file') return { text: `${prefix}[Tệp] ${msg.attachmentName || ''}`, typing: false };
  return { text: `${prefix}${msg.content}`, typing: false };
}

function groupReactions(reactions) {
  const map = new Map();
  for (const r of reactions || []) {
    if (!map.has(r.emoji)) map.set(r.emoji, { emoji: r.emoji, count: 0, users: [], mine: false });
    const g = map.get(r.emoji);
    g.count += 1;
    g.users.push(r.displayName);
    if (r.userId === state.user?.id) g.mine = true;
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

function scrollMessagesToBottom(smooth = false) {
  const el = document.getElementById('messages-scroll');
  if (!el) return;
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
}

function isNearBottom(el) {
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 140;
}

// ==================== SOCKET ====================

function disconnectSocket() {
  if (state.socket) {
    state.socket.disconnect();
    state.socket = null;
  }
}

function connectSocket() {
  disconnectSocket();
  const token = getToken();
  if (!token || typeof window.io !== 'function') return;

  const socket = window.io({ auth: { token } });
  state.socket = socket;

  socket.on('message:new', (msg) => {
    const convId = msg.conversationId;
    const conv = state.conversations.find((c) => c.id === convId);
    const msgs = state.messagesByConv.get(convId);

    const scrollEl = document.getElementById('messages-scroll');
    const shouldStick = convId === state.activeConvId && (isNearBottom(scrollEl) || msg.senderId === state.user?.id);

    if (msgs && !msgs.some((m) => m.id === msg.id)) {
      msgs.push(msg);
    }

    if (conv) {
      conv.lastMessage = msg;
      conv.updatedAt = msg.createdAt;
      const isMe = msg.senderId === state.user?.id;
      const viewingNow = convId === state.activeConvId && (!document.hidden || state.mobileChatOpen);
      if (isMe || viewingNow) {
        conv.unreadCount = 0;
        if (!isMe && msg.type !== 'system') {
          markConversationRead(convId, msg.id);
        }
      } else if (msg.type !== 'system') {
        conv.unreadCount = (conv.unreadCount || 0) + 1;
      }

      const tm = state.typingByConv.get(convId);
      if (tm && msg.senderId && tm.has(msg.senderId)) {
        clearTimeout(tm.get(msg.senderId).timer);
        tm.delete(msg.senderId);
      }

      sortConversations();
      if (!isMe && msg.type !== 'system' && state.sound && !conv.muted && !viewingNow) {
        playNotifySound();
      }
    } else {
      loadConversations();
    }

    if (convId === state.activeConvId && (msg.type === 'image' || msg.type === 'file')) {
      loadConversationMedia(convId);
    }
    if (state.railTab === 'vault' && (msg.type === 'image' || msg.type === 'file')) {
      loadVaultMedia();
    }

    updateNavBadges();
    updateSidebarList();
    if (convId === state.activeConvId) {
      updateMessagesView();
      if (shouldStick) scrollMessagesToBottom(true);
    }
  });

  socket.on('message:recalled', ({ conversationId, messageId }) => {
    const msgs = state.messagesByConv.get(conversationId);
    if (msgs) {
      const m = msgs.find((x) => x.id === messageId);
      if (m) {
        m.isRecalled = true;
        m.content = '';
        m.attachmentUrl = null;
        m.attachmentName = null;
        m.reactions = [];
      }
    }
    const conv = state.conversations.find((c) => c.id === conversationId);
    if (conv && conv.lastMessage?.id === messageId) {
      conv.lastMessage = { ...conv.lastMessage, isRecalled: true, content: '' };
    }
    if (conv && conv.pinnedMessage?.id === messageId) {
      conv.pinnedMessage = null;
    }
    updateSidebarList();
    if (conversationId === state.activeConvId) {
      updateMessagesView();
      updatePinnedBar();
      loadConversationMedia(conversationId);
    }
  });

  socket.on('message:reaction', ({ conversationId, messageId, reactions }) => {
    const msgs = state.messagesByConv.get(conversationId);
    if (msgs) {
      const m = msgs.find((x) => x.id === messageId);
      if (m) m.reactions = reactions;
    }
    if (conversationId === state.activeConvId) {
      updateMessagesView();
    }
  });

  socket.on('message:read', ({ conversationId, userId, messageId }) => {
    const conv = state.conversations.find((c) => c.id === conversationId);
    if (!conv) return;
    const member = conv.members.find((m) => m.id === userId);
    if (member && messageId > (member.lastReadMessageId || 0)) {
      member.lastReadMessageId = messageId;
    }
    if (userId === state.user?.id) {
      conv.lastReadMessageId = Math.max(conv.lastReadMessageId || 0, messageId);
      conv.unreadCount = 0;
      updateNavBadges();
      updateSidebarList();
    }
    if (conversationId === state.activeConvId) {
      updateMessagesView();
    }
  });

  socket.on('typing:update', ({ conversationId, userId, displayName, isTyping }) => {
    if (!state.typingByConv.has(conversationId)) {
      state.typingByConv.set(conversationId, new Map());
    }
    const map = state.typingByConv.get(conversationId);
    if (map.has(userId)) {
      clearTimeout(map.get(userId).timer);
    }
    if (isTyping) {
      const timer = setTimeout(() => {
        map.delete(userId);
        updateSidebarList();
        if (conversationId === state.activeConvId) updateTypingRow();
      }, 4500);
      map.set(userId, { displayName, timer });
    } else {
      map.delete(userId);
    }
    updateSidebarList();
    if (conversationId === state.activeConvId) updateTypingRow();
  });

  socket.on('presence:update', ({ userId, online, lastSeenAt }) => {
    for (const conv of state.conversations) {
      for (const m of conv.members) {
        if (m.id === userId) {
          m.online = online;
          m.lastSeenAt = lastSeenAt;
        }
      }
      if (conv.otherUser && conv.otherUser.id === userId) {
        conv.otherUser.online = online;
        conv.otherUser.lastSeenAt = lastSeenAt;
      }
    }
    for (const f of state.friendsData.friends) {
      if (f.id === userId) {
        f.online = online;
        f.lastSeenAt = lastSeenAt;
      }
    }
    updateSidebarList();
    updateChatHeader();
    if (state.showInfoPanel) updateInfoPanel();
  });

  socket.on('conversation:updated', (conv) => {
    upsertConversation(conv);
    updateNavBadges();
    updateSidebarList();
    if (conv.id === state.activeConvId) {
      updateChatHeader();
      updatePinnedBar();
      renderComposer();
      if (state.showInfoPanel) updateInfoPanel();
    }
  });

  socket.on('conversation:removed', ({ conversationId }) => {
    state.conversations = state.conversations.filter((c) => c.id !== conversationId);
    state.messagesByConv.delete(conversationId);
    if (state.activeConvId === conversationId) {
      state.activeConvId = null;
      state.mobileChatOpen = false;
      renderWorkspace();
    } else {
      updateSidebarList();
    }
    updateNavBadges();
  });

  socket.on('friend:update', async () => {
    await loadFriends();
    if (state.railTab === 'contacts') updateSidebarList();
    if (state.contactSubTab === 'discover' && state.railTab === 'contacts') {
      await loadDiscoverUsers(state.discoverQuery);
    }
    updateNavBadges();
  });

  socket.on('user:updated', (updatedUser) => {
    if (state.user && state.user.id === updatedUser.id) {
      state.user = updatedUser;
    }
    for (const conv of state.conversations) {
      for (const m of conv.members) {
        if (m.id === updatedUser.id) Object.assign(m, updatedUser);
      }
      if (conv.otherUser && conv.otherUser.id === updatedUser.id) {
        Object.assign(conv.otherUser, updatedUser);
        conv.name = updatedUser.displayName;
        conv.avatarColor = updatedUser.avatarColor;
        conv.avatarUrl = updatedUser.avatarUrl;
      }
    }
    updateNavBadges();
    updateSidebarList();
    updateChatHeader();
    if (state.showInfoPanel) updateInfoPanel();
  });

  socket.on('moment:new', (moment) => locket.handleMomentNew(moment));
  socket.on('moment:reaction', (payload) => locket.handleMomentReaction(payload));
  socket.on('moment:deleted', (payload) => locket.handleMomentDeleted(payload));

  socket.on('call:incoming', (payload) => callMgr.handleIncoming(payload));
  socket.on('call:answered', (payload) => callMgr.handleAnswered(payload));
  socket.on('call:ice', (payload) => callMgr.handleIce(payload));
  socket.on('call:rejected', (payload) => callMgr.handleRejected(payload));
  socket.on('call:ended', () => callMgr.handleEnded());
}

function sortConversations() {
  state.conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function upsertConversation(conv) {
  const idx = state.conversations.findIndex((c) => c.id === conv.id);
  if (idx >= 0) {
    state.conversations[idx] = conv;
  } else {
    state.conversations.push(conv);
  }
  sortConversations();
}

// ==================== DATA LOADERS ====================

async function loadConversations() {
  const data = await api('/api/conversations');
  state.conversations = data.conversations || [];
  sortConversations();
}

async function loadFriends() {
  const data = await api('/api/friends');
  state.friendsData = data;
}

async function loadDiscoverUsers(query = '') {
  const data = await api(`/api/users/search?q=${encodeURIComponent(query)}`);
  state.discoverUsers = data.users || [];
  if (state.railTab === 'contacts' && state.contactSubTab === 'discover') {
    updateSidebarList();
  }
}

async function loadVaultMedia() {
  state.vaultLoading = true;
  if (state.railTab === 'vault') updateSidebarList();
  try {
    const [mediaRes, savedRes] = await Promise.all([
      api('/api/media/all'),
      api('/api/saved-messages'),
    ]);
    state.vaultItems = mediaRes.items || [];
    state.savedItems = savedRes.items || [];
  } catch {
    state.vaultItems = [];
    state.savedItems = [];
  } finally {
    state.vaultLoading = false;
    if (state.railTab === 'vault') updateSidebarList();
  }
}

async function loadBlockedUsers() {
  try {
    const data = await api('/api/blocks');
    state.blockedUsers = data.users || [];
  } catch {
    state.blockedUsers = [];
  }
  if (state.railTab === 'contacts' && state.contactSubTab === 'blocked') {
    updateSidebarList();
  }
}

async function loadMessages(convId, before = 0) {
  const data = await api(`/api/conversations/${convId}/messages?limit=40${before ? `&before=${before}` : ''}`);
  if (before) {
    const current = state.messagesByConv.get(convId) || [];
    state.messagesByConv.set(convId, [...data.messages, ...current]);
  } else {
    state.messagesByConv.set(convId, data.messages || []);
  }
  state.hasMoreByConv.set(convId, Boolean(data.hasMore));
}

async function loadConversationMedia(convId) {
  try {
    const data = await api(`/api/conversations/${convId}/media`);
    state.mediaByConv.set(convId, data);
    if (convId === state.activeConvId && state.showInfoPanel) updateInfoPanel();
  } catch {
    // ignore
  }
}

async function markConversationRead(convId, messageId) {
  const conv = state.conversations.find((c) => c.id === convId);
  if (conv) {
    conv.unreadCount = 0;
    if (messageId) conv.lastReadMessageId = Math.max(conv.lastReadMessageId || 0, messageId);
  }
  try {
    await api(`/api/conversations/${convId}/read`, {
      method: 'POST',
      body: { messageId: messageId || 0 },
    });
  } catch {
    // ignore
  }
}

async function openConversation(convId) {
  state.activeConvId = convId;
  if (state.railTab !== 'groups') state.railTab = 'chats';
  state.mobileChatOpen = true;
  state.replyToMsg = null;
  state.showEmojiPicker = false;
  state.openReactionMsgId = null;
  state.showChatSearch = false;
  state.chatSearchQuery = '';
  state.chatSearchHits = [];

  if (!state.messagesByConv.has(convId)) {
    await loadMessages(convId);
  }
  renderWorkspace();
  scrollMessagesToBottom(false);

  const msgs = state.messagesByConv.get(convId) || [];
  const lastId = msgs.length > 0 ? msgs[msgs.length - 1].id : 0;
  if (lastId > 0) {
    await markConversationRead(convId, lastId);
  }
  updateNavBadges();
  updateSidebarList();
  loadConversationMedia(convId);
  setTimeout(() => document.getElementById('composer-input')?.focus(), 50);
}

async function startDirectChat(userId) {
  try {
    const data = await api('/api/conversations/direct', {
      method: 'POST',
      body: { userId },
    });
    upsertConversation(data.conversation);
    await openConversation(data.conversation.id);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ==================== AUTH FLOW ====================

async function enterApp(user) {
  state.user = user;
  await Promise.all([loadConversations(), loadFriends()]);
  connectSocket();
  if (window.innerWidth > 820 && !state.activeConvId && state.conversations.length > 0) {
    state.activeConvId = state.conversations[0].id;
    await loadMessages(state.activeConvId);
    const msgs = state.messagesByConv.get(state.activeConvId) || [];
    const lastId = msgs.length ? msgs[msgs.length - 1].id : 0;
    if (lastId) await markConversationRead(state.activeConvId, lastId);
    loadConversationMedia(state.activeConvId);
  }
  renderWorkspace();
  scrollMessagesToBottom(false);
}

function logout() {
  callMgr.endCall(true);
  locket.close();
  disconnectSocket();
  setToken('');
  state.user = null;
  state.conversations = [];
  state.activeConvId = null;
  state.messagesByConv.clear();
  state.mediaByConv.clear();
  state.typingByConv.clear();
  state.mobileChatOpen = false;
  state.authError = '';
  renderAuth();
}

// ==================== RENDER AUTH ====================

function renderAuth() {
  const isLogin = state.authMode === 'login';
  const isVerify = state.authMode === 'verify';

  appEl.innerHTML = `
    <div class="auth-screen">
      <div class="auth-shell">
        <div class="auth-hero">
          <div>
            <div class="brand-mark">
              <div class="brand-badge">Z</div>
              <span>ZChat</span>
            </div>
            <h1>Kết nối tức thì,<br/>nhắn tin mượt mà</h1>
            <p>Ứng dụng nhắn tin cá nhân thời gian thực kết hợp kính mờ hiện đại, thanh điều hướng tối ưu và khoảnh khắc Locket dành riêng cho điện thoại.</p>
            <div class="auth-features">
              <div class="auth-feature">⚡ Nhắn tin real-time, bong bóng dịu mắt kiểu Zalo</div>
              <div class="auth-feature">📧 Xác nhận email khi đăng ký, lưu trạng thái vĩnh viễn</div>
              <div class="auth-feature">📸 Chụp ảnh Locket tức thì trên điện thoại & bảng tin bạn bè</div>
              <div class="auth-feature">🎨 Tự do đổi màu sắc & ẩn/hiện nút thanh công cụ</div>
            </div>
          </div>
          <div style="font-size:12px;opacity:.76;position:relative;z-index:1;">
            Dữ liệu lưu cục bộ trên máy bằng SQLite.
          </div>
        </div>

        <div class="auth-card">
          ${isVerify ? `
            <div style="margin-bottom:18px;">
              <h2 style="font-size:21px;margin-bottom:6px;">Xác nhận Email</h2>
              <p style="font-size:13.5px;color:var(--text-secondary);">
                Nhập mã xác nhận 6 chữ số đã gửi tới <b>${escapeHtml(state.pendingVerifyEmail)}</b>. Sau khi xác nhận thành công, các lần đăng nhập sau sẽ không cần xác nhận lại nữa.
              </p>
            </div>

            ${state.pendingDevCode ? `
              <div style="margin-bottom:14px;padding:10px 12px;border-radius:11px;background:var(--brand-soft);color:var(--brand);font-size:13px;display:flex;align-items:center;justify-content:space-between;gap:8px;">
                <span>Mã xác nhận cục bộ: <strong style="letter-spacing:2px;font-size:15px;">${escapeHtml(state.pendingDevCode)}</strong></span>
                <button type="button" class="btn btn-soft btn-sm" id="btn-fill-otp">Điền nhanh</button>
              </div>
            ` : ''}

            ${state.authError ? `<div class="auth-error">${escapeHtml(state.authError)}</div>` : ''}

            <form id="verify-form">
              <div class="form-group">
                <label>Mã xác nhận (6 chữ số)</label>
                <input class="input" id="verify-code-input" name="code" placeholder="Nhập 6 chữ số..." maxlength="6" inputmode="numeric" pattern="\\d{6}" required style="letter-spacing:4px;font-weight:700;text-align:center;font-size:18px;" />
              </div>
              <button class="btn btn-primary btn-block" type="submit">Xác nhận & Đăng nhập</button>
            </form>

            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;font-size:13px;">
              <button type="button" class="btn btn-secondary btn-sm" id="btn-resend-code">Gửi lại mã</button>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-back-auth">Quay lại đăng nhập</button>
            </div>
          ` : `
            <div class="auth-tabs">
              <button class="auth-tab ${isLogin ? 'active' : ''}" data-auth-tab="login">Đăng nhập</button>
              <button class="auth-tab ${!isLogin ? 'active' : ''}" data-auth-tab="register">Tạo tài khoản</button>
            </div>

            ${state.authError ? `<div class="auth-error">${escapeHtml(state.authError)}</div>` : ''}

            <form id="auth-form">
              ${!isLogin ? `
                <div class="form-group">
                  <label>Tên hiển thị</label>
                  <input class="input" name="displayName" placeholder="Ví dụ: Nguyễn Minh" required minlength="2" maxlength="40" />
                </div>
                <div class="form-group">
                  <label>Email</label>
                  <input class="input" name="email" type="email" placeholder="example@gmail.com" required autocomplete="email" />
                </div>
                <div class="form-group">
                  <label>Tên đăng nhập</label>
                  <input class="input" name="username" placeholder="ví dụ: minhnguyen" required autocomplete="username" />
                </div>
              ` : `
                <div class="form-group">
                  <label>Email hoặc tên đăng nhập</label>
                  <input class="input" name="identifier" placeholder="Nhập email hoặc tên đăng nhập" required autocomplete="username" />
                </div>
              `}
              <div class="form-group">
                <label>Mật khẩu</label>
                <input class="input" name="password" type="password" placeholder="Tối thiểu 6 ký tự" required autocomplete="${isLogin ? 'current-password' : 'new-password'}" />
              </div>
              <button class="btn btn-primary btn-block" type="submit" style="margin-top:6px;">
                ${isLogin ? 'Đăng nhập vào ZChat' : 'Đăng ký & Nhận mã xác nhận Email'}
              </button>
            </form>
          `}
        </div>
      </div>
    </div>
  `;

  appEl.querySelectorAll('[data-auth-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.authMode = btn.dataset.authTab;
      state.authError = '';
      renderAuth();
    });
  });

  document.getElementById('btn-fill-otp')?.addEventListener('click', () => {
    const inp = document.getElementById('verify-code-input');
    if (inp) {
      inp.value = state.pendingDevCode;
      inp.focus();
    }
  });

  document.getElementById('btn-back-auth')?.addEventListener('click', () => {
    state.authMode = 'login';
    state.authError = '';
    state.pendingVerifyEmail = '';
    state.pendingDevCode = '';
    renderAuth();
  });

  document.getElementById('btn-resend-code')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/auth/resend-code', {
        method: 'POST',
        body: { email: state.pendingVerifyEmail },
      });
      state.pendingDevCode = res.devCode || '';
      state.authError = '';
      showToast('Đã gửi lại mã xác nhận mới!', 'success');
      renderAuth();
    } catch (err) {
      state.authError = err.message;
      renderAuth();
    }
  });

  document.getElementById('verify-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = String(new FormData(e.target).get('code') || '').trim();
    try {
      state.authError = '';
      const res = await api('/api/auth/verify-email', {
        method: 'POST',
        body: { email: state.pendingVerifyEmail, code },
      });
      state.pendingVerifyEmail = '';
      state.pendingDevCode = '';
      setToken(res.token);
      await enterApp(res.user);
      showToast('Xác nhận email thành công! Lần sau bạn có thể đăng nhập thẳng.', 'success');
    } catch (err) {
      state.authError = err.message;
      renderAuth();
    }
  });

  document.getElementById('auth-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);

    try {
      state.authError = '';
      if (isLogin) {
        const identifier = String(fd.get('identifier') || '').trim();
        const password = String(fd.get('password') || '');
        const res = await api('/api/auth/login', { method: 'POST', body: { identifier, password } });
        setToken(res.token);
        await enterApp(res.user);
      } else {
        const displayName = String(fd.get('displayName') || '').trim();
        const email = String(fd.get('email') || '').trim();
        const username = String(fd.get('username') || '').trim();
        const password = String(fd.get('password') || '');
        const res = await api('/api/auth/register', { method: 'POST', body: { displayName, email, username, password } });
        if (res.requiresVerification) {
          state.authMode = 'verify';
          state.pendingVerifyEmail = res.email;
          state.pendingDevCode = res.devCode || '';
          renderAuth();
        }
      }
    } catch (err) {
      if (err.data?.requiresVerification) {
        state.authMode = 'verify';
        state.pendingVerifyEmail = err.data.email;
        state.pendingDevCode = err.data.devCode || '';
        state.authError = '';
        renderAuth();
        return;
      }
      state.authError = err.message;
      renderAuth();
    }
  });
}

// ==================== RENDER WORKSPACE ====================

function switchSidebarTab(tab) {
  state.railTab = tab;
  state.sidebarQuery = '';
  updateNavBadges();
  renderSidebarHeader();
  updateSidebarList();
  if (tab === 'contacts' && state.contactSubTab === 'discover') {
    loadDiscoverUsers(state.discoverQuery);
  } else if (tab === 'vault') {
    loadVaultMedia();
  }
}

function renderWorkspace() {
  const conv = getActiveConv();
  const isTopNav = state.prefs.navLayout !== 'rail';

  appEl.innerHTML = `
    <div class="app-shell">
      ${isTopNav ? `<header class="topbar" id="topbar"></header>` : ''}
      <div class="workspace ${state.mobileChatOpen && conv ? 'mobile-chat-open' : ''}">
        ${!isTopNav ? `<nav class="rail" id="rail"></nav>` : ''}
        <aside class="sidebar">
          <div class="sidebar-header" id="sidebar-header"></div>
          <div class="sidebar-list" id="sidebar-list"></div>
        </aside>
        <main class="chat-pane" id="chat-pane"></main>
        ${conv && state.showInfoPanel ? `<aside class="info-panel" id="info-panel"></aside>` : ''}
        <nav class="mobile-bottom-nav" id="mobile-bottom-nav"></nav>
      </div>
    </div>
  `;

  if (isTopNav) renderTopbar();
  else renderRail();
  renderSidebarHeader();
  updateSidebarList();
  renderChatPane();
  renderMobileBottomNav();
  if (conv && state.showInfoPanel) updateInfoPanel();
}

function renderTopbar() {
  const topbar = document.getElementById('topbar');
  if (!topbar || !state.user) return;
  const items = state.prefs.toolbarItems || DEFAULT_PREFS.toolbarItems;
  const unread = totalUnreadCount();
  const grpUnread = groupUnreadCount();
  const reqs = incomingRequestCount();
  const locketUnread = locket.getUnseenCount();

  topbar.innerHTML = `
    <div class="topbar-brand">
      <div class="topbar-logo">Z</div>
      <span>ZChat</span>
    </div>

    <nav class="topbar-nav" aria-label="Điều hướng chính">
      ${items.chats ? `
        <button class="nav-pill ${state.railTab === 'chats' ? 'active' : ''}" data-nav-tab="chats">
          <span class="icon sm">${ICONS.chat}</span>
          <span>Tin nhắn</span>
          ${unread > 0 ? `<span class="nav-pill-badge">${unread > 99 ? '99+' : unread}</span>` : ''}
        </button>
      ` : ''}

      ${items.groups ? `
        <button class="nav-pill ${state.railTab === 'groups' ? 'active' : ''}" data-nav-tab="groups">
          <span class="icon sm">${ICONS.groups}</span>
          <span>Nhóm</span>
          ${grpUnread > 0 ? `<span class="nav-pill-badge">${grpUnread}</span>` : ''}
        </button>
      ` : ''}

      ${items.locket ? `
        <button class="nav-pill locket-pill" id="tb-open-locket" title="Khoảnh khắc Locket">
          <span class="icon sm">${ICONS.locket}</span>
          <span>Locket</span>
          ${locketUnread > 0 ? `<span class="nav-pill-badge">${locketUnread}</span>` : ''}
        </button>
      ` : ''}

      ${items.contacts ? `
        <button class="nav-pill ${state.railTab === 'contacts' ? 'active' : ''}" data-nav-tab="contacts">
          <span class="icon sm">${ICONS.contacts}</span>
          <span>Danh bạ</span>
          ${reqs > 0 ? `<span class="nav-pill-badge">${reqs}</span>` : ''}
        </button>
      ` : ''}

      ${items.vault ? `
        <button class="nav-pill ${state.railTab === 'vault' ? 'active' : ''}" data-nav-tab="vault">
          <span class="icon sm">${ICONS.vault}</span>
          <span>Kho chung</span>
        </button>
      ` : ''}
    </nav>

    <div class="topbar-right">
      ${deferredInstallPrompt ? `
        <button class="btn btn-soft btn-sm" id="btn-install-pwa" title="Cài đặt ZChat như ứng dụng">
          <span class="icon sm">${ICONS.download}</span>
          <span>Cài App</span>
        </button>
      ` : ''}
      <button class="icon-btn" id="btn-customize-ui" title="Tùy chỉnh giao diện & thanh công cụ">
        <span class="icon">${ICONS.palette}</span>
      </button>
      <button class="icon-btn" id="btn-toggle-sound" title="${state.sound ? 'Tắt âm thông báo' : 'Bật âm thông báo'}">
        <span class="icon">${state.sound ? ICONS.bell : ICONS.bellOff}</span>
      </button>
      <button class="icon-btn" id="btn-toggle-theme" title="${state.theme === 'dark' ? 'Chế độ sáng' : 'Chế độ tối'}">
        <span class="icon">${state.theme === 'dark' ? ICONS.sun : ICONS.moon}</span>
      </button>
      <button class="topbar-avatar-btn" id="btn-open-profile" title="Hồ sơ cá nhân">
        ${renderAvatar({ ...state.user, online: true }, 'sm', true)}
        <span class="tb-name">${escapeHtml(state.user.displayName)}</span>
      </button>
      <button class="icon-btn" id="btn-logout" title="Đăng xuất">
        <span class="icon">${ICONS.logout}</span>
      </button>
    </div>
  `;

  topbar.querySelectorAll('[data-nav-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchSidebarTab(btn.dataset.navTab));
  });
  document.getElementById('tb-open-locket')?.addEventListener('click', () => locket.open('camera'));
  bindUtilityButtons();
}

function renderRail() {
  const rail = document.getElementById('rail');
  if (!rail || !state.user) return;
  const items = state.prefs.toolbarItems || DEFAULT_PREFS.toolbarItems;
  const unread = totalUnreadCount();
  const grpUnread = groupUnreadCount();
  const reqs = incomingRequestCount();
  const locketUnread = locket.getUnseenCount();

  rail.innerHTML = `
    <button class="rail-avatar-btn" id="btn-open-profile" title="Hồ sơ cá nhân (${escapeHtml(state.user.displayName)})">
      ${renderAvatar({ ...state.user, online: true }, 'md', true)}
    </button>

    ${items.chats ? `
      <button class="rail-btn ${state.railTab === 'chats' ? 'active' : ''}" data-rail="chats" title="Tin nhắn">
        <span class="icon lg">${ICONS.chat}</span>
        ${unread > 0 ? `<span class="rail-badge">${unread > 99 ? '99+' : unread}</span>` : ''}
      </button>
    ` : ''}

    ${items.groups ? `
      <button class="rail-btn ${state.railTab === 'groups' ? 'active' : ''}" data-rail="groups" title="Nhóm chat">
        <span class="icon lg">${ICONS.groups}</span>
        ${grpUnread > 0 ? `<span class="rail-badge">${grpUnread}</span>` : ''}
      </button>
    ` : ''}

    ${items.locket ? `
      <button class="rail-btn" id="btn-open-locket" title="Khoảnh khắc (Locket)" style="color:#f59e0b;">
        <span class="icon lg">${ICONS.locket}</span>
        ${locketUnread > 0 ? `<span class="rail-badge">${locketUnread}</span>` : ''}
      </button>
    ` : ''}

    ${items.contacts ? `
      <button class="rail-btn ${state.railTab === 'contacts' ? 'active' : ''}" data-rail="contacts" title="Danh bạ & Kết bạn">
        <span class="icon lg">${ICONS.contacts}</span>
        ${reqs > 0 ? `<span class="rail-badge">${reqs}</span>` : ''}
      </button>
    ` : ''}

    ${items.vault ? `
      <button class="rail-btn ${state.railTab === 'vault' ? 'active' : ''}" data-rail="vault" title="Kho ảnh & tệp chung">
        <span class="icon lg">${ICONS.vault}</span>
      </button>
    ` : ''}

    <div class="rail-spacer"></div>

    <button class="rail-btn" id="btn-customize-ui" title="Tùy chỉnh giao diện">
      <span class="icon">${ICONS.palette}</span>
    </button>
    <button class="rail-btn" id="btn-toggle-sound" title="${state.sound ? 'Tắt âm thông báo' : 'Bật âm thông báo'}">
      <span class="icon">${state.sound ? ICONS.bell : ICONS.bellOff}</span>
    </button>
    <button class="rail-btn" id="btn-toggle-theme" title="${state.theme === 'dark' ? 'Chế độ sáng' : 'Chế độ tối'}">
      <span class="icon">${state.theme === 'dark' ? ICONS.sun : ICONS.moon}</span>
    </button>
    <button class="rail-btn" id="btn-logout" title="Đăng xuất">
      <span class="icon">${ICONS.logout}</span>
    </button>
  `;

  rail.querySelectorAll('[data-rail]').forEach((btn) => {
    btn.addEventListener('click', () => switchSidebarTab(btn.dataset.rail));
  });
  document.getElementById('btn-open-locket')?.addEventListener('click', () => locket.open('camera'));
  bindUtilityButtons();
}

function bindUtilityButtons() {
  document.getElementById('btn-install-pwa')?.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice.catch(() => null);
    if (choice?.outcome === 'accepted') {
      deferredInstallPrompt = null;
      updateNavBadges();
    }
  });
  document.getElementById('btn-open-profile')?.addEventListener('click', openProfileModal);
  document.getElementById('btn-customize-ui')?.addEventListener('click', openCustomizeModal);
  document.getElementById('btn-toggle-sound')?.addEventListener('click', () => {
    state.sound = !state.sound;
    localStorage.setItem('zchat_sound', state.sound ? 'on' : 'off');
    showToast(state.sound ? 'Đã bật âm thông báo' : 'Đã tắt âm thông báo');
    updateNavBadges();
  });
  document.getElementById('btn-toggle-theme')?.addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    applyAppearance();
    updateNavBadges();
  });
  document.getElementById('btn-logout')?.addEventListener('click', logout);
}

function renderMobileBottomNav() {
  const nav = document.getElementById('mobile-bottom-nav');
  if (!nav || !state.user) return;
  const items = state.prefs.toolbarItems || DEFAULT_PREFS.toolbarItems;
  const unread = totalUnreadCount();
  const reqs = incomingRequestCount();
  const locketUnread = locket.getUnseenCount();

  nav.innerHTML = `
    <button class="mbn-btn ${state.railTab === 'chats' ? 'active' : ''}" data-mbn="chats">
      <span class="icon">${ICONS.chat}</span>
      <span>Nhắn tin</span>
      ${unread > 0 ? `<span class="mbn-badge">${unread > 99 ? '99+' : unread}</span>` : ''}
    </button>

    ${items.groups ? `
      <button class="mbn-btn ${state.railTab === 'groups' ? 'active' : ''}" data-mbn="groups">
        <span class="icon">${ICONS.groups}</span>
        <span>Nhóm</span>
      </button>
    ` : ''}

    <button class="mbn-locket-btn" id="mbn-open-locket" title="Chụp khoảnh khắc Locket">
      <span class="icon lg">${ICONS.camera}</span>
      ${locketUnread > 0 ? `<span class="mbn-badge">${locketUnread}</span>` : ''}
    </button>

    <button class="mbn-btn ${state.railTab === 'contacts' ? 'active' : ''}" data-mbn="contacts">
      <span class="icon">${ICONS.contacts}</span>
      <span>Danh bạ</span>
      ${reqs > 0 ? `<span class="mbn-badge">${reqs}</span>` : ''}
    </button>

    ${items.vault ? `
      <button class="mbn-btn ${state.railTab === 'vault' ? 'active' : ''}" data-mbn="vault">
        <span class="icon">${ICONS.vault}</span>
        <span>Kho chung</span>
      </button>
    ` : ''}
  `;

  nav.querySelectorAll('[data-mbn]').forEach((btn) => {
    btn.addEventListener('click', () => switchSidebarTab(btn.dataset.mbn));
  });
  document.getElementById('mbn-open-locket')?.addEventListener('click', () => locket.open('camera'));
}

function updateNavBadges() {
  if (state.prefs.navLayout !== 'rail') renderTopbar();
  else renderRail();
  renderMobileBottomNav();
}

function renderSidebarHeader() {
  const header = document.getElementById('sidebar-header');
  if (!header) return;

  if (state.railTab === 'chats' || state.railTab === 'groups') {
    const isGroupsTab = state.railTab === 'groups';
    header.innerHTML = `
      <div class="sidebar-title-row">
        <div class="sidebar-title">${isGroupsTab ? 'Nhóm chat' : 'Tin nhắn'}</div>
        <div class="sidebar-actions">
          <button class="icon-btn" id="btn-add-friend" title="Tìm & kết bạn"><span class="icon">${ICONS.userPlus}</span></button>
          <button class="icon-btn" id="btn-create-group" title="Tạo nhóm chat"><span class="icon">${ICONS.groupPlus}</span></button>
          <button class="icon-btn" id="btn-mobile-customize" title="Tùy chỉnh giao diện"><span class="icon">${ICONS.palette}</span></button>
        </div>
      </div>
      <div class="search-box">
        <span class="icon">${ICONS.search}</span>
        <input id="sidebar-search" placeholder="${isGroupsTab ? 'Tìm nhóm chat...' : 'Tìm cuộc trò chuyện...'}" value="${escapeHtml(state.sidebarQuery)}" />
      </div>
      <div class="filter-tabs">
        <button class="filter-tab ${state.convFilter === 'all' ? 'active' : ''}" data-filter="all">Tất cả</button>
        <button class="filter-tab ${state.convFilter === 'unread' ? 'active' : ''}" data-filter="unread">Chưa đọc</button>
      </div>
    `;
    document.getElementById('sidebar-search')?.addEventListener('input', (e) => {
      state.sidebarQuery = e.target.value;
      updateSidebarList();
    });
    header.querySelectorAll('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.convFilter = btn.dataset.filter;
        header.querySelectorAll('[data-filter]').forEach((b) => b.classList.toggle('active', b === btn));
        updateSidebarList();
      });
    });
  } else if (state.railTab === 'vault') {
    header.innerHTML = `
      <div class="sidebar-title-row">
        <div class="sidebar-title">Kho ảnh & tệp chung</div>
        <div class="sidebar-actions">
          <button class="icon-btn" id="btn-refresh-vault" title="Làm mới"><span class="icon">${ICONS.undo}</span></button>
        </div>
      </div>
      <div class="search-box">
        <span class="icon">${ICONS.search}</span>
        <input id="vault-search" placeholder="Tìm theo tên tệp hoặc người gửi..." value="${escapeHtml(state.sidebarQuery)}" />
      </div>
      <div class="filter-tabs">
        <button class="filter-tab ${state.vaultFilter === 'all' ? 'active' : ''}" data-vfilter="all">Tất cả</button>
        <button class="filter-tab ${state.vaultFilter === 'image' ? 'active' : ''}" data-vfilter="image">Hình ảnh</button>
        <button class="filter-tab ${state.vaultFilter === 'file' ? 'active' : ''}" data-vfilter="file">Tệp tin</button>
        <button class="filter-tab ${state.vaultFilter === 'saved' ? 'active' : ''}" data-vfilter="saved">Đã lưu riêng</button>
      </div>
    `;
    document.getElementById('vault-search')?.addEventListener('input', (e) => {
      state.sidebarQuery = e.target.value;
      updateSidebarList();
    });
    document.getElementById('btn-refresh-vault')?.addEventListener('click', loadVaultMedia);
    header.querySelectorAll('[data-vfilter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.vaultFilter = btn.dataset.vfilter;
        header.querySelectorAll('[data-vfilter]').forEach((b) => b.classList.toggle('active', b === btn));
        updateSidebarList();
      });
    });
  } else {
    const reqs = incomingRequestCount();
    header.innerHTML = `
      <div class="sidebar-title-row">
        <div class="sidebar-title">Danh bạ</div>
        <div class="sidebar-actions">
          <button class="icon-btn" id="btn-create-group" title="Tạo nhóm chat"><span class="icon">${ICONS.groupPlus}</span></button>
        </div>
      </div>
      <div class="search-box">
        <span class="icon">${ICONS.search}</span>
        <input id="contact-search" placeholder="${state.contactSubTab === 'discover' ? 'Tìm theo tên hoặc @username...' : 'Tìm bạn bè...'}" value="${escapeHtml(state.contactSubTab === 'discover' ? state.discoverQuery : state.sidebarQuery)}" />
      </div>
      <div class="filter-tabs">
        <button class="filter-tab ${state.contactSubTab === 'friends' ? 'active' : ''}" data-ctab="friends">Bạn bè (${state.friendsData.friends.length})</button>
        <button class="filter-tab ${state.contactSubTab === 'requests' ? 'active' : ''}" data-ctab="requests">Lời mời${reqs ? ` (${reqs})` : ''}</button>
        <button class="filter-tab ${state.contactSubTab === 'discover' ? 'active' : ''}" data-ctab="discover">Tìm mới</button>
        <button class="filter-tab ${state.contactSubTab === 'blocked' ? 'active' : ''}" data-ctab="blocked">Đã chặn</button>
      </div>
    `;
    document.getElementById('contact-search')?.addEventListener('input', (e) => {
      const val = e.target.value;
      if (state.contactSubTab === 'discover') {
        state.discoverQuery = val;
        clearTimeout(discoverDebounce);
        discoverDebounce = setTimeout(() => loadDiscoverUsers(val), 220);
      } else {
        state.sidebarQuery = val;
        updateSidebarList();
      }
    });
    header.querySelectorAll('[data-ctab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.contactSubTab = btn.dataset.ctab;
        renderSidebarHeader();
        updateSidebarList();
        if (state.contactSubTab === 'discover') {
          loadDiscoverUsers(state.discoverQuery);
        } else if (state.contactSubTab === 'blocked') {
          loadBlockedUsers();
        }
      });
    });
  }

  document.getElementById('btn-add-friend')?.addEventListener('click', () => {
    state.contactSubTab = 'discover';
    switchSidebarTab('contacts');
  });
  document.getElementById('btn-create-group')?.addEventListener('click', openCreateGroupModal);
  document.getElementById('btn-mobile-customize')?.addEventListener('click', openCustomizeModal);
}

function updateSidebarList() {
  const list = document.getElementById('sidebar-list');
  if (!list) return;

  if (state.railTab === 'chats' || state.railTab === 'groups') {
    const isGroupsTab = state.railTab === 'groups';
    const q = state.sidebarQuery.trim().toLowerCase();
    const items = state.conversations.filter((c) => {
      if (isGroupsTab && c.type !== 'group') return false;
      if (state.convFilter === 'unread' && !c.unreadCount) return false;
      if (q && !c.name.toLowerCase().includes(q)) return false;
      return true;
    });

    if (items.length === 0) {
      list.innerHTML = `<div class="empty-list">${isGroupsTab ? 'Chưa có nhóm chat nào phù hợp' : (state.convFilter === 'unread' ? 'Không có tin nhắn chưa đọc 🎉' : 'Chưa có cuộc trò chuyện nào')}</div>`;
      return;
    }

    list.innerHTML = items.map((c) => {
      const isOnline = c.type === 'direct' && Boolean(c.otherUser?.online);
      const preview = formatConvPreview(c);
      const active = c.id === state.activeConvId;
      const unread = c.unreadCount || 0;
      const timeLabel = formatShortRelative(c.lastMessage?.createdAt || c.updatedAt);

      return `
        <div class="conv-item ${active ? 'active' : ''} ${unread > 0 ? 'unread' : ''}" data-conv-id="${c.id}">
          ${renderAvatar({ displayName: c.name, avatarColor: c.avatarColor, avatarUrl: c.avatarUrl, online: isOnline }, 'md', c.type === 'direct')}
          <div class="conv-meta">
            <div class="conv-top">
              <div class="conv-name">${escapeHtml(c.name)}</div>
              <div class="conv-time">${escapeHtml(timeLabel)}</div>
            </div>
            <div class="conv-bottom">
              <div class="conv-preview ${preview.typing ? 'typing' : ''}">${escapeHtml(preview.text)}</div>
              ${unread > 0 ? `<span class="unread-pill ${c.muted ? 'muted' : ''}">${unread > 99 ? '99+' : unread}</span>` : ''}
            </div>
          </div>
        </div>
      `;
    }).join('');

    list.querySelectorAll('[data-conv-id]').forEach((el) => {
      el.addEventListener('click', () => openConversation(Number(el.dataset.convId)));
    });
    return;
  }

  if (state.railTab === 'vault') {
    if (state.vaultLoading) {
      list.innerHTML = `<div class="empty-list">Đang tải kho lưu trữ...</div>`;
      return;
    }
    const q = state.sidebarQuery.trim().toLowerCase();

    if (state.vaultFilter === 'saved') {
      const saved = state.savedItems.filter((it) => {
        if (!q) return true;
        const m = it.message;
        const hay = `${m.content || ''} ${m.attachmentName || ''} ${m.sender?.displayName || ''} ${it.convName || ''}`.toLowerCase();
        return hay.includes(q);
      });
      if (saved.length === 0) {
        list.innerHTML = `<div class="empty-list">Chưa có tin nhắn nào trong kho lưu trữ riêng.<br/>Hãy rê chuột vào tin nhắn bất kỳ và bấm biểu tượng <b>Lưu</b>.</div>`;
        return;
      }
      list.innerHTML = `<div class="saved-list">
        ${saved.map((it) => {
          const m = it.message;
          return `
            <div class="saved-card">
              <div class="saved-card-top">
                <span><span class="saved-card-sender">${escapeHtml(m.sender?.displayName || 'Hệ thống')}</span> · ${escapeHtml(it.convName)}</span>
                <button class="icon-btn" data-remove-saved="${it.savedId}" title="Bỏ khỏi kho lưu trữ" style="width:24px;height:24px;"><span class="icon sm">${ICONS.x}</span></button>
              </div>
              ${m.type === 'image' ? `<img class="saved-card-img" src="${escapeHtml(m.attachmentUrl)}" data-lightbox-src="${escapeHtml(m.attachmentUrl)}" alt="" />` : ''}
              ${m.type === 'file' ? `<a class="file-row" href="${escapeHtml(m.attachmentUrl)}" target="_blank" download="${escapeHtml(m.attachmentName || 'file')}"><span class="icon sm" style="color:var(--brand)">${ICONS.file}</span><span class="file-row-name">${escapeHtml(m.attachmentName || 'Tệp')}</span></a>` : ''}
              ${m.content ? `<div class="saved-card-body">${escapeHtml(m.content)}</div>` : ''}
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;color:var(--text-muted);">
                <span>${formatShortRelative(m.createdAt)}</span>
                <button class="btn btn-soft btn-sm" style="padding:3px 9px;font-size:11.5px;" data-open-saved-conv="${m.conversationId}">Mở đoạn chat</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>`;

      list.querySelectorAll('[data-lightbox-src]').forEach((el) => {
        el.addEventListener('click', () => openLightbox(el.dataset.lightboxSrc));
      });
      list.querySelectorAll('[data-remove-saved]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api(`/api/saved-messages/${btn.dataset.removeSaved}`, { method: 'DELETE' });
          state.savedItems = state.savedItems.filter((x) => x.savedId !== Number(btn.dataset.removeSaved));
          updateSidebarList();
          showToast('Đã bỏ khỏi kho lưu trữ riêng');
        });
      });
      list.querySelectorAll('[data-open-saved-conv]').forEach((btn) => {
        btn.addEventListener('click', () => openConversation(Number(btn.dataset.openSavedConv)));
      });
      return;
    }

    const filtered = state.vaultItems.filter((item) => {
      if (state.vaultFilter !== 'all' && item.type !== state.vaultFilter) return false;
      if (q) {
        const hay = `${item.name || ''} ${item.senderName || ''} ${item.convName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      list.innerHTML = `<div class="empty-list">Chưa có ảnh hoặc tệp nào được chia sẻ.</div>`;
      return;
    }

    const images = filtered.filter((x) => x.type === 'image');
    const files = filtered.filter((x) => x.type === 'file');
    let html = '';

    if (images.length > 0) {
      html += `<div class="section-label">Hình ảnh (${images.length})</div>`;
      html += `<div class="vault-grid">
        ${images.map((img) => `
          <div class="vault-thumb" data-lightbox-src="${escapeHtml(img.url)}" title="${escapeHtml(img.senderName)} · ${escapeHtml(formatShortRelative(img.createdAt))}">
            <img src="${escapeHtml(img.url)}" alt="${escapeHtml(img.name || '')}" loading="lazy" />
            <div class="vault-thumb-cap">${escapeHtml(img.senderName)}</div>
          </div>
        `).join('')}
      </div>`;
    }

    if (files.length > 0) {
      html += `<div class="section-label">Tệp đính kèm (${files.length})</div>`;
      html += files.map((f) => `
        <a class="file-row" href="${escapeHtml(f.url)}" target="_blank" download="${escapeHtml(f.name || 'file')}">
          <span class="icon sm" style="color:var(--brand)">${ICONS.file}</span>
          <div class="file-row-info">
            <div class="file-row-name">${escapeHtml(f.name || 'Tệp')}</div>
            <div class="file-row-size">${escapeHtml(f.senderName)} · ${escapeHtml(formatBytes(f.size))}</div>
          </div>
        </a>
      `).join('');
    }

    list.innerHTML = html;
    list.querySelectorAll('[data-lightbox-src]').forEach((el) => {
      el.addEventListener('click', () => openLightbox(el.dataset.lightboxSrc));
    });
    return;
  }

  if (state.contactSubTab === 'friends') {
    const q = state.sidebarQuery.trim().toLowerCase();
    const friends = state.friendsData.friends.filter((f) => {
      if (!q) return true;
      return f.displayName.toLowerCase().includes(q)
        || f.username.toLowerCase().includes(q)
        || (f.nickname && f.nickname.toLowerCase().includes(q));
    });
    if (friends.length === 0) {
      list.innerHTML = `<div class="empty-list">Chưa có bạn bè. Hãy chuyển sang mục <b>Tìm mới</b> để kết bạn!</div>`;
      return;
    }
    list.innerHTML = friends.map((f) => `
      <div class="contact-row">
        ${renderAvatar(f, 'md', true)}
        <div class="contact-info">
          <div class="contact-name">${escapeHtml(f.nickname || f.displayName)}${f.nickname ? ` <span style="font-weight:400;font-size:11.5px;color:var(--text-muted);">(${escapeHtml(f.displayName)})</span>` : ''}</div>
          <div class="contact-sub">${f.online ? 'Đang hoạt động' : escapeHtml(formatLastSeen(f.lastSeenAt))}</div>
        </div>
        <div class="contact-actions">
          <button class="icon-btn" data-nick-user="${f.id}" data-nick-val="${escapeHtml(f.nickname || '')}" data-nick-name="${escapeHtml(f.displayName)}" title="Đặt biệt danh" style="width:30px;height:30px;"><span class="icon sm">${ICONS.edit}</span></button>
          <button class="btn btn-soft btn-sm" data-msg-user="${f.id}">Nhắn tin</button>
          <button class="icon-btn" data-unfriend-user="${f.id}" data-unfriend-name="${escapeHtml(f.displayName)}" title="Xóa bạn bè" style="width:30px;height:30px;color:var(--danger);"><span class="icon sm">${ICONS.userMinus}</span></button>
        </div>
      </div>
    `).join('');
    list.querySelectorAll('[data-msg-user]').forEach((b) => {
      b.addEventListener('click', () => startDirectChat(Number(b.dataset.msgUser)));
    });
    list.querySelectorAll('[data-nick-user]').forEach((b) => {
      b.addEventListener('click', () => openNicknameModal(Number(b.dataset.nickUser), b.dataset.nickName, b.dataset.nickVal));
    });
    list.querySelectorAll('[data-unfriend-user]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm(`Bạn có chắc muốn xóa kết bạn với ${b.dataset.unfriendName}?`)) return;
        try {
          await api(`/api/friends/${b.dataset.unfriendUser}`, { method: 'DELETE' });
          showToast('Đã xóa bạn bè');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
    return;
  }

  if (state.contactSubTab === 'requests') {
    const { incoming, outgoing } = state.friendsData;
    if (incoming.length === 0 && outgoing.length === 0) {
      list.innerHTML = `<div class="empty-list">Không có lời mời kết bạn nào.</div>`;
      return;
    }
    let html = '';
    if (incoming.length > 0) {
      html += `<div class="section-label">Lời mời đã nhận (${incoming.length})</div>`;
      html += incoming.map((r) => `
        <div class="contact-row">
          ${renderAvatar(r.user, 'md', true)}
          <div class="contact-info">
            <div class="contact-name">${escapeHtml(r.user.displayName)}</div>
            <div class="contact-sub">@${escapeHtml(r.user.username)}</div>
          </div>
          <div class="contact-actions">
            <button class="btn btn-primary btn-sm" data-accept-req="${r.id}">Đồng ý</button>
            <button class="btn btn-secondary btn-sm" data-reject-req="${r.id}">Từ chối</button>
          </div>
        </div>
      `).join('');
    }
    if (outgoing.length > 0) {
      html += `<div class="section-label">Lời mời đã gửi (${outgoing.length})</div>`;
      html += outgoing.map((r) => `
        <div class="contact-row">
          ${renderAvatar(r.user, 'md', true)}
          <div class="contact-info">
            <div class="contact-name">${escapeHtml(r.user.displayName)}</div>
            <div class="contact-sub">@${escapeHtml(r.user.username)}</div>
          </div>
          <div class="contact-actions">
            <button class="btn btn-secondary btn-sm" data-cancel-req="${r.id}">Thu hồi</button>
          </div>
        </div>
      `).join('');
    }
    list.innerHTML = html;
    list.querySelectorAll('[data-accept-req]').forEach((b) => {
      b.addEventListener('click', async () => {
        await api(`/api/friends/requests/${b.dataset.acceptReq}/respond`, { method: 'POST', body: { action: 'accept' } });
        showToast('Đã đồng ý kết bạn!', 'success');
      });
    });
    list.querySelectorAll('[data-reject-req]').forEach((b) => {
      b.addEventListener('click', async () => {
        await api(`/api/friends/requests/${b.dataset.rejectReq}/respond`, { method: 'POST', body: { action: 'reject' } });
      });
    });
    list.querySelectorAll('[data-cancel-req]').forEach((b) => {
      b.addEventListener('click', async () => {
        await api(`/api/friends/requests/${b.dataset.cancelReq}`, { method: 'DELETE' });
      });
    });
    return;
  }

  if (state.contactSubTab === 'blocked') {
    if (state.blockedUsers.length === 0) {
      list.innerHTML = `<div class="empty-list">Bạn chưa chặn người dùng nào.</div>`;
      return;
    }
    list.innerHTML = state.blockedUsers.map((u) => `
      <div class="contact-row">
        ${renderAvatar(u, 'md', false)}
        <div class="contact-info">
          <div class="contact-name">${escapeHtml(u.displayName)}</div>
          <div class="contact-sub">@${escapeHtml(u.username)} · Đã chặn</div>
        </div>
        <div class="contact-actions">
          <button class="btn btn-secondary btn-sm" data-unblock-user="${u.id}">Bỏ chặn</button>
        </div>
      </div>
    `).join('');
    list.querySelectorAll('[data-unblock-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/blocks/${btn.dataset.unblockUser}`, { method: 'DELETE' });
        showToast('Đã bỏ chặn người dùng', 'success');
        await loadBlockedUsers();
      });
    });
    return;
  }

  if (state.discoverUsers.length === 0) {
    list.innerHTML = `<div class="empty-list">Không tìm thấy người dùng phù hợp.</div>`;
    return;
  }
  list.innerHTML = state.discoverUsers.map((u) => {
    const rel = u.relationship?.status || 'none';
    let actionHtml = `<button class="btn btn-soft btn-sm" data-send-req="${u.id}">Kết bạn</button>`;
    if (rel === 'friends') actionHtml = `<button class="btn btn-secondary btn-sm" data-msg-user="${u.id}">Nhắn tin</button>`;
    if (rel === 'outgoing') actionHtml = `<button class="btn btn-secondary btn-sm" disabled>Đã gửi</button>`;
    if (rel === 'incoming') actionHtml = `<button class="btn btn-primary btn-sm" data-accept-req="${u.relationship.requestId}">Đồng ý</button>`;
    return `
      <div class="contact-row">
        ${renderAvatar(u, 'md', true)}
        <div class="contact-info">
          <div class="contact-name">${escapeHtml(u.displayName)}</div>
          <div class="contact-sub">@${escapeHtml(u.username)}${u.bio ? ' · ' + escapeHtml(u.bio) : ''}</div>
        </div>
        <div class="contact-actions">${actionHtml}</div>
      </div>
    `;
  }).join('');

  list.querySelectorAll('[data-send-req]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api('/api/friends/request', { method: 'POST', body: { userId: Number(b.dataset.sendReq) } });
        showToast('Đã gửi lời mời kết bạn!', 'success');
        await loadDiscoverUsers(state.discoverQuery);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
  list.querySelectorAll('[data-msg-user]').forEach((b) => {
    b.addEventListener('click', () => startDirectChat(Number(b.dataset.msgUser)));
  });
  list.querySelectorAll('[data-accept-req]').forEach((b) => {
    b.addEventListener('click', async () => {
      await api(`/api/friends/requests/${b.dataset.acceptReq}/respond`, { method: 'POST', body: { action: 'accept' } });
      showToast('Đã trở thành bạn bè!', 'success');
    });
  });
}

// ==================== CHAT PANE ====================

function renderChatPane() {
  const pane = document.getElementById('chat-pane');
  if (!pane) return;
  const conv = getActiveConv();

  if (!conv) {
    pane.innerHTML = `
      <div class="welcome-screen">
        <div class="welcome-icon">${ICONS.chat}</div>
        <h2>Chào mừng đến với ZChat!</h2>
        <p>Chọn một cuộc trò chuyện bên trái hoặc tạo nhóm chat mới để bắt đầu nhắn tin thời gian thực.</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;">
          <button class="btn btn-primary" id="welcome-new-group"><span class="icon sm">${ICONS.groupPlus}</span>Tạo nhóm chat</button>
          <button class="btn btn-secondary" id="welcome-find-friend"><span class="icon sm">${ICONS.userPlus}</span>Tìm bạn mới</button>
        </div>
      </div>
    `;
    document.getElementById('welcome-new-group')?.addEventListener('click', openCreateGroupModal);
    document.getElementById('welcome-find-friend')?.addEventListener('click', () => {
      state.contactSubTab = 'discover';
      switchSidebarTab('contacts');
    });
    return;
  }

  pane.innerHTML = `
    <div class="chat-header" id="chat-header"></div>
    <div id="pinned-bar-wrap"></div>
    <div id="chat-search-wrap"></div>
    <div class="messages-scroll" id="messages-scroll"></div>
    <div class="composer-wrap" id="composer-wrap"></div>
    <div class="drop-overlay" id="drop-overlay">
      <span class="icon lg" style="width:44px;height:44px;">${ICONS.image}</span>
      <div>Thả ảnh hoặc tệp vào đây để gửi</div>
    </div>
  `;

  updateChatHeader();
  updatePinnedBar();
  updateChatSearchBar();
  updateMessagesView();
  renderComposer();
  bindDragAndDrop(pane);
}

function updateChatHeader() {
  const header = document.getElementById('chat-header');
  const conv = getActiveConv();
  if (!header || !conv) return;

  const isDirect = conv.type === 'direct';
  const online = isDirect && Boolean(conv.otherUser?.online);
  const statusText = isDirect
    ? (online ? 'Đang hoạt động' : formatLastSeen(conv.otherUser?.lastSeenAt))
    : `${conv.memberCount} thành viên`;

  header.innerHTML = `
    <div class="chat-header-left">
      <button class="icon-btn back-btn" id="btn-mobile-back" title="Quay lại"><span class="icon lg">${ICONS.back}</span></button>
      ${renderAvatar({ displayName: conv.name, avatarColor: conv.avatarColor, avatarUrl: conv.avatarUrl, online }, 'md', isDirect)}
      <div class="chat-title-wrap">
        <div class="chat-title">${escapeHtml(conv.name)}</div>
        <div class="chat-status ${online ? 'online' : ''}">${escapeHtml(statusText)}</div>
      </div>
    </div>
    <div class="chat-header-actions">
      ${isDirect && !conv.blockedByMe && !conv.blockedMe ? `
        <button class="icon-btn" id="btn-audio-call" title="Gọi thoại"><span class="icon">${ICONS.phone}</span></button>
        <button class="icon-btn" id="btn-video-call" title="Gọi video"><span class="icon">${ICONS.video}</span></button>
      ` : ''}
      <button class="icon-btn ${state.showChatSearch ? 'active' : ''}" id="btn-toggle-chat-search" title="Tìm tin nhắn"><span class="icon">${ICONS.search}</span></button>
      <button class="icon-btn ${state.showInfoPanel ? 'active' : ''}" id="btn-toggle-info" title="Thông tin hội thoại"><span class="icon">${ICONS.info}</span></button>
    </div>
  `;

  document.getElementById('btn-audio-call')?.addEventListener('click', () => {
    if (conv.otherUser) callMgr.startCall(conv.otherUser, 'audio', conv.id);
  });
  document.getElementById('btn-video-call')?.addEventListener('click', () => {
    if (conv.otherUser) callMgr.startCall(conv.otherUser, 'video', conv.id);
  });

  document.getElementById('btn-mobile-back')?.addEventListener('click', () => {
    state.mobileChatOpen = false;
    renderWorkspace();
  });
  document.getElementById('btn-toggle-chat-search')?.addEventListener('click', () => {
    state.showChatSearch = !state.showChatSearch;
    updateChatHeader();
    updateChatSearchBar();
    if (state.showChatSearch) setTimeout(() => document.getElementById('chat-search-input')?.focus(), 40);
  });
  document.getElementById('btn-toggle-info')?.addEventListener('click', () => {
    state.showInfoPanel = !state.showInfoPanel;
    renderWorkspace();
  });
}

function updatePinnedBar() {
  const wrap = document.getElementById('pinned-bar-wrap');
  const conv = getActiveConv();
  if (!wrap || !conv) return;
  const p = conv.pinnedMessage;
  if (!p || p.isRecalled) {
    wrap.innerHTML = '';
    return;
  }
  const preview = p.type === 'image' ? '[Hình ảnh]' : (p.type === 'file' ? `[Tệp] ${p.attachmentName}` : p.content);
  wrap.innerHTML = `
    <div class="pinned-bar" id="pinned-bar-click">
      <span class="icon sm pin-ico">${ICONS.pin}</span>
      <div class="pinned-text"><strong>Tin nhắn đã ghim:</strong> ${escapeHtml(preview)}</div>
      <button class="icon-btn" id="btn-unpin" title="Bỏ ghim" style="width:26px;height:26px;"><span class="icon sm">${ICONS.x}</span></button>
    </div>
  `;
  document.getElementById('pinned-bar-click')?.addEventListener('click', (e) => {
    if (e.target.closest('#btn-unpin')) return;
    jumpToMessage(p.id);
  });
  document.getElementById('btn-unpin')?.addEventListener('click', async () => {
    try {
      await api(`/api/conversations/${conv.id}/pin`, { method: 'POST', body: { messageId: null } });
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function updateChatSearchBar() {
  const wrap = document.getElementById('chat-search-wrap');
  const conv = getActiveConv();
  if (!wrap || !conv) return;
  if (!state.showChatSearch) {
    wrap.innerHTML = '';
    return;
  }
  wrap.innerHTML = `
    <div class="chat-search-bar">
      <span class="icon sm" style="color:var(--text-muted)">${ICONS.search}</span>
      <input id="chat-search-input" placeholder="Tìm kiếm trong cuộc trò chuyện..." value="${escapeHtml(state.chatSearchQuery)}" />
      <button class="icon-btn" id="btn-close-chat-search" style="width:28px;height:28px;"><span class="icon sm">${ICONS.x}</span></button>
    </div>
    <div id="chat-search-results"></div>
  `;
  updateChatSearchResults();

  document.getElementById('chat-search-input')?.addEventListener('input', (e) => {
    state.chatSearchQuery = e.target.value;
    clearTimeout(chatSearchDebounce);
    chatSearchDebounce = setTimeout(async () => {
      const q = state.chatSearchQuery.trim();
      if (!q) {
        state.chatSearchHits = [];
        updateChatSearchResults();
        return;
      }
      const data = await api(`/api/conversations/${conv.id}/search?q=${encodeURIComponent(q)}`);
      state.chatSearchHits = data.messages || [];
      updateChatSearchResults();
    }, 200);
  });
  document.getElementById('btn-close-chat-search')?.addEventListener('click', () => {
    state.showChatSearch = false;
    updateChatHeader();
    updateChatSearchBar();
  });
}

function updateChatSearchResults() {
  const box = document.getElementById('chat-search-results');
  if (!box) return;
  if (!state.chatSearchQuery.trim()) {
    box.innerHTML = '';
    return;
  }
  if (state.chatSearchHits.length === 0) {
    box.innerHTML = `<div class="search-results-drawer"><div style="padding:10px;color:var(--text-muted);text-align:center;font-size:12.5px;">Không tìm thấy kết quả</div></div>`;
    return;
  }
  box.innerHTML = `
    <div class="search-results-drawer">
      ${state.chatSearchHits.map((m) => `
        <div class="search-hit" data-hit-id="${m.id}">
          <div class="search-hit-body">
            <div class="search-hit-sender">${escapeHtml(m.sender?.displayName || 'Người dùng')}</div>
            <div class="search-hit-text">${escapeHtml(m.content || m.attachmentName || '')}</div>
          </div>
          <div class="search-hit-time">${formatShortRelative(m.createdAt)}</div>
        </div>
      `).join('')}
    </div>
  `;
  box.querySelectorAll('[data-hit-id]').forEach((el) => {
    el.addEventListener('click', () => jumpToMessage(Number(el.dataset.hitId)));
  });
}

function jumpToMessage(messageId) {
  const el = document.querySelector(`[data-msg-id="${messageId}"] .msg-bubble`);
  if (!el) {
    showToast('Tin nhắn ở lịch sử cũ hơn — hãy tải thêm tin nhắn');
    return;
  }
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.remove('highlight');
  void el.offsetWidth;
  el.classList.add('highlight');
}

function updateMessagesView() {
  const container = document.getElementById('messages-scroll');
  const conv = getActiveConv();
  if (!container || !conv) return;

  const msgs = state.messagesByConv.get(conv.id) || [];
  const hasMore = Boolean(state.hasMoreByConv.get(conv.id));

  const seenByMsg = new Map();
  for (const member of conv.members) {
    if (member.id === state.user?.id) continue;
    const mid = member.lastReadMessageId || 0;
    if (!mid) continue;
    let targetId = null;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i].id <= mid && msgs[i].type !== 'system') {
        targetId = msgs[i].id;
        break;
      }
    }
    if (targetId) {
      if (!seenByMsg.has(targetId)) seenByMsg.set(targetId, []);
      seenByMsg.get(targetId).push(member);
    }
  }

  let html = '';
  if (hasMore) {
    html += `<div class="load-more-wrap"><button class="btn btn-secondary btn-sm" id="btn-load-more">Tải tin nhắn cũ hơn</button></div>`;
  }

  if (msgs.length === 0) {
    html += `<div class="empty-list" style="margin:auto;">Hãy gửi lời chào đầu tiên tới <b>${escapeHtml(conv.name)}</b> 👋</div>`;
  }

  let lastDateStr = '';
  for (let i = 0; i < msgs.length; i += 1) {
    const m = msgs[i];
    const dateStr = formatDateSeparator(m.createdAt);
    if (dateStr !== lastDateStr) {
      html += `<div class="date-sep"><span>${escapeHtml(dateStr)}</span></div>`;
      lastDateStr = dateStr;
    }

    if (m.type === 'system') {
      html += `<div class="sys-msg"><span>${escapeHtml(m.content)}</span></div>`;
      continue;
    }

    const prev = msgs[i - 1];
    const next = msgs[i + 1];
    const isMe = m.senderId === state.user?.id;
    const samePrev = prev && prev.type !== 'system' && prev.senderId === m.senderId && (m.createdAt - prev.createdAt < 5 * 60 * 1000) && formatDateSeparator(prev.createdAt) === dateStr;
    const sameNext = next && next.type !== 'system' && next.senderId === m.senderId && (next.createdAt - m.createdAt < 5 * 60 * 1000) && formatDateSeparator(next.createdAt) === dateStr;

    const groupedReactions = groupReactions(m.reactions);
    const hasReactions = groupedReactions.length > 0 && !m.isRecalled;
    const showEmojiOnly = !m.isRecalled && m.type === 'text' && !m.replyTo && isEmojiOnly(m.content);
    const pickerOpen = state.openReactionMsgId === m.id;

    let bubbleInner = '';
    let bubbleClass = 'msg-bubble';

    if (m.isRecalled) {
      bubbleClass += ' recalled';
      bubbleInner = 'Tin nhắn đã bị thu hồi';
    } else {
      if (m.replyTo) {
        const rt = m.replyTo.type === 'image' ? '[Hình ảnh]' : (m.replyTo.type === 'file' ? `[Tệp] ${m.replyTo.attachmentName || ''}` : m.replyTo.content);
        bubbleInner += `<div class="msg-reply-preview" data-jump-id="${m.replyTo.id}"><div class="msg-reply-sender">${escapeHtml(m.replyTo.senderName)}</div><div class="msg-reply-text">${escapeHtml(rt)}</div></div>`;
      }

      if (m.type === 'image') {
        bubbleClass += ' image-bubble';
        bubbleInner += `<img src="${escapeHtml(m.attachmentUrl)}" alt="${escapeHtml(m.attachmentName || 'Hình ảnh')}" data-lightbox-src="${escapeHtml(m.attachmentUrl)}" loading="lazy" />`;
        if (m.content) {
          bubbleInner += `<div class="msg-image-caption">${escapeHtml(m.content)}</div>`;
        }
      } else if (m.type === 'file') {
        bubbleInner += `<a class="msg-file-card" href="${escapeHtml(m.attachmentUrl)}" target="_blank" download="${escapeHtml(m.attachmentName || 'file')}"><div class="msg-file-icon"><span class="icon">${ICONS.file}</span></div><div class="msg-file-info"><div class="msg-file-name">${escapeHtml(m.attachmentName || 'Tệp đính kèm')}</div><div class="msg-file-size">${escapeHtml(formatBytes(m.attachmentSize))}</div></div><span class="icon sm">${ICONS.download}</span></a>`;
      } else {
        if (showEmojiOnly) bubbleClass += ' emoji-only';
        bubbleInner += `<div class="msg-text">${escapeHtml(m.content)}</div>`;
      }
    }

    const reactionsHtml = hasReactions ? `<div class="msg-reactions" data-toggle-react-picker="${m.id}" title="${escapeHtml(groupedReactions.map((g) => `${g.emoji} ${g.users.join(', ')}`).join(' • '))}"><span>${groupedReactions.slice(0, 3).map((g) => g.emoji).join('')}</span>${m.reactions.length > 1 ? `<span class="r-count">${m.reactions.length}</span>` : ''}</div>` : '';

    const isPinned = conv.pinnedMessage?.id === m.id;
    const actionsHtml = m.isRecalled ? '' : `
      <div class="msg-actions ${pickerOpen ? 'force-show' : ''}">
        <button class="msg-action-btn" data-open-react="${m.id}" title="Thả cảm xúc"><span class="icon sm">${ICONS.smile}</span></button>
        <button class="msg-action-btn" data-reply-msg="${m.id}" title="Trả lời"><span class="icon sm">${ICONS.reply}</span></button>
        <button class="msg-action-btn ${isPinned ? 'saved' : ''}" data-pin-msg="${m.id}" title="${isPinned ? 'Bỏ ghim tin nhắn' : 'Ghim tin nhắn'}"><span class="icon sm">${ICONS.pin}</span></button>
        <button class="msg-action-btn ${m.isSaved ? 'saved' : ''}" data-save-msg="${m.id}" title="${m.isSaved ? 'Bỏ khỏi kho lưu trữ riêng' : 'Lưu vào kho riêng'}"><span class="icon sm">${ICONS.bookmark}</span></button>
        ${isMe ? `<button class="msg-action-btn danger" data-recall-msg="${m.id}" title="Thu hồi với mọi người"><span class="icon sm">${ICONS.undo}</span></button>` : ''}
        <button class="msg-action-btn danger" data-delete-msg="${m.id}" title="Xóa tin nhắn phía tôi"><span class="icon sm">${ICONS.trash}</span></button>
      </div>
    `;

    const pickerHtml = pickerOpen ? `<div class="reaction-picker">${REACTIONS.map((emoji) => `<button class="reaction-opt" data-pick-react="${m.id}" data-emoji="${emoji}">${emoji}</button>`).join('')}</div>` : '';

    const readers = seenByMsg.get(m.id) || [];
    const seenHtml = readers.length > 0 ? `<div class="seen-row" title="Đã xem bởi ${escapeHtml(readers.map((r) => r.displayName).join(', '))}">${readers.slice(0, 5).map((r) => renderAvatar(r, 'xs', false)).join('')}</div>` : '';

    html += `
      <div class="msg-row ${isMe ? 'me' : 'other'} ${!samePrev ? 'group-start' : ''} ${hasReactions ? 'has-reactions' : ''}" data-msg-id="${m.id}">
        ${!isMe ? `<div class="msg-avatar-slot">${!sameNext && m.sender ? renderAvatar(m.sender, 'sm', false) : ''}</div>` : ''}
        <div class="msg-col">
          ${!isMe && conv.type === 'group' && !samePrev && m.sender ? `<div class="msg-sender-name">${escapeHtml(m.sender.displayName)}</div>` : ''}
          <div class="msg-bubble-wrap">
            <div class="${bubbleClass}">${bubbleInner}${reactionsHtml}${pickerHtml}</div>
            ${actionsHtml}
          </div>
          ${!sameNext ? `<div class="msg-time-inline">${formatTime(m.createdAt)}</div>` : ''}
          ${seenHtml}
        </div>
      </div>
    `;
  }

  html += `<div id="typing-slot"></div>`;
  container.innerHTML = html;
  updateTypingRow();

  document.getElementById('btn-load-more')?.addEventListener('click', async () => {
    const firstId = msgs[0]?.id || 0;
    if (!firstId) return;
    const prevHeight = container.scrollHeight;
    await loadMessages(conv.id, firstId);
    updateMessagesView();
    container.scrollTop = container.scrollHeight - prevHeight;
  });

  container.querySelectorAll('[data-lightbox-src]').forEach((img) => {
    img.addEventListener('click', () => openLightbox(img.dataset.lightboxSrc));
  });

  container.querySelectorAll('[data-jump-id]').forEach((el) => {
    el.addEventListener('click', () => jumpToMessage(Number(el.dataset.jumpId)));
  });

  container.querySelectorAll('[data-open-react], [data-toggle-react-picker]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = Number(btn.dataset.openReact || btn.dataset.toggleReactPicker);
      state.openReactionMsgId = state.openReactionMsgId === id ? null : id;
      updateMessagesView();
    });
  });

  container.querySelectorAll('[data-pick-react]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = Number(btn.dataset.pickReact);
      const emoji = btn.dataset.emoji;
      state.openReactionMsgId = null;
      try {
        await api(`/api/messages/${id}/react`, { method: 'POST', body: { emoji } });
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-reply-msg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.replyMsg);
      const m = msgs.find((x) => x.id === id);
      if (m) {
        state.replyToMsg = m;
        renderComposer();
        document.getElementById('composer-input')?.focus();
      }
    });
  });

  container.querySelectorAll('[data-pin-msg]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mid = Number(btn.dataset.pinMsg);
      const alreadyPinned = conv.pinnedMessage?.id === mid;
      try {
        await api(`/api/conversations/${conv.id}/pin`, { method: 'POST', body: { messageId: alreadyPinned ? null : mid } });
        showToast(alreadyPinned ? 'Đã bỏ ghim tin nhắn' : 'Đã ghim tin nhắn!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-save-msg]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mid = Number(btn.dataset.saveMsg);
      try {
        const res = await api(`/api/messages/${mid}/save`, { method: 'POST' });
        const target = msgs.find((x) => x.id === mid);
        if (target) target.isSaved = Boolean(res.saved);
        updateMessagesView();
        if (state.railTab === 'vault') loadVaultMedia();
        showToast(res.saved ? 'Đã đưa tin nhắn vào kho lưu trữ riêng!' : 'Đã bỏ khỏi kho lưu trữ riêng', res.saved ? 'success' : 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-recall-msg]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Bạn có chắc muốn thu hồi tin nhắn này với mọi người?')) return;
      try {
        await api(`/api/messages/${btn.dataset.recallMsg}/recall`, { method: 'POST' });
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-delete-msg]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Xóa tin nhắn này khỏi lịch sử của riêng bạn?')) return;
      const mid = Number(btn.dataset.deleteMsg);
      try {
        await api(`/api/messages/${mid}`, { method: 'DELETE' });
        const listMsgs = state.messagesByConv.get(conv.id) || [];
        state.messagesByConv.set(conv.id, listMsgs.filter((x) => x.id !== mid));
        updateMessagesView();
        showToast('Đã xóa tin nhắn');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function updateTypingRow() {
  const slot = document.getElementById('typing-slot');
  const conv = getActiveConv();
  if (!slot || !conv) return;
  const map = state.typingByConv.get(conv.id);
  if (!map || map.size === 0) {
    slot.innerHTML = '';
    return;
  }
  const names = [...map.values()].map((t) => t.displayName);
  slot.innerHTML = `
    <div class="typing-row">
      <div class="typing-bubble">
        <span class="typing-dot"></span>
        <span class="typing-dot"></span>
        <span class="typing-dot"></span>
      </div>
      <span class="typing-label">${escapeHtml(names.join(', '))} đang nhập...</span>
    </div>
  `;
  const sc = document.getElementById('messages-scroll');
  if (isNearBottom(sc)) scrollMessagesToBottom(true);
}

// ==================== COMPOSER ====================

function renderComposer() {
  const wrap = document.getElementById('composer-wrap');
  const conv = getActiveConv();
  if (!wrap || !conv) return;

  if (conv.type === 'direct' && (conv.blockedByMe || conv.blockedMe)) {
    wrap.innerHTML = `
      <div class="blocked-banner">
        <span>${conv.blockedByMe ? 'Bạn đã chặn tin nhắn từ người này.' : 'Bạn hiện không thể gửi tin nhắn cho người dùng này.'}</span>
        ${conv.blockedByMe ? `<button class="btn btn-secondary btn-sm" id="btn-composer-unblock">Bỏ chặn</button>` : ''}
      </div>
    `;
    document.getElementById('btn-composer-unblock')?.addEventListener('click', async () => {
      try {
        await api(`/api/blocks/${conv.otherUser.id}`, { method: 'DELETE' });
        showToast('Đã bỏ chặn người dùng', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    return;
  }

  const existingDraft = document.getElementById('composer-input')?.value || '';
  const r = state.replyToMsg;
  const replyText = r
    ? (r.type === 'image' ? '[Hình ảnh]' : (r.type === 'file' ? `[Tệp] ${r.attachmentName || ''}` : r.content))
    : '';

  wrap.innerHTML = `
    ${state.showEmojiPicker ? `
      <div class="emoji-popover" id="emoji-popover">
        <div class="emoji-grid">
          ${EMOJI_LIST.map((em) => `<button type="button" class="emoji-cell" data-emoji="${em}">${em}</button>`).join('')}
        </div>
      </div>
    ` : ''}

    ${r ? `
      <div class="reply-banner">
        <div class="reply-banner-body">
          <div class="reply-banner-title">Đang trả lời ${escapeHtml(r.sender?.displayName || 'Người dùng')}</div>
          <div class="reply-banner-text">${escapeHtml(replyText)}</div>
        </div>
        <button class="icon-btn" id="btn-cancel-reply" style="width:26px;height:26px;"><span class="icon sm">${ICONS.x}</span></button>
      </div>
    ` : ''}

    <div class="composer-row">
      <input type="file" id="file-input" hidden multiple />
      <input type="file" id="image-input" hidden accept="image/*" multiple />
      <button class="icon-btn" id="btn-attach-image" title="Gửi hình ảnh" ${state.uploading ? 'disabled' : ''}>
        <span class="icon">${ICONS.image}</span>
      </button>
      <button class="icon-btn" id="btn-attach-file" title="Đính kèm tệp" ${state.uploading ? 'disabled' : ''}>
        <span class="icon">${ICONS.paperclip}</span>
      </button>

      <div class="composer-input-wrap">
        <textarea class="composer-input" id="composer-input" rows="1" placeholder="${state.uploading ? 'Đang tải tệp lên...' : 'Nhập tin nhắn...'}"></textarea>
        <button class="icon-btn ${state.showEmojiPicker ? 'active' : ''}" id="btn-toggle-emoji" title="Biểu tượng cảm xúc" style="width:32px;height:32px;">
          <span class="icon">${ICONS.smile}</span>
        </button>
      </div>

      <button class="send-btn ${existingDraft.trim() ? '' : 'like-btn'}" id="btn-send" title="${existingDraft.trim() ? 'Gửi' : 'Thích nhanh 👍'}">
        <span class="icon">${existingDraft.trim() ? ICONS.send : ICONS.thumb}</span>
      </button>
    </div>
  `;

  const input = document.getElementById('composer-input');
  const sendBtn = document.getElementById('btn-send');
  if (input) {
    input.value = existingDraft;
    autoResizeTextarea(input);
  }

  function syncSendBtn() {
    const hasText = Boolean(input?.value.trim());
    if (!sendBtn) return;
    sendBtn.classList.toggle('like-btn', !hasText);
    sendBtn.title = hasText ? 'Gửi' : 'Thích nhanh 👍';
    sendBtn.innerHTML = `<span class="icon">${hasText ? ICONS.send : ICONS.thumb}</span>`;
  }

  input?.addEventListener('input', () => {
    autoResizeTextarea(input);
    syncSendBtn();
    emitTyping();
  });

  input?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendTextMessage();
    }
  });

  input?.addEventListener('paste', async (e) => {
    const items = e.clipboardData?.items || [];
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          await handleUploadAndSend(file);
        }
      }
    }
  });

  sendBtn?.addEventListener('click', () => {
    if (input?.value.trim()) sendTextMessage();
    else sendQuickLike();
  });

  document.getElementById('btn-cancel-reply')?.addEventListener('click', () => {
    state.replyToMsg = null;
    renderComposer();
  });

  document.getElementById('btn-toggle-emoji')?.addEventListener('click', (e) => {
    e.stopPropagation();
    state.showEmojiPicker = !state.showEmojiPicker;
    renderComposer();
    document.getElementById('composer-input')?.focus();
  });

  wrap.querySelectorAll('[data-emoji]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!input) return;
      input.value += btn.dataset.emoji;
      autoResizeTextarea(input);
      syncSendBtn();
      input.focus();
    });
  });

  document.getElementById('btn-attach-image')?.addEventListener('click', () => document.getElementById('image-input')?.click());
  document.getElementById('btn-attach-file')?.addEventListener('click', () => document.getElementById('file-input')?.click());

  document.getElementById('image-input')?.addEventListener('change', async (e) => {
    for (const file of [...(e.target.files || [])]) await handleUploadAndSend(file);
    e.target.value = '';
  });

  document.getElementById('file-input')?.addEventListener('change', async (e) => {
    for (const file of [...(e.target.files || [])]) await handleUploadAndSend(file);
    e.target.value = '';
  });
}

function autoResizeTextarea(el) {
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
}

function emitTyping() {
  const convId = state.activeConvId;
  if (!convId || !state.socket) return;
  if (!isSendingTyping) {
    isSendingTyping = true;
    state.socket.emit('typing:start', { conversationId: convId });
  }
  clearTimeout(typingStopTimer);
  typingStopTimer = setTimeout(() => {
    isSendingTyping = false;
    state.socket?.emit('typing:stop', { conversationId: convId });
  }, 1800);
}

function stopTypingNow() {
  const convId = state.activeConvId;
  clearTimeout(typingStopTimer);
  if (isSendingTyping && convId && state.socket) {
    state.socket.emit('typing:stop', { conversationId: convId });
  }
  isSendingTyping = false;
}

async function sendTextMessage() {
  const conv = getActiveConv();
  const input = document.getElementById('composer-input');
  if (!conv || !input) return;
  const content = input.value.trim();
  if (!content) return;

  input.value = '';
  autoResizeTextarea(input);
  const replyToId = state.replyToMsg?.id || null;
  state.replyToMsg = null;
  state.showEmojiPicker = false;
  stopTypingNow();
  renderComposer();

  try {
    await api(`/api/conversations/${conv.id}/messages`, {
      method: 'POST',
      body: { type: 'text', content, replyToId },
    });
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function sendQuickLike() {
  const conv = getActiveConv();
  if (!conv) return;
  try {
    await api(`/api/conversations/${conv.id}/messages`, {
      method: 'POST',
      body: { type: 'text', content: '👍', replyToId: state.replyToMsg?.id || null },
    });
    state.replyToMsg = null;
    renderComposer();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleUploadAndSend(file) {
  const conv = getActiveConv();
  if (!conv || !file) return;
  state.uploading = true;
  renderComposer();
  try {
    const uploaded = await uploadFile(file);
    await api(`/api/conversations/${conv.id}/messages`, {
      method: 'POST',
      body: {
        type: uploaded.type,
        content: '',
        attachmentUrl: uploaded.url,
        attachmentName: uploaded.name,
        attachmentSize: uploaded.size,
        attachmentMime: uploaded.mime,
        replyToId: state.replyToMsg?.id || null,
      },
    });
    state.replyToMsg = null;
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    state.uploading = false;
    renderComposer();
  }
}

function bindDragAndDrop(pane) {
  const overlay = document.getElementById('drop-overlay');
  let dragDepth = 0;

  pane.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepth += 1;
    overlay?.classList.add('show');
  });
  pane.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
  });
  pane.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) overlay?.classList.remove('show');
  });
  pane.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    overlay?.classList.remove('show');
    const files = [...(e.dataTransfer?.files || [])];
    for (const file of files) await handleUploadAndSend(file);
  });
}

// ==================== INFO PANEL ====================

function updateInfoPanel() {
  const panel = document.getElementById('info-panel');
  const conv = getActiveConv();
  if (!panel || !conv) return;

  const isGroup = conv.type === 'group';
  const media = state.mediaByConv.get(conv.id) || { images: [], files: [] };

  panel.innerHTML = `
    <div class="info-hero">
      <div style="width:100%;display:flex;justify-content:flex-end;margin-bottom:-24px;">
        <button class="icon-btn" id="btn-close-info" title="Đóng"><span class="icon sm">${ICONS.x}</span></button>
      </div>
      ${renderAvatar({
        displayName: conv.name,
        avatarColor: conv.avatarColor,
        avatarUrl: conv.avatarUrl,
        online: !isGroup && Boolean(conv.otherUser?.online),
      }, 'xl', !isGroup)}
      <div class="info-name">${escapeHtml(conv.name)}</div>
      <div class="info-sub">
        ${isGroup
          ? `${conv.memberCount} thành viên`
          : (conv.otherUser?.nickname
              ? `${escapeHtml(conv.otherUser.displayName)} · @${escapeHtml(conv.otherUser.username)}`
              : (conv.otherUser?.online ? 'Đang hoạt động' : `@${escapeHtml(conv.otherUser?.username || '')}`))}
      </div>
      ${!isGroup && conv.otherUser?.bio ? `<div class="info-bio">${escapeHtml(conv.otherUser.bio)}</div>` : ''}

      <div class="info-quick">
        <button class="quick-action" id="qa-mute">
          <span class="qa-circle"><span class="icon sm">${conv.muted ? ICONS.bellOff : ICONS.bell}</span></span>
          <span>${conv.muted ? 'Bật TB' : 'Tắt TB'}</span>
        </button>
        ${isGroup ? `
          <button class="quick-action" id="qa-rename">
            <span class="qa-circle"><span class="icon sm">${ICONS.edit}</span></span>
            <span>Đổi tên</span>
          </button>
          <button class="quick-action" id="qa-add-member">
            <span class="qa-circle"><span class="icon sm">${ICONS.userPlus}</span></span>
            <span>Thêm TV</span>
          </button>
        ` : `
          <button class="quick-action" id="qa-nickname">
            <span class="qa-circle"><span class="icon sm">${ICONS.edit}</span></span>
            <span>Biệt danh</span>
          </button>
          <button class="quick-action" id="qa-search">
            <span class="qa-circle"><span class="icon sm">${ICONS.search}</span></span>
            <span>Tìm tin</span>
          </button>
          <button class="quick-action" id="qa-block">
            <span class="qa-circle" style="${conv.blockedByMe ? 'background:var(--danger-soft);color:var(--danger);' : ''}"><span class="icon sm">${ICONS.ban}</span></span>
            <span>${conv.blockedByMe ? 'Bỏ chặn' : 'Chặn'}</span>
          </button>
        `}
      </div>
    </div>

    ${isGroup ? `
      <div class="info-section">
        <div class="info-section-head"><span>Thành viên nhóm (${conv.memberCount})</span></div>
        ${conv.members.map((m) => `
          <div class="contact-row" style="padding:6px 4px;">
            ${renderAvatar(m, 'sm', true)}
            <div class="contact-info">
              <div class="contact-name" style="font-size:13px;">${escapeHtml(m.displayName)}${m.id === state.user.id ? ' (Bạn)' : ''}</div>
              <div class="contact-sub">${m.role === 'admin' ? 'Trưởng nhóm' : (m.online ? 'Đang hoạt động' : 'Ngoại tuyến')}</div>
            </div>
            ${m.id !== state.user.id ? `<button class="icon-btn" data-chat-member="${m.id}" title="Nhắn tin riêng" style="width:28px;height:28px;"><span class="icon sm">${ICONS.chat}</span></button>` : ''}
          </div>
        `).join('')}
      </div>
    ` : ''}

    <div class="info-section">
      <div class="info-section-head"><span>Ảnh đã gửi (${media.images.length})</span></div>
      ${media.images.length === 0
        ? `<div style="font-size:12.5px;color:var(--text-muted);">Chưa có hình ảnh nào</div>`
        : `<div class="media-grid">
            ${media.images.slice(0, 9).map((img) => `
              <div class="media-thumb" data-lightbox-src="${escapeHtml(img.url)}">
                <img src="${escapeHtml(img.url)}" alt="${escapeHtml(img.name || '')}" loading="lazy" />
              </div>
            `).join('')}
          </div>`}
    </div>

    <div class="info-section">
      <div class="info-section-head"><span>Tệp đính kèm (${media.files.length})</span></div>
      ${media.files.length === 0
        ? `<div style="font-size:12.5px;color:var(--text-muted);">Chưa có tệp nào</div>`
        : media.files.slice(0, 8).map((f) => `
            <a class="file-row" href="${escapeHtml(f.url)}" target="_blank" download="${escapeHtml(f.name || 'file')}">
              <span class="icon sm" style="color:var(--brand)">${ICONS.file}</span>
              <div class="file-row-info">
                <div class="file-row-name">${escapeHtml(f.name || 'Tệp')}</div>
                <div class="file-row-size">${escapeHtml(formatBytes(f.size))}</div>
              </div>
            </a>
          `).join('')}
    </div>

    <div class="info-section" style="border-bottom:none;display:grid;gap:8px;">
      ${isGroup ? `
        <button class="btn btn-secondary btn-block" id="btn-leave-group">
          <span class="icon sm">${ICONS.logout}</span>
          Rời khỏi nhóm
        </button>
      ` : (conv.isFriend && conv.otherUser ? `
        <button class="btn btn-secondary btn-block" id="btn-unfriend-info">
          <span class="icon sm">${ICONS.userMinus}</span>
          Xóa kết bạn
        </button>
      ` : '')}
      <button class="btn btn-danger btn-block" id="btn-delete-conv">
        <span class="icon sm">${ICONS.trash}</span>
        Xóa đoạn chat
      </button>
    </div>
  `;

  document.getElementById('btn-close-info')?.addEventListener('click', () => {
    state.showInfoPanel = false;
    renderWorkspace();
  });

  document.getElementById('qa-mute')?.addEventListener('click', async () => {
    try {
      await api(`/api/conversations/${conv.id}`, {
        method: 'PATCH',
        body: { muted: !conv.muted },
      });
      showToast(!conv.muted ? 'Đã tắt thông báo cuộc trò chuyện' : 'Đã bật thông báo');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('qa-nickname')?.addEventListener('click', () => {
    if (!conv.otherUser) return;
    openNicknameModal(conv.otherUser.id, conv.otherUser.displayName, conv.otherUser.nickname || '');
  });

  document.getElementById('btn-unfriend-info')?.addEventListener('click', async () => {
    if (!conv.otherUser) return;
    if (!confirm(`Bạn có chắc muốn xóa kết bạn với ${conv.otherUser.displayName}?`)) return;
    try {
      await api(`/api/friends/${conv.otherUser.id}`, { method: 'DELETE' });
      showToast('Đã xóa kết bạn');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('qa-search')?.addEventListener('click', () => {
    state.showChatSearch = true;
    updateChatHeader();
    updateChatSearchBar();
    setTimeout(() => document.getElementById('chat-search-input')?.focus(), 40);
  });

  document.getElementById('qa-block')?.addEventListener('click', async () => {
    if (!conv.otherUser) return;
    const isBlocked = Boolean(conv.blockedByMe);
    if (!isBlocked && !confirm(`Chặn tin nhắn từ ${conv.otherUser.displayName}?`)) return;
    try {
      if (isBlocked) {
        await api(`/api/blocks/${conv.otherUser.id}`, { method: 'DELETE' });
        showToast('Đã bỏ chặn người dùng', 'success');
      } else {
        await api('/api/blocks', { method: 'POST', body: { userId: conv.otherUser.id } });
        showToast('Đã chặn tin nhắn từ người dùng này');
      }
      if (state.railTab === 'contacts' && state.contactSubTab === 'blocked') {
        loadBlockedUsers();
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-delete-conv')?.addEventListener('click', async () => {
    if (!confirm(`Xóa toàn bộ đoạn chat "${conv.name}" khỏi danh sách của bạn?`)) return;
    try {
      await api(`/api/conversations/${conv.id}`, { method: 'DELETE' });
      showToast('Đã xóa đoạn chat');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('qa-rename')?.addEventListener('click', () => {
    const nextName = prompt('Nhập tên mới cho nhóm:', conv.name);
    if (!nextName || nextName.trim().length < 2) return;
    api(`/api/conversations/${conv.id}`, { method: 'PATCH', body: { name: nextName.trim() } })
      .catch((err) => showToast(err.message, 'error'));
  });

  document.getElementById('qa-add-member')?.addEventListener('click', () => openAddMemberModal(conv));

  document.getElementById('btn-leave-group')?.addEventListener('click', async () => {
    if (!confirm(`Bạn có chắc muốn rời khỏi nhóm "${conv.name}"?`)) return;
    try {
      await api(`/api/conversations/${conv.id}/leave`, { method: 'POST' });
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  panel.querySelectorAll('[data-chat-member]').forEach((btn) => {
    btn.addEventListener('click', () => startDirectChat(Number(btn.dataset.chatMember)));
  });

  panel.querySelectorAll('[data-lightbox-src]').forEach((el) => {
    el.addEventListener('click', () => openLightbox(el.dataset.lightboxSrc));
  });
}

// ==================== MODALS (INCLUDING CUSTOMIZER) ====================

function closeModal() {
  modalRoot.innerHTML = '';
}

function openLightbox(src) {
  modalRoot.innerHTML = `
    <div class="lightbox" id="lightbox-bg">
      <button class="lightbox-close" id="lightbox-close" title="Đóng"><span class="icon lg">${ICONS.x}</span></button>
      <img src="${escapeHtml(src)}" alt="Xem ảnh lớn" />
    </div>
  `;
  document.getElementById('lightbox-close')?.addEventListener('click', closeModal);
  document.getElementById('lightbox-bg')?.addEventListener('click', (e) => {
    if (e.target.id === 'lightbox-bg') closeModal();
  });
}

function openCustomizeModal() {
  const p = state.prefs;
  const ti = p.toolbarItems || DEFAULT_PREFS.toolbarItems;

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal">
        <div class="modal-header">
          <h3>🎨 Tùy chỉnh giao diện</h3>
          <button class="icon-btn" id="modal-close"><span class="icon">${ICONS.x}</span></button>
        </div>
        <div class="modal-body">
          <div class="cust-section">
            <div class="cust-label">Bảng màu chủ đạo</div>
            <div class="cust-preset-grid">
              ${THEME_PRESETS.map((pr) => `
                <button type="button" class="cust-card ${p.preset === pr.id ? 'active' : ''}" data-preset="${pr.id}">
                  <span class="cust-dot" style="background:linear-gradient(135deg, ${pr.brand}, ${pr.accent})"></span>
                  <span>${escapeHtml(pr.label)}</span>
                </button>
              `).join('')}
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-top:10px;padding:8px 11px;border-radius:11px;background:var(--bg-subtle);">
              <span style="font-size:13px;font-weight:600;">Chọn màu tự do</span>
              <input type="color" id="cust-color-picker" value="${escapeHtml(p.brandColor)}" style="width:36px;height:28px;border:none;background:transparent;cursor:pointer;" />
            </div>
          </div>

          <div class="cust-section">
            <div class="cust-label">Phong cách nền & Chế độ</div>
            <div class="cust-seg" style="margin-bottom:8px;">
              <button type="button" class="cust-card ${p.surfaceStyle === 'glass' ? 'active' : ''}" data-surface="glass" style="justify-content:center;">Kính mờ</button>
              <button type="button" class="cust-card ${p.surfaceStyle === 'clean' ? 'active' : ''}" data-surface="clean" style="justify-content:center;">Sạch sẽ</button>
              <button type="button" class="cust-card ${p.surfaceStyle === 'flat' ? 'active' : ''}" data-surface="flat" style="justify-content:center;">Phẳng</button>
            </div>
            <div class="cust-seg two">
              <button type="button" class="cust-card ${state.theme === 'light' ? 'active' : ''}" data-theme-mode="light" style="justify-content:center;">☀️ Chế độ Sáng</button>
              <button type="button" class="cust-card ${state.theme === 'dark' ? 'active' : ''}" data-theme-mode="dark" style="justify-content:center;">🌙 Chế độ Tối</button>
            </div>
          </div>

          <div class="cust-section">
            <div class="cust-label">Kiểu bong bóng tin nhắn</div>
            <div class="cust-seg">
              <button type="button" class="cust-card ${p.bubbleStyle === 'zalo-soft' ? 'active' : ''}" data-bubble-opt="zalo-soft" style="justify-content:center;">Dịu mắt Zalo</button>
              <button type="button" class="cust-card ${p.bubbleStyle === 'messenger' ? 'active' : ''}" data-bubble-opt="messenger" style="justify-content:center;">Messenger</button>
              <button type="button" class="cust-card ${p.bubbleStyle === 'minimal' ? 'active' : ''}" data-bubble-opt="minimal" style="justify-content:center;">Viền mảnh</button>
            </div>
          </div>

          <div class="cust-section">
            <div class="cust-label">Vị trí thanh công cụ (Desktop)</div>
            <div class="cust-seg two">
              <button type="button" class="cust-card ${p.navLayout === 'top' ? 'active' : ''}" data-nav-layout="top" style="justify-content:center;">Thanh ngang trên cùng</button>
              <button type="button" class="cust-card ${p.navLayout === 'rail' ? 'active' : ''}" data-nav-layout="rail" style="justify-content:center;">Thanh dọc bên trái</button>
            </div>
          </div>

          <div class="cust-section" style="margin-bottom:0;">
            <div class="cust-label">Ẩn / hiện mục trên thanh công cụ</div>
            <div class="cust-toggle-list">
              <label class="cust-toggle-row">
                <span>💬 Tin nhắn (Chat)</span>
                <input type="checkbox" data-tb-item="chats" ${ti.chats ? 'checked' : ''} disabled />
              </label>
              <label class="cust-toggle-row">
                <span>👥 Nhóm chat riêng</span>
                <input type="checkbox" data-tb-item="groups" ${ti.groups ? 'checked' : ''} />
              </label>
              <label class="cust-toggle-row">
                <span>📸 Locket / Khoảnh khắc</span>
                <input type="checkbox" data-tb-item="locket" ${ti.locket ? 'checked' : ''} />
              </label>
              <label class="cust-toggle-row">
                <span>📇 Danh bạ & Kết bạn</span>
                <input type="checkbox" data-tb-item="contacts" ${ti.contacts ? 'checked' : ''} />
              </label>
              <label class="cust-toggle-row">
                <span>🗂️ Kho ảnh / Tệp chung</span>
                <input type="checkbox" data-tb-item="vault" ${ti.vault ? 'checked' : ''} />
              </label>
            </div>
          </div>
        </div>
        <div class="modal-footer" style="justify-content:space-between;">
          <button type="button" class="btn btn-secondary btn-sm" id="cust-reset-btn">Khôi phục mặc định</button>
          <button type="button" class="btn btn-primary" id="cust-done-btn">Xong</button>
        </div>
      </div>
    </div>
  `;

  document.getElementById('modal-close')?.addEventListener('click', closeModal);
  document.getElementById('cust-done-btn')?.addEventListener('click', closeModal);
  document.getElementById('modal-bg')?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-bg') closeModal();
  });

  modalRoot.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const found = THEME_PRESETS.find((x) => x.id === btn.dataset.preset);
      if (!found) return;
      state.prefs.preset = found.id;
      state.prefs.brandColor = found.brand;
      state.prefs.accentColor = found.accent;
      applyAppearance();
      updateNavBadges();
      openCustomizeModal();
    });
  });

  document.getElementById('cust-color-picker')?.addEventListener('input', (e) => {
    state.prefs.preset = 'custom';
    state.prefs.brandColor = e.target.value;
    applyAppearance();
  });

  modalRoot.querySelectorAll('[data-surface]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.prefs.surfaceStyle = btn.dataset.surface;
      applyAppearance();
      openCustomizeModal();
    });
  });

  modalRoot.querySelectorAll('[data-theme-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.theme = btn.dataset.themeMode;
      applyAppearance();
      updateNavBadges();
      openCustomizeModal();
    });
  });

  modalRoot.querySelectorAll('[data-bubble-opt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.prefs.bubbleStyle = btn.dataset.bubbleOpt;
      applyAppearance();
      openCustomizeModal();
    });
  });

  modalRoot.querySelectorAll('[data-nav-layout]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.prefs.navLayout = btn.dataset.navLayout;
      applyAppearance();
      renderWorkspace();
      openCustomizeModal();
    });
  });

  modalRoot.querySelectorAll('[data-tb-item]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const key = cb.dataset.tbItem;
      state.prefs.toolbarItems[key] = cb.checked;
      if (!cb.checked && state.railTab === key) {
        state.railTab = 'chats';
      }
      applyAppearance();
      updateNavBadges();
      renderSidebarHeader();
      updateSidebarList();
    });
  });

  document.getElementById('cust-reset-btn')?.addEventListener('click', () => {
    state.prefs = structuredClone(DEFAULT_PREFS);
    state.theme = 'light';
    applyAppearance();
    renderWorkspace();
    openCustomizeModal();
    showToast('Đã khôi phục giao diện mặc định', 'success');
  });
}

async function openCreateGroupModal() {
  let users = state.friendsData.friends;
  if (users.length === 0) {
    const res = await api('/api/users/search?q=');
    users = res.users || [];
  }

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal">
        <div class="modal-header">
          <h3>Tạo nhóm chat mới</h3>
          <button class="icon-btn" id="modal-close"><span class="icon">${ICONS.x}</span></button>
        </div>
        <form id="create-group-form">
          <div class="modal-body">
            <div class="form-group">
              <label>Tên nhóm</label>
              <input class="input" name="name" placeholder="Ví dụ: Hội Bạn Thân, Team Dự Án..." required minlength="2" maxlength="60" />
            </div>
            <div class="form-group">
              <label>Chọn thành viên (${users.length})</label>
              <div class="member-check-list">
                ${users.length === 0
                  ? `<div style="color:var(--text-muted);font-size:13px;">Chưa có người dùng khác để thêm.</div>`
                  : users.map((u) => `
                    <label class="member-check-item">
                      <input type="checkbox" name="memberIds" value="${u.id}" />
                      ${renderAvatar(u, 'sm', true)}
                      <div>
                        <div style="font-weight:600;font-size:13.5px;">${escapeHtml(u.displayName)}</div>
                        <div style="font-size:11.5px;color:var(--text-muted);">@${escapeHtml(u.username)}</div>
                      </div>
                    </label>
                  `).join('')}
              </div>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="modal-cancel">Hủy</button>
            <button type="submit" class="btn btn-primary">Tạo nhóm</button>
          </div>
        </form>
      </div>
    </div>
  `;

  document.getElementById('modal-close')?.addEventListener('click', closeModal);
  document.getElementById('modal-cancel')?.addEventListener('click', closeModal);
  document.getElementById('modal-bg')?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-bg') closeModal();
  });

  document.getElementById('create-group-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const name = String(fd.get('name') || '').trim();
    const memberIds = fd.getAll('memberIds').map(Number);
    if (memberIds.length < 1) {
      showToast('Hãy chọn ít nhất 1 thành viên', 'error');
      return;
    }
    try {
      const data = await api('/api/conversations/group', { method: 'POST', body: { name, memberIds } });
      closeModal();
      upsertConversation(data.conversation);
      await openConversation(data.conversation.id);
      showToast('Đã tạo nhóm chat mới!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

async function openAddMemberModal(conv) {
  const existingIds = new Set(conv.members.map((m) => m.id));
  const res = await api('/api/users/search?q=');
  const candidates = (res.users || []).filter((u) => !existingIds.has(u.id));

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal">
        <div class="modal-header">
          <h3>Thêm thành viên vào nhóm</h3>
          <button class="icon-btn" id="modal-close"><span class="icon">${ICONS.x}</span></button>
        </div>
        <form id="add-member-form">
          <div class="modal-body">
            ${candidates.length === 0
              ? `<div class="empty-list">Tất cả người dùng đã có trong nhóm này.</div>`
              : `<div class="member-check-list">
                  ${candidates.map((u) => `
                    <label class="member-check-item">
                      <input type="checkbox" name="memberIds" value="${u.id}" />
                      ${renderAvatar(u, 'sm', true)}
                      <div>
                        <div style="font-weight:600;font-size:13.5px;">${escapeHtml(u.displayName)}</div>
                        <div style="font-size:11.5px;color:var(--text-muted);">@${escapeHtml(u.username)}</div>
                      </div>
                    </label>
                  `).join('')}
                </div>`}
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="modal-cancel">Đóng</button>
            ${candidates.length > 0 ? `<button type="submit" class="btn btn-primary">Thêm</button>` : ''}
          </div>
        </form>
      </div>
    </div>
  `;

  document.getElementById('modal-close')?.addEventListener('click', closeModal);
  document.getElementById('modal-cancel')?.addEventListener('click', closeModal);
  document.getElementById('modal-bg')?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-bg') closeModal();
  });

  document.getElementById('add-member-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const memberIds = new FormData(e.target).getAll('memberIds').map(Number);
    if (memberIds.length === 0) return closeModal();
    try {
      await api(`/api/conversations/${conv.id}/members`, { method: 'POST', body: { memberIds } });
      closeModal();
      showToast('Đã thêm thành viên!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function openNicknameModal(targetUserId, originalName, currentNickname = '') {
  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal" style="max-width:400px;">
        <div class="modal-header">
          <h3>Đặt biệt danh</h3>
          <button class="icon-btn" id="modal-close"><span class="icon">${ICONS.x}</span></button>
        </div>
        <form id="nickname-form">
          <div class="modal-body">
            <p style="font-size:13px;color:var(--text-secondary);margin-bottom:12px;">
              Đặt biệt danh gợi nhớ cho <b>${escapeHtml(originalName)}</b> (chỉ mình bạn nhìn thấy). Để trống nếu muốn dùng lại tên gốc.
            </p>
            <div class="form-group" style="margin-bottom:0;">
              <label>Biệt danh</label>
              <input class="input" id="nickname-input" name="nickname" value="${escapeHtml(currentNickname)}" placeholder="Nhập biệt danh..." maxlength="40" />
            </div>
          </div>
          <div class="modal-footer" style="justify-content:space-between;">
            <button type="button" class="btn btn-secondary btn-sm" id="btn-clear-nick">Xóa biệt danh</button>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn-secondary" id="modal-cancel">Hủy</button>
              <button type="submit" class="btn btn-primary">Lưu</button>
            </div>
          </div>
        </form>
      </div>
    </div>
  `;

  document.getElementById('modal-close')?.addEventListener('click', closeModal);
  document.getElementById('modal-cancel')?.addEventListener('click', closeModal);
  document.getElementById('modal-bg')?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-bg') closeModal();
  });

  async function saveNick(nick) {
    try {
      await api(`/api/nicknames/${targetUserId}`, { method: 'PUT', body: { nickname: nick } });
      closeModal();
      showToast(nick ? 'Đã lưu biệt danh!' : 'Đã khôi phục tên gốc', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  document.getElementById('btn-clear-nick')?.addEventListener('click', () => saveNick(''));
  document.getElementById('nickname-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = String(new FormData(e.target).get('nickname') || '').trim();
    saveNick(val);
  });
  setTimeout(() => document.getElementById('nickname-input')?.focus(), 40);
}

function openProfileModal(activeTab = 'info') {
  if (!state.user) return;
  let chosenColor = state.user.avatarColor;
  const isPassTab = activeTab === 'password';

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal">
        <div class="modal-header">
          <h3>Thông tin cá nhân</h3>
          <button class="icon-btn" id="modal-close"><span class="icon">${ICONS.x}</span></button>
        </div>

        <div style="padding:12px 18px 0;">
          <div class="auth-tabs" style="margin-bottom:0;">
            <button type="button" class="auth-tab ${!isPassTab ? 'active' : ''}" data-ptab="info">Hồ sơ & Liên hệ</button>
            <button type="button" class="auth-tab ${isPassTab ? 'active' : ''}" data-ptab="password">Đổi mật khẩu</button>
          </div>
        </div>

        ${isPassTab ? `
          <form id="password-form">
            <div class="modal-body">
              <div class="form-group">
                <label>Mật khẩu hiện tại</label>
                <input class="input" name="currentPassword" type="password" required placeholder="Nhập mật khẩu hiện tại" autocomplete="current-password" />
              </div>
              <div class="form-group">
                <label>Mật khẩu mới</label>
                <input class="input" name="newPassword" type="password" required minlength="6" placeholder="Tối thiểu 6 ký tự" autocomplete="new-password" />
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label>Xác nhận mật khẩu mới</label>
                <input class="input" name="confirmPassword" type="password" required minlength="6" placeholder="Nhập lại mật khẩu mới" autocomplete="new-password" />
              </div>
            </div>
            <div class="modal-footer">
              <button type="button" class="btn btn-secondary" id="modal-cancel">Hủy</button>
              <button type="submit" class="btn btn-primary">Cập nhật mật khẩu</button>
            </div>
          </form>
        ` : `
          <form id="profile-form">
            <div class="modal-body">
              <div class="profile-avatar-edit">
                <div id="profile-avatar-preview">${renderAvatar({ ...state.user, avatarColor: chosenColor }, 'xl', false)}</div>
                <div>
                  <div style="font-weight:700;font-size:15px;">@${escapeHtml(state.user.username)}</div>
                  <input type="file" id="avatar-file-input" accept="image/*" hidden />
                  <button type="button" class="btn btn-soft btn-sm" id="btn-upload-avatar" style="margin-top:8px;">
                    <span class="icon sm">${ICONS.camera}</span>Đổi ảnh đại diện
                  </button>
                </div>
              </div>

              <div class="form-group">
                <label>Tên hiển thị</label>
                <input class="input" name="displayName" value="${escapeHtml(state.user.displayName)}" required minlength="2" maxlength="40" />
              </div>

              <div class="form-group">
                <label>Email</label>
                <input class="input" name="email" type="email" value="${escapeHtml(state.user.email || '')}" placeholder="example@gmail.com" />
              </div>

              <div class="form-group">
                <label>Số điện thoại</label>
                <input class="input" name="phone" type="tel" value="${escapeHtml(state.user.phone || '')}" placeholder="Ví dụ: 0912345678" maxlength="20" />
              </div>

              <div class="form-group">
                <label>Tiểu sử</label>
                <textarea class="input" name="bio" maxlength="160" placeholder="Giới thiệu ngắn về bạn...">${escapeHtml(state.user.bio || '')}</textarea>
              </div>

              <div class="form-group" style="margin-bottom:0;">
                <label>Màu nền avatar</label>
                <div class="color-swatches">
                  ${AVATAR_COLORS.map((c) => `
                    <button type="button" class="color-swatch ${c.toLowerCase() === chosenColor.toLowerCase() ? 'active' : ''}" data-color="${c}" style="background:${c}"></button>
                  `).join('')}
                </div>
              </div>
            </div>
            <div class="modal-footer">
              <button type="button" class="btn btn-secondary" id="modal-cancel">Hủy</button>
              <button type="submit" class="btn btn-primary">Lưu thay đổi</button>
            </div>
          </form>
        `}
      </div>
    </div>
  `;

  document.getElementById('modal-close')?.addEventListener('click', closeModal);
  document.getElementById('modal-cancel')?.addEventListener('click', closeModal);
  document.getElementById('modal-bg')?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-bg') closeModal();
  });

  modalRoot.querySelectorAll('[data-ptab]').forEach((btn) => {
    btn.addEventListener('click', () => openProfileModal(btn.dataset.ptab));
  });

  modalRoot.querySelectorAll('[data-color]').forEach((sw) => {
    sw.addEventListener('click', () => {
      chosenColor = sw.dataset.color;
      modalRoot.querySelectorAll('[data-color]').forEach((s) => s.classList.toggle('active', s === sw));
      const preview = document.getElementById('profile-avatar-preview');
      if (preview) preview.innerHTML = renderAvatar({ ...state.user, avatarColor: chosenColor }, 'xl', false);
    });
  });

  document.getElementById('btn-upload-avatar')?.addEventListener('click', () => {
    document.getElementById('avatar-file-input')?.click();
  });

  document.getElementById('avatar-file-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await uploadAvatar(file);
      state.user = res.user;
      const preview = document.getElementById('profile-avatar-preview');
      if (preview) preview.innerHTML = renderAvatar(state.user, 'xl', false);
      updateNavBadges();
      showToast('Đã cập nhật ảnh đại diện!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('profile-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/users/me', {
        method: 'PUT',
        body: {
          displayName: String(fd.get('displayName') || '').trim(),
          email: String(fd.get('email') || '').trim(),
          phone: String(fd.get('phone') || '').trim(),
          bio: String(fd.get('bio') || '').trim(),
          avatarColor: chosenColor,
        },
      });
      state.user = res.user;
      closeModal();
      updateNavBadges();
      showToast('Đã lưu thông tin cá nhân!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('password-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const currentPassword = String(fd.get('currentPassword') || '');
    const newPassword = String(fd.get('newPassword') || '');
    const confirmPassword = String(fd.get('confirmPassword') || '');
    if (newPassword !== confirmPassword) {
      showToast('Mật khẩu xác nhận không khớp', 'error');
      return;
    }
    try {
      await api('/api/users/me/password', {
        method: 'PUT',
        body: { currentPassword, newPassword },
      });
      closeModal();
      showToast('Đổi mật khẩu thành công!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

document.addEventListener('click', () => {
  if (state.openReactionMsgId !== null) {
    state.openReactionMsgId = null;
    updateMessagesView();
  }
  if (state.showEmojiPicker) {
    state.showEmojiPicker = false;
    renderComposer();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (locket.isOverlayOpen()) {
      locket.close();
      return;
    }
    if (modalRoot.innerHTML) closeModal();
    if (state.openReactionMsgId !== null) {
      state.openReactionMsgId = null;
      updateMessagesView();
    }
    if (state.showEmojiPicker) {
      state.showEmojiPicker = false;
      renderComposer();
    }
  }
});

// ==================== BOOT ====================

async function boot() {
  applyAppearance();

  const token = getToken();
  if (token) {
    try {
      const me = await api('/api/auth/me');
      await enterApp(me.user);
      return;
    } catch {
      setToken('');
    }
  }
  renderAuth();
}

boot();
