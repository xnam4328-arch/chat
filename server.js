import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { Server as SocketIOServer } from 'socket.io';
import { db, makeDirectKey, AVATAR_COLORS } from './db.js';
import { hashPassword, verifyPassword, signToken, verifyToken, extractToken } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(__dirname, 'uploads');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const PORT = Number(process.env.PORT) || 3000;
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const SAFE_FILE_EXTS = new Set([
  ...IMAGE_EXTS,
  '.pdf', '.txt', '.md', '.csv', '.json',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.zip', '.rar', '.7z', '.mp3', '.wav', '.m4a', '.mp4', '.webm',
]);

const ALLOWED_REACTIONS = new Set(['❤️', '😂', '😮', '😢', '😡', '👍', '🎉']);
const ALLOWED_MOMENT_REACTIONS = new Set(['❤️', '🔥', '😂', '😮', '😍', '👏', '👍']);

const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server, {
  cors: { origin: true, credentials: true },
  maxHttpBufferSize: 2 * 1024 * 1024,
});

app.use(express.json({ limit: '2mb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

app.use('/uploads', express.static(UPLOADS_DIR, {
  setHeaders(res, filePath) {
    const ext = path.extname(filePath).toLowerCase();
    if (!IMAGE_EXTS.has(ext) && ext !== '.mp3' && ext !== '.wav' && ext !== '.mp4' && ext !== '.webm' && ext !== '.pdf') {
      res.setHeader('Content-Disposition', 'attachment');
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
  },
}));
app.use(express.static(PUBLIC_DIR));

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = SAFE_FILE_EXTS.has(ext) ? ext : '';
    cb(null, `${crypto.randomUUID()}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!SAFE_FILE_EXTS.has(ext)) {
      cb(new Error('Định dạng tệp không được hỗ trợ'));
      return;
    }
    cb(null, true);
  },
});

const avatarUpload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!IMAGE_EXTS.has(ext)) {
      cb(new Error('Chỉ hỗ trợ ảnh PNG, JPG, GIF hoặc WEBP'));
      return;
    }
    cb(null, true);
  },
});

const momentUpload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!IMAGE_EXTS.has(ext)) {
      cb(new Error('Chỉ hỗ trợ ảnh PNG, JPG, GIF hoặc WEBP'));
      return;
    }
    cb(null, true);
  },
});

const onlineUsers = new Map();

function isUserOnline(userId) {
  const set = onlineUsers.get(Number(userId));
  return Boolean(set && set.size > 0);
}

function getUserRow(id) {
  return db.prepare(`
    SELECT id, username, email, email_verified, phone, display_name, bio, avatar_color, avatar_url, last_seen_at, created_at
    FROM users WHERE id = ?
  `).get(id);
}

function serializeUser(row, nickname = null) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    email: row.email || null,
    emailVerified: Boolean(row.email_verified),
    phone: row.phone || '',
    displayName: row.display_name,
    nickname: nickname || null,
    bio: row.bio || '',
    avatarColor: row.avatar_color || '#0EA5E9',
    avatarUrl: row.avatar_url || null,
    lastSeenAt: row.last_seen_at || 0,
    online: isUserOnline(row.id),
    createdAt: row.created_at,
  };
}

function getNicknameMap(ownerId) {
  const rows = db.prepare('SELECT target_id, nickname FROM user_nicknames WHERE owner_id = ?').all(ownerId);
  const map = new Map();
  for (const r of rows) map.set(r.target_id, r.nickname);
  return map;
}

function isMember(conversationId, userId) {
  const row = db.prepare(`
    SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?
  `).get(conversationId, userId);
  return Boolean(row);
}

function getConversationMemberIds(conversationId) {
  return db.prepare(`
    SELECT user_id FROM conversation_members WHERE conversation_id = ?
  `).all(conversationId).map((r) => r.user_id);
}

function hasBlocked(blockerId, blockedId) {
  return Boolean(db.prepare('SELECT 1 FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?').get(blockerId, blockedId));
}

function isBlockedBetween(a, b) {
  return Boolean(db.prepare(`
    SELECT 1 FROM blocked_users
    WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)
  `).get(a, b, b, a));
}

function isMessageSavedByUser(messageId, userId) {
  if (!userId) return false;
  return Boolean(db.prepare('SELECT 1 FROM saved_messages WHERE user_id = ? AND message_id = ?').get(userId, messageId));
}

function getMessageReactions(messageId) {
  return db.prepare(`
    SELECT r.user_id, r.emoji, u.display_name, u.avatar_color, u.avatar_url
    FROM message_reactions r
    JOIN users u ON u.id = r.user_id
    WHERE r.message_id = ?
    ORDER BY r.created_at ASC
  `).all(messageId).map((r) => ({
    userId: r.user_id,
    emoji: r.emoji,
    displayName: r.display_name,
    avatarColor: r.avatar_color,
    avatarUrl: r.avatar_url || null,
  }));
}

function serializeMessageRow(row, currentUserId = 0) {
  if (!row) return null;
  let sender = null;
  if (row.sender_id) {
    sender = {
      id: row.sender_id,
      username: row.sender_username,
      displayName: row.sender_display_name,
      avatarColor: row.sender_avatar_color,
      avatarUrl: row.sender_avatar_url || null,
    };
  }

  let replyTo = null;
  if (row.reply_to_id) {
    const r = db.prepare(`
      SELECT m.id, m.type, m.content, m.is_recalled, m.attachment_name, u.display_name AS sender_name
      FROM messages m
      LEFT JOIN users u ON u.id = m.sender_id
      WHERE m.id = ?
    `).get(row.reply_to_id);
    if (r) {
      replyTo = {
        id: r.id,
        type: r.type,
        content: r.is_recalled ? 'Tin nhắn đã bị thu hồi' : r.content,
        attachmentName: r.is_recalled ? null : r.attachment_name,
        isRecalled: Boolean(r.is_recalled),
        senderName: r.sender_name || 'Hệ thống',
      };
    }
  }

  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    sender,
    type: row.type,
    content: row.is_recalled ? '' : row.content,
    attachmentUrl: row.is_recalled ? null : row.attachment_url,
    attachmentName: row.is_recalled ? null : row.attachment_name,
    attachmentSize: row.is_recalled ? null : row.attachment_size,
    attachmentMime: row.is_recalled ? null : row.attachment_mime,
    replyToId: row.reply_to_id,
    replyTo,
    isRecalled: Boolean(row.is_recalled),
    isSaved: currentUserId ? isMessageSavedByUser(row.id, currentUserId) : false,
    reactions: row.is_recalled ? [] : getMessageReactions(row.id),
    createdAt: row.created_at,
    editedAt: row.edited_at || null,
  };
}

function getSerializedMessage(messageId, currentUserId = 0) {
  const row = db.prepare(`
    SELECT m.*, u.username AS sender_username, u.display_name AS sender_display_name,
           u.avatar_color AS sender_avatar_color, u.avatar_url AS sender_avatar_url
    FROM messages m
    LEFT JOIN users u ON u.id = m.sender_id
    WHERE m.id = ?
  `).get(messageId);
  return serializeMessageRow(row, currentUserId);
}

function serializeConversationForUser(conversationId, userId) {
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(conversationId);
  if (!conv) return null;

  const memberRows = db.prepare(`
    SELECT cm.role, cm.last_read_message_id, cm.muted, cm.cleared_before_id, cm.is_hidden, cm.joined_at,
           u.id, u.username, u.display_name, u.bio, u.avatar_color, u.avatar_url, u.last_seen_at
    FROM conversation_members cm
    JOIN users u ON u.id = cm.user_id
    WHERE cm.conversation_id = ?
    ORDER BY cm.joined_at ASC
  `).all(conversationId);

  const meMember = memberRows.find((m) => m.id === userId);
  if (!meMember) return null;

  const nickMap = getNicknameMap(userId);
  const members = memberRows.map((m) => ({
    ...serializeUser(m, nickMap.get(m.id) || null),
    role: m.role,
    lastReadMessageId: m.last_read_message_id,
    joinedAt: m.joined_at,
  }));

  const otherUser = conv.type === 'direct'
    ? members.find((m) => m.id !== userId) || members[0]
    : null;

  const isFriend = otherUser
    ? Boolean(db.prepare('SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?').get(userId, otherUser.id))
    : false;

  const clearedBefore = meMember.cleared_before_id || 0;

  const lastMsgRow = db.prepare(`
    SELECT m.*, u.username AS sender_username, u.display_name AS sender_display_name,
           u.avatar_color AS sender_avatar_color, u.avatar_url AS sender_avatar_url
    FROM messages m
    LEFT JOIN users u ON u.id = m.sender_id
    WHERE m.conversation_id = ?
      AND m.id > ?
      AND NOT EXISTS (SELECT 1 FROM deleted_messages dm WHERE dm.message_id = m.id AND dm.user_id = ?)
    ORDER BY m.id DESC
    LIMIT 1
  `).get(conversationId, clearedBefore, userId);

  const unreadCount = db.prepare(`
    SELECT COUNT(*) AS count
    FROM messages m
    WHERE m.conversation_id = ?
      AND m.id > ?
      AND m.id > ?
      AND m.type != 'system'
      AND (m.sender_id IS NULL OR m.sender_id != ?)
      AND NOT EXISTS (SELECT 1 FROM deleted_messages dm WHERE dm.message_id = m.id AND dm.user_id = ?)
  `).get(conversationId, meMember.last_read_message_id || 0, clearedBefore, userId, userId).count;

  const pinnedMessage = conv.pinned_message_id && conv.pinned_message_id > clearedBefore
    ? getSerializedMessage(conv.pinned_message_id, userId)
    : null;

  const blockedByMe = otherUser ? hasBlocked(userId, otherUser.id) : false;
  const blockedMe = otherUser ? hasBlocked(otherUser.id, userId) : false;

  return {
    id: conv.id,
    type: conv.type,
    name: conv.type === 'group' ? conv.name : (otherUser?.nickname || otherUser?.displayName || 'Người dùng'),
    avatarColor: conv.type === 'group' ? conv.avatar_color : (otherUser?.avatarColor || '#0EA5E9'),
    avatarUrl: conv.type === 'group' ? (conv.avatar_url || null) : (otherUser?.avatarUrl || null),
    otherUser,
    isFriend,
    members,
    memberCount: members.length,
    myRole: meMember.role,
    muted: Boolean(meMember.muted),
    blockedByMe,
    blockedMe,
    lastReadMessageId: meMember.last_read_message_id || 0,
    lastMessage: serializeMessageRow(lastMsgRow, userId),
    unreadCount,
    pinnedMessage,
    createdBy: conv.created_by,
    createdAt: conv.created_at,
    updatedAt: conv.updated_at,
  };
}

function listConversationsForUser(userId) {
  const rows = db.prepare(`
    SELECT c.id
    FROM conversations c
    JOIN conversation_members cm ON cm.conversation_id = c.id
    WHERE cm.user_id = ? AND cm.is_hidden = 0
    ORDER BY c.updated_at DESC, c.id DESC
  `).all(userId);
  return rows.map((r) => serializeConversationForUser(r.id, userId)).filter(Boolean);
}

function emitConversationUpdateToMembers(conversationId) {
  const memberIds = getConversationMemberIds(conversationId);
  for (const uid of memberIds) {
    const conv = serializeConversationForUser(conversationId, uid);
    if (conv) {
      io.to(`user:${uid}`).emit('conversation:updated', conv);
    }
  }
}

function createSystemMessage(conversationId, content) {
  const now = Date.now();
  const info = db.prepare(`
    INSERT INTO messages (conversation_id, sender_id, type, content, created_at)
    VALUES (?, NULL, 'system', ?, ?)
  `).run(conversationId, content, now);
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, conversationId);
  const msg = getSerializedMessage(Number(info.lastInsertRowid));
  const memberIds = getConversationMemberIds(conversationId);
  for (const uid of memberIds) {
    io.to(`user:${uid}`).emit('message:new', msg);
  }
  return msg;
}

function createAndBroadcastMessage(userId, conversationId, payload) {
  if (!isMember(conversationId, userId)) {
    throw Object.assign(new Error('Bạn không thuộc cuộc trò chuyện này'), { status: 403 });
  }

  const convRow = db.prepare('SELECT type FROM conversations WHERE id = ?').get(conversationId);
  if (convRow?.type === 'direct') {
    const memberIds = getConversationMemberIds(conversationId);
    const otherId = memberIds.find((id) => id !== userId);
    if (otherId) {
      if (hasBlocked(userId, otherId)) {
        throw Object.assign(new Error('Bạn đã chặn người này. Hãy bỏ chặn để tiếp tục nhắn tin.'), { status: 403 });
      }
      if (hasBlocked(otherId, userId)) {
        throw Object.assign(new Error('Bạn không thể gửi tin nhắn cho người dùng này.'), { status: 403 });
      }
    }
  }

  const type = ['text', 'image', 'file'].includes(payload.type) ? payload.type : 'text';
  const content = typeof payload.content === 'string' ? payload.content.trim().slice(0, 4000) : '';
  const attachmentUrl = typeof payload.attachmentUrl === 'string' && (payload.attachmentUrl.startsWith('/uploads/') || payload.attachmentUrl.startsWith('/demo-moments/'))
    ? payload.attachmentUrl
    : null;
  const attachmentName = typeof payload.attachmentName === 'string'
    ? path.basename(payload.attachmentName).slice(0, 200)
    : null;
  const attachmentSize = Number.isFinite(Number(payload.attachmentSize)) ? Number(payload.attachmentSize) : null;
  const attachmentMime = typeof payload.attachmentMime === 'string' ? payload.attachmentMime.slice(0, 120) : null;

  if (type === 'text' && !content) {
    throw Object.assign(new Error('Tin nhắn không được để trống'), { status: 400 });
  }
  if ((type === 'image' || type === 'file') && !attachmentUrl) {
    throw Object.assign(new Error('Thiếu tệp đính kèm'), { status: 400 });
  }

  let replyToId = null;
  if (payload.replyToId) {
    const replyRow = db.prepare('SELECT id FROM messages WHERE id = ? AND conversation_id = ?').get(Number(payload.replyToId), conversationId);
    if (replyRow) replyToId = replyRow.id;
  }

  const now = Date.now();
  const info = db.prepare(`
    INSERT INTO messages (conversation_id, sender_id, type, content, attachment_url, attachment_name, attachment_size, attachment_mime, reply_to_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    conversationId,
    userId,
    type,
    content,
    attachmentUrl,
    attachmentName,
    attachmentSize,
    attachmentMime,
    replyToId,
    now,
  );
  const messageId = Number(info.lastInsertRowid);

  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, conversationId);
  db.prepare('UPDATE conversation_members SET is_hidden = 0 WHERE conversation_id = ?').run(conversationId);
  db.prepare(`
    UPDATE conversation_members
    SET last_read_message_id = CASE WHEN last_read_message_id < ? THEN ? ELSE last_read_message_id END
    WHERE conversation_id = ? AND user_id = ?
  `).run(messageId, messageId, conversationId, userId);

  const msg = getSerializedMessage(messageId, userId);
  const memberIds = getConversationMemberIds(conversationId);
  for (const uid of memberIds) {
    io.to(`user:${uid}`).emit('message:new', msg);
  }
  return msg;
}

function getRelationshipStatus(meId, targetId) {
  if (meId === targetId) return { status: 'self', requestId: null };
  const f = db.prepare('SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?').get(meId, targetId);
  if (f) return { status: 'friends', requestId: null };
  const outgoing = db.prepare(`
    SELECT id FROM friend_requests WHERE sender_id = ? AND receiver_id = ? AND status = 'pending'
  `).get(meId, targetId);
  if (outgoing) return { status: 'outgoing', requestId: outgoing.id };
  const incoming = db.prepare(`
    SELECT id FROM friend_requests WHERE sender_id = ? AND receiver_id = ? AND status = 'pending'
  `).get(targetId, meId);
  if (incoming) return { status: 'incoming', requestId: incoming.id };
  return { status: 'none', requestId: null };
}

function getFriendsPayload(userId) {
  const nickMap = getNicknameMap(userId);
  const friends = db.prepare(`
    SELECT u.id, u.username, u.email, u.email_verified, u.phone, u.display_name, u.bio, u.avatar_color, u.avatar_url, u.last_seen_at, u.created_at
    FROM friendships f
    JOIN users u ON u.id = f.friend_id
    WHERE f.user_id = ?
    ORDER BY u.display_name COLLATE NOCASE ASC
  `).all(userId).map((r) => serializeUser(r, nickMap.get(r.id) || null));

  const incoming = db.prepare(`
    SELECT fr.id, fr.created_at,
           u.id AS u_id, u.username, u.display_name, u.bio, u.avatar_color, u.avatar_url, u.last_seen_at, u.created_at AS u_created_at
    FROM friend_requests fr
    JOIN users u ON u.id = fr.sender_id
    WHERE fr.receiver_id = ? AND fr.status = 'pending'
    ORDER BY fr.created_at DESC
  `).all(userId).map((r) => ({
    id: r.id,
    createdAt: r.created_at,
    user: serializeUser({
      id: r.u_id,
      username: r.username,
      display_name: r.display_name,
      bio: r.bio,
      avatar_color: r.avatar_color,
      avatar_url: r.avatar_url,
      last_seen_at: r.last_seen_at,
      created_at: r.u_created_at,
    }),
  }));

  const outgoing = db.prepare(`
    SELECT fr.id, fr.created_at,
           u.id AS u_id, u.username, u.display_name, u.bio, u.avatar_color, u.avatar_url, u.last_seen_at, u.created_at AS u_created_at
    FROM friend_requests fr
    JOIN users u ON u.id = fr.receiver_id
    WHERE fr.sender_id = ? AND fr.status = 'pending'
    ORDER BY fr.created_at DESC
  `).all(userId).map((r) => ({
    id: r.id,
    createdAt: r.created_at,
    user: serializeUser({
      id: r.u_id,
      username: r.username,
      display_name: r.display_name,
      bio: r.bio,
      avatar_color: r.avatar_color,
      avatar_url: r.avatar_url,
      last_seen_at: r.last_seen_at,
      created_at: r.u_created_at,
    }),
  }));

  return { friends, incoming, outgoing };
}

function requireAuth(req, res, next) {
  const token = extractToken(req);
  const payload = verifyToken(token);
  if (!payload || !payload.uid) {
    res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục' });
    return;
  }
  const user = getUserRow(payload.uid);
  if (!user) {
    res.status(401).json({ error: 'Tài khoản không tồn tại' });
    return;
  }
  req.user = user;
  req.userId = user.id;
  next();
}

function pickRandomColor(seed = '') {
  if (!seed) return AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

// ==================== HEALTH & AUTH ROUTES ====================

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, uptime: Math.floor(process.uptime()) });
});

function createEmailVerificationCode(userId, email) {
  const code = String(crypto.randomInt(100000, 1000000));
  const now = Date.now();
  const expiresAt = now + 15 * 60 * 1000;
  db.prepare('UPDATE email_verifications SET used = 1 WHERE user_id = ? AND used = 0').run(userId);
  db.prepare(`
    INSERT INTO email_verifications (user_id, email, code, expires_at, used, created_at)
    VALUES (?, ?, ?, ?, 0, ?)
  `).run(userId, email, code, expiresAt, now);
  console.log(`[ZChat Email Verification] ${email} -> mã xác nhận: ${code}`);
  return code;
}

app.post('/api/auth/register', (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const displayName = String(req.body?.displayName || '').trim();
  const password = String(req.body?.password || '');

  if (!/^[a-z0-9._-]{3,24}$/.test(username)) {
    res.status(400).json({ error: 'Tên đăng nhập gồm 3–24 ký tự (chữ thường không dấu, số, dấu . _ -)' });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Email không hợp lệ' });
    return;
  }
  if (displayName.length < 2 || displayName.length > 40) {
    res.status(400).json({ error: 'Tên hiển thị từ 2 đến 40 ký tự' });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ error: 'Mật khẩu phải có ít nhất 6 ký tự' });
    return;
  }

  const existingUser = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existingUser) {
    res.status(409).json({ error: 'Tên đăng nhập đã được sử dụng' });
    return;
  }
  const existingEmail = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existingEmail) {
    res.status(409).json({ error: 'Email này đã được đăng ký' });
    return;
  }

  const now = Date.now();
  const avatarColor = pickRandomColor(username);
  const info = db.prepare(`
    INSERT INTO users (username, email, email_verified, display_name, password_hash, bio, avatar_color, last_seen_at, created_at)
    VALUES (?, ?, 0, ?, ?, '', ?, ?, ?)
  `).run(username, email, displayName, hashPassword(password), avatarColor, now, now);

  const userId = Number(info.lastInsertRowid);
  const code = createEmailVerificationCode(userId, email);
  res.status(201).json({
    requiresVerification: true,
    email,
    devCode: code,
    message: 'Vui lòng nhập mã xác nhận 6 số để kích hoạt email.',
  });
});

app.post('/api/auth/login', (req, res) => {
  const identifier = String(req.body?.identifier || req.body?.username || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  const row = db.prepare('SELECT * FROM users WHERE email = ? OR username = ?').get(identifier, identifier);
  if (!row || !verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: 'Email / tên đăng nhập hoặc mật khẩu không đúng' });
    return;
  }

  if (!row.email_verified) {
    const targetEmail = row.email || `${row.username}@zchat.local`;
    if (!row.email) {
      db.prepare('UPDATE users SET email = ? WHERE id = ?').run(targetEmail, row.id);
    }
    const code = createEmailVerificationCode(row.id, targetEmail);
    res.status(403).json({
      requiresVerification: true,
      email: targetEmail,
      devCode: code,
      error: 'Tài khoản chưa xác nhận email. Vui lòng nhập mã xác nhận để tiếp tục.',
    });
    return;
  }

  const token = signToken({ uid: row.id });
  const user = serializeUser(row);
  res.json({ token, user });
});

app.post('/api/auth/verify-email', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();

  if (!email || !/^\d{6}$/.test(code)) {
    res.status(400).json({ error: 'Vui lòng nhập đúng mã xác nhận gồm 6 chữ số' });
    return;
  }

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user) {
    res.status(404).json({ error: 'Không tìm thấy tài khoản với email này' });
    return;
  }

  const record = db.prepare(`
    SELECT * FROM email_verifications
    WHERE user_id = ? AND email = ? AND used = 0
    ORDER BY id DESC
    LIMIT 1
  `).get(user.id, email);

  if (!record || record.code !== code) {
    res.status(400).json({ error: 'Mã xác nhận không chính xác' });
    return;
  }
  if (record.expires_at < Date.now()) {
    res.status(400).json({ error: 'Mã xác nhận đã hết hạn, vui lòng gửi lại mã mới' });
    return;
  }

  db.prepare('UPDATE email_verifications SET used = 1 WHERE id = ?').run(record.id);
  db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(user.id);

  const updated = getUserRow(user.id);
  const token = signToken({ uid: user.id });
  res.json({ token, user: serializeUser(updated) });
});

app.post('/api/auth/resend-code', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user) {
    res.status(404).json({ error: 'Không tìm thấy email này' });
    return;
  }
  if (user.email_verified) {
    res.status(400).json({ error: 'Email này đã được xác nhận trước đó' });
    return;
  }
  const code = createEmailVerificationCode(user.id, email);
  res.json({ ok: true, email, devCode: code });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: serializeUser(req.user) });
});

// ==================== USER ROUTES ====================

app.put('/api/users/me', requireAuth, (req, res) => {
  const displayName = req.body?.displayName !== undefined
    ? String(req.body.displayName).trim()
    : req.user.display_name;
  const bio = req.body?.bio !== undefined
    ? String(req.body.bio).trim().slice(0, 160)
    : req.user.bio;
  const phone = req.body?.phone !== undefined
    ? String(req.body.phone).trim().slice(0, 20)
    : (req.user.phone || '');
  const email = req.body?.email !== undefined
    ? String(req.body.email).trim().toLowerCase()
    : (req.user.email || '');
  const avatarColor = req.body?.avatarColor && /^#[0-9a-fA-F]{6}$/.test(req.body.avatarColor)
    ? req.body.avatarColor
    : req.user.avatar_color;

  if (displayName.length < 2 || displayName.length > 40) {
    res.status(400).json({ error: 'Tên hiển thị từ 2 đến 40 ký tự' });
    return;
  }
  if (phone && !/^[0-9+\-\s().]{7,20}$/.test(phone)) {
    res.status(400).json({ error: 'Số điện thoại không hợp lệ' });
    return;
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Email không hợp lệ' });
    return;
  }
  if (email && email !== (req.user.email || '').toLowerCase()) {
    const dup = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, req.userId);
    if (dup) {
      res.status(409).json({ error: 'Email này đã được tài khoản khác sử dụng' });
      return;
    }
  }

  db.prepare(`
    UPDATE users SET display_name = ?, bio = ?, phone = ?, email = ?, avatar_color = ? WHERE id = ?
  `).run(displayName, bio, phone, email || null, avatarColor, req.userId);

  const updated = serializeUser(getUserRow(req.userId));
  io.emit('user:updated', updated);
  res.json({ user: updated });
});

app.put('/api/users/me/password', requireAuth, (req, res) => {
  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');

  if (newPassword.length < 6) {
    res.status(400).json({ error: 'Mật khẩu mới phải có ít nhất 6 ký tự' });
    return;
  }

  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.userId);
  if (!row || !verifyPassword(currentPassword, row.password_hash)) {
    res.status(400).json({ error: 'Mật khẩu hiện tại không đúng' });
    return;
  }

  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), req.userId);
  res.json({ ok: true });
});

app.put('/api/nicknames/:targetUserId', requireAuth, (req, res) => {
  const targetId = Number(req.params.targetUserId);
  if (!targetId || targetId === req.userId) {
    res.status(400).json({ error: 'Người dùng không hợp lệ' });
    return;
  }
  const target = getUserRow(targetId);
  if (!target) {
    res.status(404).json({ error: 'Không tìm thấy người dùng' });
    return;
  }

  const nickname = String(req.body?.nickname || '').trim().slice(0, 40);
  if (!nickname) {
    db.prepare('DELETE FROM user_nicknames WHERE owner_id = ? AND target_id = ?').run(req.userId, targetId);
  } else {
    db.prepare(`
      INSERT INTO user_nicknames (owner_id, target_id, nickname, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(owner_id, target_id) DO UPDATE SET nickname = excluded.nickname, updated_at = excluded.updated_at
    `).run(req.userId, targetId, nickname, Date.now());
  }

  const key = makeDirectKey(req.userId, targetId);
  const conv = db.prepare('SELECT id FROM conversations WHERE direct_key = ?').get(key);
  if (conv) {
    const updatedConv = serializeConversationForUser(conv.id, req.userId);
    if (updatedConv) io.to(`user:${req.userId}`).emit('conversation:updated', updatedConv);
  }
  io.to(`user:${req.userId}`).emit('friend:update');
  res.json({ ok: true, targetUserId: targetId, nickname: nickname || null });
});

app.post('/api/users/me/avatar', requireAuth, (req, res) => {
  avatarUpload.single('avatar')(req, res, (err) => {
    if (err) {
      res.status(400).json({ error: err.message || 'Không thể tải ảnh đại diện' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'Chưa chọn tệp ảnh' });
      return;
    }
    const avatarUrl = `/uploads/${req.file.filename}`;
    db.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').run(avatarUrl, req.userId);
    const updated = serializeUser(getUserRow(req.userId));
    io.emit('user:updated', updated);
    res.json({ user: updated });
  });
});

app.get('/api/users/search', requireAuth, (req, res) => {
  const q = String(req.query.q || '').trim();
  const like = `%${q}%`;
  const rows = q
    ? db.prepare(`
        SELECT id, username, display_name, bio, avatar_color, avatar_url, last_seen_at, created_at
        FROM users
        WHERE id != ? AND (username LIKE ? OR display_name LIKE ?)
        ORDER BY display_name COLLATE NOCASE ASC
        LIMIT 30
      `).all(req.userId, like, like)
    : db.prepare(`
        SELECT id, username, display_name, bio, avatar_color, avatar_url, last_seen_at, created_at
        FROM users
        WHERE id != ?
        ORDER BY display_name COLLATE NOCASE ASC
        LIMIT 30
      `).all(req.userId);

  const users = rows.map((r) => ({
    ...serializeUser(r),
    relationship: getRelationshipStatus(req.userId, r.id),
  }));
  res.json({ users });
});

// ==================== FRIEND ROUTES ====================

app.get('/api/friends', requireAuth, (req, res) => {
  res.json(getFriendsPayload(req.userId));
});

app.post('/api/friends/request', requireAuth, (req, res) => {
  const targetId = Number(req.body?.userId);
  if (!targetId || targetId === req.userId) {
    res.status(400).json({ error: 'Người dùng không hợp lệ' });
    return;
  }
  const target = getUserRow(targetId);
  if (!target) {
    res.status(404).json({ error: 'Không tìm thấy người dùng' });
    return;
  }

  const rel = getRelationshipStatus(req.userId, targetId);
  if (rel.status === 'friends') {
    res.status(409).json({ error: 'Hai bạn đã là bạn bè' });
    return;
  }
  if (rel.status === 'outgoing') {
    res.status(409).json({ error: 'Bạn đã gửi lời mời trước đó' });
    return;
  }

  const now = Date.now();
  if (rel.status === 'incoming') {
    db.prepare(`UPDATE friend_requests SET status = 'accepted', updated_at = ? WHERE id = ?`).run(now, rel.requestId);
    db.prepare('INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)').run(req.userId, targetId, now);
    db.prepare('INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)').run(targetId, req.userId, now);
    io.to(`user:${req.userId}`).emit('friend:update');
    io.to(`user:${targetId}`).emit('friend:update');
    res.json({ status: 'friends' });
    return;
  }

  const existingOld = db.prepare('SELECT id FROM friend_requests WHERE sender_id = ? AND receiver_id = ?').get(req.userId, targetId);
  if (existingOld) {
    db.prepare(`UPDATE friend_requests SET status = 'pending', updated_at = ?, created_at = ? WHERE id = ?`).run(now, now, existingOld.id);
  } else {
    db.prepare(`INSERT INTO friend_requests (sender_id, receiver_id, status, created_at, updated_at) VALUES (?, ?, 'pending', ?, ?)`).run(req.userId, targetId, now, now);
  }

  io.to(`user:${req.userId}`).emit('friend:update');
  io.to(`user:${targetId}`).emit('friend:update');
  res.status(201).json({ status: 'outgoing' });
});

app.post('/api/friends/requests/:id/respond', requireAuth, (req, res) => {
  const reqId = Number(req.params.id);
  const action = req.body?.action;
  if (action !== 'accept' && action !== 'reject') {
    res.status(400).json({ error: 'Hành động không hợp lệ' });
    return;
  }
  const fr = db.prepare(`SELECT * FROM friend_requests WHERE id = ? AND receiver_id = ? AND status = 'pending'`).get(reqId, req.userId);
  if (!fr) {
    res.status(404).json({ error: 'Không tìm thấy lời mời kết bạn' });
    return;
  }
  const now = Date.now();
  if (action === 'accept') {
    db.prepare(`UPDATE friend_requests SET status = 'accepted', updated_at = ? WHERE id = ?`).run(now, reqId);
    db.prepare('INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)').run(req.userId, fr.sender_id, now);
    db.prepare('INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)').run(fr.sender_id, req.userId, now);
  } else {
    db.prepare(`UPDATE friend_requests SET status = 'rejected', updated_at = ? WHERE id = ?`).run(now, reqId);
  }

  io.to(`user:${req.userId}`).emit('friend:update');
  io.to(`user:${fr.sender_id}`).emit('friend:update');
  res.json({ ok: true, action });
});

app.delete('/api/friends/requests/:id', requireAuth, (req, res) => {
  const reqId = Number(req.params.id);
  const fr = db.prepare(`SELECT * FROM friend_requests WHERE id = ? AND sender_id = ? AND status = 'pending'`).get(reqId, req.userId);
  if (!fr) {
    res.status(404).json({ error: 'Không tìm thấy lời mời đã gửi' });
    return;
  }
  db.prepare('DELETE FROM friend_requests WHERE id = ?').run(reqId);
  io.to(`user:${req.userId}`).emit('friend:update');
  io.to(`user:${fr.receiver_id}`).emit('friend:update');
  res.json({ ok: true });
});

app.delete('/api/friends/:friendId', requireAuth, (req, res) => {
  const friendId = Number(req.params.friendId);
  db.prepare('DELETE FROM friendships WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)').run(req.userId, friendId, friendId, req.userId);
  const key = makeDirectKey(req.userId, friendId);
  const conv = db.prepare('SELECT id FROM conversations WHERE direct_key = ?').get(key);
  if (conv) emitConversationUpdateToMembers(conv.id);
  io.to(`user:${req.userId}`).emit('friend:update');
  io.to(`user:${friendId}`).emit('friend:update');
  res.json({ ok: true });
});

// ==================== CONVERSATION ROUTES ====================

app.get('/api/conversations', requireAuth, (req, res) => {
  res.json({ conversations: listConversationsForUser(req.userId) });
});

app.post('/api/conversations/direct', requireAuth, (req, res) => {
  const targetId = Number(req.body?.userId);
  if (!targetId || targetId === req.userId) {
    res.status(400).json({ error: 'Người dùng không hợp lệ' });
    return;
  }
  const target = getUserRow(targetId);
  if (!target) {
    res.status(404).json({ error: 'Không tìm thấy người dùng' });
    return;
  }

  const key = makeDirectKey(req.userId, targetId);
  let conv = db.prepare('SELECT id FROM conversations WHERE direct_key = ?').get(key);
  if (!conv) {
    const now = Date.now();
    const info = db.prepare(`
      INSERT INTO conversations (type, name, avatar_color, direct_key, created_by, created_at, updated_at)
      VALUES ('direct', NULL, ?, ?, ?, ?, ?)
    `).run(target.avatar_color, key, req.userId, now, now);
    const convId = Number(info.lastInsertRowid);
    db.prepare('INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(convId, req.userId, 'member', now);
    db.prepare('INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(convId, targetId, 'member', now);
    conv = { id: convId };
    emitConversationUpdateToMembers(convId);
  } else {
    db.prepare('UPDATE conversation_members SET is_hidden = 0 WHERE conversation_id = ? AND user_id = ?').run(conv.id, req.userId);
  }

  res.json({ conversation: serializeConversationForUser(conv.id, req.userId) });
});

app.post('/api/conversations/group', requireAuth, (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 60);
  const rawMembers = Array.isArray(req.body?.memberIds) ? req.body.memberIds : [];
  const memberIds = [...new Set(rawMembers.map(Number).filter((id) => id && id !== req.userId))];

  if (name.length < 2) {
    res.status(400).json({ error: 'Tên nhóm cần ít nhất 2 ký tự' });
    return;
  }
  if (memberIds.length < 1) {
    res.status(400).json({ error: 'Hãy chọn ít nhất 1 thành viên để tạo nhóm' });
    return;
  }

  const validMembers = memberIds.filter((id) => Boolean(getUserRow(id)));
  if (validMembers.length < 1) {
    res.status(400).json({ error: 'Không tìm thấy thành viên hợp lệ' });
    return;
  }

  const now = Date.now();
  const color = pickRandomColor(name);
  const info = db.prepare(`
    INSERT INTO conversations (type, name, avatar_color, direct_key, created_by, created_at, updated_at)
    VALUES ('group', ?, ?, NULL, ?, ?, ?)
  `).run(name, color, req.userId, now, now);
  const convId = Number(info.lastInsertRowid);

  const insertMember = db.prepare('INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)');
  insertMember.run(convId, req.userId, 'admin', now);
  for (const uid of validMembers) {
    insertMember.run(convId, uid, 'member', now);
  }

  createSystemMessage(convId, `${req.user.display_name} đã tạo nhóm "${name}"`);
  emitConversationUpdateToMembers(convId);

  res.status(201).json({ conversation: serializeConversationForUser(convId, req.userId) });
});

app.patch('/api/conversations/:id', requireAuth, (req, res) => {
  const convId = Number(req.params.id);
  if (!isMember(convId, req.userId)) {
    res.status(403).json({ error: 'Bạn không thuộc cuộc trò chuyện này' });
    return;
  }
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
  if (!conv) {
    res.status(404).json({ error: 'Không tìm thấy cuộc trò chuyện' });
    return;
  }

  if (req.body?.muted !== undefined) {
    db.prepare('UPDATE conversation_members SET muted = ? WHERE conversation_id = ? AND user_id = ?')
      .run(req.body.muted ? 1 : 0, convId, req.userId);
  }

  if (conv.type === 'group') {
    if (req.body?.name !== undefined) {
      const nextName = String(req.body.name).trim().slice(0, 60);
      if (nextName.length < 2) {
        res.status(400).json({ error: 'Tên nhóm cần ít nhất 2 ký tự' });
        return;
      }
      if (nextName !== conv.name) {
        db.prepare('UPDATE conversations SET name = ?, updated_at = ? WHERE id = ?').run(nextName, Date.now(), convId);
        createSystemMessage(convId, `${req.user.display_name} đã đổi tên nhóm thành "${nextName}"`);
      }
    }
    if (req.body?.avatarColor && /^#[0-9a-fA-F]{6}$/.test(req.body.avatarColor)) {
      db.prepare('UPDATE conversations SET avatar_color = ? WHERE id = ?').run(req.body.avatarColor, convId);
    }
  }

  emitConversationUpdateToMembers(convId);
  res.json({ conversation: serializeConversationForUser(convId, req.userId) });
});

app.post('/api/conversations/:id/members', requireAuth, (req, res) => {
  const convId = Number(req.params.id);
  if (!isMember(convId, req.userId)) {
    res.status(403).json({ error: 'Bạn không thuộc cuộc trò chuyện này' });
    return;
  }
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
  if (!conv || conv.type !== 'group') {
    res.status(400).json({ error: 'Chỉ có thể thêm thành viên vào nhóm chat' });
    return;
  }

  const rawIds = Array.isArray(req.body?.memberIds) ? req.body.memberIds : [];
  const addedNames = [];
  const now = Date.now();
  for (const uid of new Set(rawIds.map(Number))) {
    if (!uid || isMember(convId, uid)) continue;
    const u = getUserRow(uid);
    if (!u) continue;
    db.prepare('INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)')
      .run(convId, uid, 'member', now);
    addedNames.push(u.display_name);
  }

  if (addedNames.length > 0) {
    createSystemMessage(convId, `${req.user.display_name} đã thêm ${addedNames.join(', ')} vào nhóm`);
    emitConversationUpdateToMembers(convId);
  }
  res.json({ conversation: serializeConversationForUser(convId, req.userId) });
});

app.post('/api/conversations/:id/leave', requireAuth, (req, res) => {
  const convId = Number(req.params.id);
  if (!isMember(convId, req.userId)) {
    res.status(403).json({ error: 'Bạn không thuộc cuộc trò chuyện này' });
    return;
  }
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
  if (!conv || conv.type !== 'group') {
    res.status(400).json({ error: 'Không thể rời cuộc trò chuyện cá nhân' });
    return;
  }

  db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?').run(convId, req.userId);
  const remaining = getConversationMemberIds(convId);
  if (remaining.length === 0) {
    db.prepare('DELETE FROM conversations WHERE id = ?').run(convId);
  } else {
    createSystemMessage(convId, `${req.user.display_name} đã rời khỏi nhóm`);
    emitConversationUpdateToMembers(convId);
  }

  io.to(`user:${req.userId}`).emit('conversation:removed', { conversationId: convId });
  res.json({ ok: true });
});

app.delete('/api/conversations/:id', requireAuth, (req, res) => {
  const convId = Number(req.params.id);
  if (!isMember(convId, req.userId)) {
    res.status(403).json({ error: 'Bạn không thuộc cuộc trò chuyện này' });
    return;
  }
  const latest = db.prepare('SELECT MAX(id) AS maxId FROM messages WHERE conversation_id = ?').get(convId);
  const maxId = latest?.maxId || 0;
  db.prepare(`
    UPDATE conversation_members
    SET cleared_before_id = CASE WHEN cleared_before_id < ? THEN ? ELSE cleared_before_id END,
        last_read_message_id = CASE WHEN last_read_message_id < ? THEN ? ELSE last_read_message_id END,
        is_hidden = 1
    WHERE conversation_id = ? AND user_id = ?
  `).run(maxId, maxId, maxId, maxId, convId, req.userId);

  io.to(`user:${req.userId}`).emit('conversation:removed', { conversationId: convId });
  res.json({ ok: true, conversationId: convId });
});

// ==================== MESSAGE & MEDIA ROUTES ====================

app.get('/api/conversations/:id/messages', requireAuth, (req, res) => {
  const convId = Number(req.params.id);
  const mem = db.prepare('SELECT cleared_before_id FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, req.userId);
  if (!mem) {
    res.status(403).json({ error: 'Bạn không thuộc cuộc trò chuyện này' });
    return;
  }
  const clearedBefore = mem.cleared_before_id || 0;
  const limit = Math.min(Math.max(Number(req.query.limit) || 40, 1), 100);
  const before = Number(req.query.before) || 0;

  const rows = before > 0
    ? db.prepare(`
        SELECT m.*, u.username AS sender_username, u.display_name AS sender_display_name,
               u.avatar_color AS sender_avatar_color, u.avatar_url AS sender_avatar_url
        FROM messages m
        LEFT JOIN users u ON u.id = m.sender_id
        WHERE m.conversation_id = ? AND m.id > ? AND m.id < ?
          AND NOT EXISTS (SELECT 1 FROM deleted_messages dm WHERE dm.message_id = m.id AND dm.user_id = ?)
        ORDER BY m.id DESC
        LIMIT ?
      `).all(convId, clearedBefore, before, req.userId, limit)
    : db.prepare(`
        SELECT m.*, u.username AS sender_username, u.display_name AS sender_display_name,
               u.avatar_color AS sender_avatar_color, u.avatar_url AS sender_avatar_url
        FROM messages m
        LEFT JOIN users u ON u.id = m.sender_id
        WHERE m.conversation_id = ? AND m.id > ?
          AND NOT EXISTS (SELECT 1 FROM deleted_messages dm WHERE dm.message_id = m.id AND dm.user_id = ?)
        ORDER BY m.id DESC
        LIMIT ?
      `).all(convId, clearedBefore, req.userId, limit);

  const hasMore = rows.length === limit;
  const messages = rows.reverse().map((r) => serializeMessageRow(r, req.userId));
  res.json({ messages, hasMore });
});

app.get('/api/conversations/:id/search', requireAuth, (req, res) => {
  const convId = Number(req.params.id);
  const mem = db.prepare('SELECT cleared_before_id FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, req.userId);
  if (!mem) {
    res.status(403).json({ error: 'Bạn không thuộc cuộc trò chuyện này' });
    return;
  }
  const q = String(req.query.q || '').trim();
  if (!q) {
    res.json({ messages: [] });
    return;
  }
  const like = `%${q}%`;
  const rows = db.prepare(`
    SELECT m.*, u.username AS sender_username, u.display_name AS sender_display_name,
           u.avatar_color AS sender_avatar_color, u.avatar_url AS sender_avatar_url
    FROM messages m
    LEFT JOIN users u ON u.id = m.sender_id
    WHERE m.conversation_id = ?
      AND m.id > ?
      AND m.is_recalled = 0
      AND m.type != 'system'
      AND NOT EXISTS (SELECT 1 FROM deleted_messages dm WHERE dm.message_id = m.id AND dm.user_id = ?)
      AND (m.content LIKE ? OR m.attachment_name LIKE ?)
    ORDER BY m.id DESC
    LIMIT 40
  `).all(convId, mem.cleared_before_id || 0, req.userId, like, like);
  res.json({ messages: rows.map((r) => serializeMessageRow(r, req.userId)) });
});

app.get('/api/conversations/:id/media', requireAuth, (req, res) => {
  const convId = Number(req.params.id);
  const mem = db.prepare('SELECT cleared_before_id FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, req.userId);
  if (!mem) {
    res.status(403).json({ error: 'Bạn không thuộc cuộc trò chuyện này' });
    return;
  }
  const clearedBefore = mem.cleared_before_id || 0;
  const images = db.prepare(`
    SELECT id, attachment_url, attachment_name, attachment_size, created_at
    FROM messages m
    WHERE m.conversation_id = ? AND m.id > ? AND m.type = 'image' AND m.is_recalled = 0
      AND NOT EXISTS (SELECT 1 FROM deleted_messages dm WHERE dm.message_id = m.id AND dm.user_id = ?)
    ORDER BY m.id DESC LIMIT 36
  `).all(convId, clearedBefore, req.userId).map((r) => ({
    id: r.id,
    url: r.attachment_url,
    name: r.attachment_name,
    size: r.attachment_size,
    createdAt: r.created_at,
  }));

  const files = db.prepare(`
    SELECT id, attachment_url, attachment_name, attachment_size, attachment_mime, created_at
    FROM messages m
    WHERE m.conversation_id = ? AND m.id > ? AND m.type = 'file' AND m.is_recalled = 0
      AND NOT EXISTS (SELECT 1 FROM deleted_messages dm WHERE dm.message_id = m.id AND dm.user_id = ?)
    ORDER BY m.id DESC LIMIT 36
  `).all(convId, clearedBefore, req.userId).map((r) => ({
    id: r.id,
    url: r.attachment_url,
    name: r.attachment_name,
    size: r.attachment_size,
    mime: r.attachment_mime,
    createdAt: r.created_at,
  }));

  res.json({ images, files });
});

app.get('/api/media/all', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT m.id, m.conversation_id, m.type, m.attachment_url, m.attachment_name,
           m.attachment_size, m.attachment_mime, m.created_at,
           c.type AS conv_type, c.name AS conv_name,
           u.display_name AS sender_name
    FROM messages m
    JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
    JOIN conversations c ON c.id = m.conversation_id
    LEFT JOIN users u ON u.id = m.sender_id
    WHERE m.type IN ('image', 'file')
      AND m.is_recalled = 0
      AND m.attachment_url IS NOT NULL
      AND m.id > cm.cleared_before_id
      AND NOT EXISTS (SELECT 1 FROM deleted_messages dm WHERE dm.message_id = m.id AND dm.user_id = ?)
    ORDER BY m.id DESC
    LIMIT 120
  `).all(req.userId, req.userId);

  const items = rows.map((r) => ({
    id: r.id,
    conversationId: r.conversation_id,
    convType: r.conv_type,
    convName: r.conv_name || 'Trò chuyện',
    senderName: r.sender_name || 'Hệ thống',
    type: r.type,
    url: r.attachment_url,
    name: r.attachment_name,
    size: r.attachment_size,
    mime: r.attachment_mime,
    createdAt: r.created_at,
  }));

  res.json({ items });
});

app.post('/api/conversations/:id/messages', requireAuth, (req, res) => {
  try {
    const convId = Number(req.params.id);
    const msg = createAndBroadcastMessage(req.userId, convId, req.body || {});
    res.status(201).json({ message: msg });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Không thể gửi tin nhắn' });
  }
});

app.post('/api/conversations/:id/read', requireAuth, (req, res) => {
  const convId = Number(req.params.id);
  if (!isMember(convId, req.userId)) {
    res.status(403).json({ error: 'Bạn không thuộc cuộc trò chuyện này' });
    return;
  }
  let messageId = Number(req.body?.messageId) || 0;
  if (!messageId) {
    const latest = db.prepare('SELECT MAX(id) AS id FROM messages WHERE conversation_id = ?').get(convId);
    messageId = latest?.id || 0;
  }
  if (messageId > 0) {
    db.prepare(`
      UPDATE conversation_members
      SET last_read_message_id = CASE WHEN last_read_message_id < ? THEN ? ELSE last_read_message_id END
      WHERE conversation_id = ? AND user_id = ?
    `).run(messageId, messageId, convId, req.userId);

    const memberIds = getConversationMemberIds(convId);
    for (const uid of memberIds) {
      io.to(`user:${uid}`).emit('message:read', {
        conversationId: convId,
        userId: req.userId,
        messageId,
      });
    }
  }
  res.json({ ok: true, messageId });
});

app.post('/api/conversations/:id/pin', requireAuth, (req, res) => {
  const convId = Number(req.params.id);
  if (!isMember(convId, req.userId)) {
    res.status(403).json({ error: 'Bạn không thuộc cuộc trò chuyện này' });
    return;
  }
  const messageId = req.body?.messageId ? Number(req.body.messageId) : null;
  if (messageId) {
    const msg = db.prepare('SELECT id, is_recalled FROM messages WHERE id = ? AND conversation_id = ?').get(messageId, convId);
    if (!msg || msg.is_recalled) {
      res.status(400).json({ error: 'Không thể ghim tin nhắn này' });
      return;
    }
  }
  db.prepare('UPDATE conversations SET pinned_message_id = ? WHERE id = ?').run(messageId, convId);
  if (messageId) {
    createSystemMessage(convId, `${req.user.display_name} đã ghim một tin nhắn`);
  } else {
    createSystemMessage(convId, `${req.user.display_name} đã bỏ ghim tin nhắn`);
  }
  emitConversationUpdateToMembers(convId);
  res.json({ ok: true, pinnedMessageId: messageId });
});

app.post('/api/messages/:id/react', requireAuth, (req, res) => {
  const messageId = Number(req.params.id);
  const emoji = String(req.body?.emoji || '');
  if (!ALLOWED_REACTIONS.has(emoji)) {
    res.status(400).json({ error: 'Biểu tượng cảm xúc không hợp lệ' });
    return;
  }
  const msg = db.prepare('SELECT id, conversation_id, is_recalled, type FROM messages WHERE id = ?').get(messageId);
  if (!msg || !isMember(msg.conversation_id, req.userId)) {
    res.status(403).json({ error: 'Không thể thả cảm xúc tin nhắn này' });
    return;
  }
  if (msg.is_recalled || msg.type === 'system') {
    res.status(400).json({ error: 'Không thể thả cảm xúc tin nhắn này' });
    return;
  }

  const existing = db.prepare('SELECT emoji FROM message_reactions WHERE message_id = ? AND user_id = ?').get(messageId, req.userId);
  if (existing && existing.emoji === emoji) {
    db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ?').run(messageId, req.userId);
  } else if (existing) {
    db.prepare('UPDATE message_reactions SET emoji = ?, created_at = ? WHERE message_id = ? AND user_id = ?')
      .run(emoji, Date.now(), messageId, req.userId);
  } else {
    db.prepare('INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)')
      .run(messageId, req.userId, emoji, Date.now());
  }

  const reactions = getMessageReactions(messageId);
  const memberIds = getConversationMemberIds(msg.conversation_id);
  for (const uid of memberIds) {
    io.to(`user:${uid}`).emit('message:reaction', {
      conversationId: msg.conversation_id,
      messageId,
      reactions,
    });
  }
  res.json({ messageId, reactions });
});

app.post('/api/messages/:id/recall', requireAuth, (req, res) => {
  const messageId = Number(req.params.id);
  const msg = db.prepare('SELECT id, conversation_id, sender_id, is_recalled, type FROM messages WHERE id = ?').get(messageId);
  if (!msg || !isMember(msg.conversation_id, req.userId)) {
    res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
    return;
  }
  if (msg.sender_id !== req.userId || msg.type === 'system') {
    res.status(403).json({ error: 'Bạn chỉ có thể thu hồi tin nhắn của chính mình' });
    return;
  }

  db.prepare(`
    UPDATE messages
    SET is_recalled = 1, content = '', attachment_url = NULL, attachment_name = NULL, attachment_size = NULL, attachment_mime = NULL
    WHERE id = ?
  `).run(messageId);
  db.prepare('DELETE FROM message_reactions WHERE message_id = ?').run(messageId);

  const conv = db.prepare('SELECT pinned_message_id FROM conversations WHERE id = ?').get(msg.conversation_id);
  if (conv?.pinned_message_id === messageId) {
    db.prepare('UPDATE conversations SET pinned_message_id = NULL WHERE id = ?').run(msg.conversation_id);
    emitConversationUpdateToMembers(msg.conversation_id);
  }

  const memberIds = getConversationMemberIds(msg.conversation_id);
  for (const uid of memberIds) {
    io.to(`user:${uid}`).emit('message:recalled', {
      conversationId: msg.conversation_id,
      messageId,
    });
  }
  res.json({ ok: true, messageId });
});

app.delete('/api/messages/:id', requireAuth, (req, res) => {
  const messageId = Number(req.params.id);
  const msg = db.prepare('SELECT id, conversation_id FROM messages WHERE id = ?').get(messageId);
  if (!msg || !isMember(msg.conversation_id, req.userId)) {
    res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
    return;
  }
  db.prepare('INSERT OR IGNORE INTO deleted_messages (message_id, user_id, deleted_at) VALUES (?, ?, ?)').run(messageId, req.userId, Date.now());
  const conv = serializeConversationForUser(msg.conversation_id, req.userId);
  if (conv) io.to(`user:${req.userId}`).emit('conversation:updated', conv);
  res.json({ ok: true, messageId, conversationId: msg.conversation_id });
});

// ==================== SAVED MESSAGES (PRIVATE ARCHIVE) ====================

app.get('/api/saved-messages', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT sm.id AS saved_id, sm.created_at AS saved_at,
           m.*, c.type AS conv_type, c.name AS conv_name,
           u.username AS sender_username, u.display_name AS sender_display_name,
           u.avatar_color AS sender_avatar_color, u.avatar_url AS sender_avatar_url
    FROM saved_messages sm
    JOIN messages m ON m.id = sm.message_id
    JOIN conversations c ON c.id = m.conversation_id
    LEFT JOIN users u ON u.id = m.sender_id
    WHERE sm.user_id = ? AND m.is_recalled = 0
    ORDER BY sm.id DESC
    LIMIT 120
  `).all(req.userId);

  const items = rows.map((r) => ({
    savedId: r.saved_id,
    savedAt: r.saved_at,
    convName: r.conv_name || (r.sender_display_name ? `Trò chuyện với ${r.sender_display_name}` : 'Trò chuyện'),
    message: serializeMessageRow(r, req.userId),
  }));
  res.json({ items });
});

app.post('/api/messages/:id/save', requireAuth, (req, res) => {
  const messageId = Number(req.params.id);
  const msg = db.prepare('SELECT id, conversation_id, is_recalled, type FROM messages WHERE id = ?').get(messageId);
  if (!msg || !isMember(msg.conversation_id, req.userId)) {
    res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
    return;
  }
  if (msg.is_recalled || msg.type === 'system') {
    res.status(400).json({ error: 'Không thể lưu tin nhắn này' });
    return;
  }
  const existing = db.prepare('SELECT id FROM saved_messages WHERE user_id = ? AND message_id = ?').get(req.userId, messageId);
  if (existing) {
    db.prepare('DELETE FROM saved_messages WHERE id = ?').run(existing.id);
    res.json({ saved: false, messageId });
    return;
  }
  db.prepare('INSERT INTO saved_messages (user_id, message_id, created_at) VALUES (?, ?, ?)').run(req.userId, messageId, Date.now());
  res.status(201).json({ saved: true, messageId });
});

app.delete('/api/saved-messages/:id', requireAuth, (req, res) => {
  const savedId = Number(req.params.id);
  const row = db.prepare('SELECT id, message_id FROM saved_messages WHERE id = ? AND user_id = ?').get(savedId, req.userId);
  if (!row) {
    res.status(404).json({ error: 'Không tìm thấy mục đã lưu' });
    return;
  }
  db.prepare('DELETE FROM saved_messages WHERE id = ?').run(savedId);
  res.json({ ok: true, savedId, messageId: row.message_id });
});

// ==================== BLOCKED USERS ROUTES ====================

app.get('/api/blocks', requireAuth, (req, res) => {
  const users = db.prepare(`
    SELECT u.id, u.username, u.email, u.email_verified, u.display_name, u.bio, u.avatar_color, u.avatar_url, u.last_seen_at, u.created_at, b.created_at AS blocked_at
    FROM blocked_users b
    JOIN users u ON u.id = b.blocked_id
    WHERE b.blocker_id = ?
    ORDER BY b.created_at DESC
  `).all(req.userId).map((r) => ({ ...serializeUser(r), blockedAt: r.blocked_at }));
  res.json({ users });
});

app.post('/api/blocks', requireAuth, (req, res) => {
  const targetId = Number(req.body?.userId);
  if (!targetId || targetId === req.userId) {
    res.status(400).json({ error: 'Người dùng không hợp lệ' });
    return;
  }
  const target = getUserRow(targetId);
  if (!target) {
    res.status(404).json({ error: 'Không tìm thấy người dùng' });
    return;
  }
  db.prepare('INSERT OR IGNORE INTO blocked_users (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)').run(req.userId, targetId, Date.now());
  const key = makeDirectKey(req.userId, targetId);
  const conv = db.prepare('SELECT id FROM conversations WHERE direct_key = ?').get(key);
  if (conv) emitConversationUpdateToMembers(conv.id);
  res.status(201).json({ ok: true, userId: targetId });
});

app.delete('/api/blocks/:userId', requireAuth, (req, res) => {
  const targetId = Number(req.params.userId);
  db.prepare('DELETE FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?').run(req.userId, targetId);
  const key = makeDirectKey(req.userId, targetId);
  const conv = db.prepare('SELECT id FROM conversations WHERE direct_key = ?').get(key);
  if (conv) emitConversationUpdateToMembers(conv.id);
  res.json({ ok: true, userId: targetId });
});

// ==================== UPLOAD ROUTE ====================

app.post('/api/upload', requireAuth, (req, res) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE'
        ? 'Tệp quá lớn (tối đa 15 MB)'
        : (err.message || 'Tải tệp lên thất bại');
      res.status(400).json({ error: msg });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'Chưa chọn tệp nào' });
      return;
    }
    const ext = path.extname(req.file.originalname || '').toLowerCase();
    const isImage = IMAGE_EXTS.has(ext);
    let displayName = req.file.originalname || req.file.filename;
    try {
      const decoded = Buffer.from(displayName, 'latin1').toString('utf8');
      if (!decoded.includes('\uFFFD')) displayName = decoded;
    } catch {
      // ignore
    }
    res.json({
      type: isImage ? 'image' : 'file',
      url: `/uploads/${req.file.filename}`,
      name: path.basename(displayName),
      size: req.file.size,
      mime: req.file.mimetype,
    });
  });
});

// ==================== LOCKET MOMENTS ROUTES ====================

function getFriendIds(userId) {
  return db.prepare('SELECT friend_id FROM friendships WHERE user_id = ?').all(userId).map((r) => r.friend_id);
}

function areFriends(a, b) {
  if (a === b) return true;
  return Boolean(db.prepare('SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?').get(a, b));
}

function getMomentReactions(momentId) {
  return db.prepare(`
    SELECT mr.user_id, mr.emoji, u.display_name, u.avatar_color, u.avatar_url
    FROM moment_reactions mr
    JOIN users u ON u.id = mr.user_id
    WHERE mr.moment_id = ?
    ORDER BY mr.created_at ASC
  `).all(momentId).map((r) => ({
    userId: r.user_id,
    emoji: r.emoji,
    displayName: r.display_name,
    avatarColor: r.avatar_color,
    avatarUrl: r.avatar_url || null,
  }));
}

function serializeMomentRow(row, currentUserId) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    author: {
      id: row.user_id,
      username: row.username,
      displayName: row.display_name,
      avatarColor: row.avatar_color,
      avatarUrl: row.avatar_url || null,
      online: isUserOnline(row.user_id),
    },
    imageUrl: row.image_url,
    caption: row.caption || '',
    visibility: row.visibility,
    isMine: row.user_id === currentUserId,
    reactions: getMomentReactions(row.id),
    createdAt: row.created_at,
  };
}

function getSerializedMoment(momentId, currentUserId) {
  const row = db.prepare(`
    SELECT m.*, u.username, u.display_name, u.avatar_color, u.avatar_url
    FROM moments m
    JOIN users u ON u.id = m.user_id
    WHERE m.id = ?
  `).get(momentId);
  return serializeMomentRow(row, currentUserId);
}

function canViewMoment(moment, userId) {
  if (!moment) return false;
  if (moment.user_id === userId) return true;
  if (moment.visibility === 'all') return true;
  return areFriends(moment.user_id, userId);
}

app.get('/api/moments', requireAuth, (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 80);
  const before = Number(req.query.before) || 0;
  const filterUserId = Number(req.query.userId) || 0;

  const friendIds = getFriendIds(req.userId);
  const allowedIds = [req.userId, ...friendIds];
  const placeholders = allowedIds.map(() => '?').join(',');

  let sql = `
    SELECT m.*, u.username, u.display_name, u.avatar_color, u.avatar_url
    FROM moments m
    JOIN users u ON u.id = m.user_id
    WHERE (m.user_id IN (${placeholders}) OR m.visibility = 'all')
  `;
  const params = [...allowedIds];

  if (filterUserId) {
    sql += ' AND m.user_id = ?';
    params.push(filterUserId);
  }
  if (before > 0) {
    sql += ' AND m.id < ?';
    params.push(before);
  }
  sql += ' ORDER BY m.id DESC LIMIT ?';
  params.push(limit);

  const rows = db.prepare(sql).all(...params);
  res.json({
    moments: rows.map((r) => serializeMomentRow(r, req.userId)),
    hasMore: rows.length === limit,
  });
});

app.post('/api/moments', requireAuth, (req, res) => {
  momentUpload.single('photo')(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE'
        ? 'Ảnh quá lớn (tối đa 10 MB)'
        : (err.message || 'Không thể đăng ảnh');
      res.status(400).json({ error: msg });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'Vui lòng chụp hoặc chọn một bức ảnh' });
      return;
    }

    const caption = String(req.body?.caption || '').trim().slice(0, 140);
    const visibility = req.body?.visibility === 'all' ? 'all' : 'friends';
    const imageUrl = `/uploads/${req.file.filename}`;
    const now = Date.now();

    const info = db.prepare(`
      INSERT INTO moments (user_id, image_url, caption, visibility, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(req.userId, imageUrl, caption, visibility, now);

    const momentId = Number(info.lastInsertRowid);
    const momentForSelf = getSerializedMoment(momentId, req.userId);

    const recipients = visibility === 'all'
      ? db.prepare('SELECT id FROM users').all().map((u) => u.id)
      : [req.userId, ...getFriendIds(req.userId)];

    for (const uid of new Set(recipients)) {
      io.to(`user:${uid}`).emit('moment:new', getSerializedMoment(momentId, uid));
    }

    res.status(201).json({ moment: momentForSelf });
  });
});

app.post('/api/moments/:id/react', requireAuth, (req, res) => {
  const momentId = Number(req.params.id);
  const emoji = String(req.body?.emoji || '');
  if (!ALLOWED_MOMENT_REACTIONS.has(emoji)) {
    res.status(400).json({ error: 'Biểu tượng cảm xúc không hợp lệ' });
    return;
  }

  const moment = db.prepare('SELECT * FROM moments WHERE id = ?').get(momentId);
  if (!moment || !canViewMoment(moment, req.userId)) {
    res.status(404).json({ error: 'Không tìm thấy khoảnh khắc này' });
    return;
  }

  const existing = db.prepare(`
    SELECT 1 FROM moment_reactions WHERE moment_id = ? AND user_id = ? AND emoji = ?
  `).get(momentId, req.userId, emoji);

  if (existing) {
    db.prepare('DELETE FROM moment_reactions WHERE moment_id = ? AND user_id = ? AND emoji = ?')
      .run(momentId, req.userId, emoji);
  } else {
    db.prepare('INSERT INTO moment_reactions (moment_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)')
      .run(momentId, req.userId, emoji, Date.now());
  }

  const reactions = getMomentReactions(momentId);
  const recipients = moment.visibility === 'all'
    ? db.prepare('SELECT id FROM users').all().map((u) => u.id)
    : [moment.user_id, ...getFriendIds(moment.user_id)];

  for (const uid of new Set(recipients)) {
    io.to(`user:${uid}`).emit('moment:reaction', { momentId, reactions });
  }

  res.json({ momentId, reactions });
});

app.post('/api/moments/:id/reply', requireAuth, (req, res) => {
  const momentId = Number(req.params.id);
  const content = String(req.body?.content || '').trim().slice(0, 1000);
  if (!content) {
    res.status(400).json({ error: 'Vui lòng nhập lời nhắn trả lời' });
    return;
  }

  const moment = db.prepare('SELECT * FROM moments WHERE id = ?').get(momentId);
  if (!moment || !canViewMoment(moment, req.userId)) {
    res.status(404).json({ error: 'Không tìm thấy khoảnh khắc này' });
    return;
  }
  if (moment.user_id === req.userId) {
    res.status(400).json({ error: 'Bạn không thể tự trả lời khoảnh khắc của mình' });
    return;
  }

  const key = makeDirectKey(req.userId, moment.user_id);
  let conv = db.prepare('SELECT id FROM conversations WHERE direct_key = ?').get(key);
  if (!conv) {
    const target = getUserRow(moment.user_id);
    const now = Date.now();
    const info = db.prepare(`
      INSERT INTO conversations (type, name, avatar_color, direct_key, created_by, created_at, updated_at)
      VALUES ('direct', NULL, ?, ?, ?, ?, ?)
    `).run(target?.avatar_color || '#0EA5E9', key, req.userId, now, now);
    const convId = Number(info.lastInsertRowid);
    db.prepare('INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(convId, req.userId, 'member', now);
    db.prepare('INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(convId, moment.user_id, 'member', now);
    conv = { id: convId };
    emitConversationUpdateToMembers(convId);
  }

  const replyText = moment.caption
    ? `📸 Trả lời khoảnh khắc "${moment.caption}":\n${content}`
    : `📸 Trả lời khoảnh khắc:\n${content}`;

  const msg = createAndBroadcastMessage(req.userId, conv.id, {
    type: 'image',
    content: replyText,
    attachmentUrl: moment.image_url,
    attachmentName: 'moment.jpg',
    attachmentMime: 'image/jpeg',
  });

  res.status(201).json({ conversationId: conv.id, message: msg });
});

app.delete('/api/moments/:id', requireAuth, (req, res) => {
  const momentId = Number(req.params.id);
  const moment = db.prepare('SELECT * FROM moments WHERE id = ?').get(momentId);
  if (!moment) {
    res.status(404).json({ error: 'Không tìm thấy khoảnh khắc này' });
    return;
  }
  if (moment.user_id !== req.userId) {
    res.status(403).json({ error: 'Bạn chỉ có thể xóa khoảnh khắc của chính mình' });
    return;
  }

  db.prepare('DELETE FROM moments WHERE id = ?').run(momentId);
  const recipients = moment.visibility === 'all'
    ? db.prepare('SELECT id FROM users').all().map((u) => u.id)
    : [moment.user_id, ...getFriendIds(moment.user_id)];

  for (const uid of new Set(recipients)) {
    io.to(`user:${uid}`).emit('moment:deleted', { momentId });
  }
  res.json({ ok: true, momentId });
});

// SPA fallback (Express 5 safe)
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    res.status(404).json({ error: 'Không tìm thấy endpoint' });
    return;
  }
  res.sendFile('index.html', { root: PUBLIC_DIR });
});

// ==================== SOCKET.IO ====================

io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  const payload = verifyToken(token);
  if (!payload || !payload.uid) {
    next(new Error('Unauthorized'));
    return;
  }
  const user = getUserRow(payload.uid);
  if (!user) {
    next(new Error('Unauthorized'));
    return;
  }
  socket.userId = user.id;
  socket.user = user;
  next();
});

io.on('connection', (socket) => {
  const uid = socket.userId;
  socket.join(`user:${uid}`);

  if (!onlineUsers.has(uid)) {
    onlineUsers.set(uid, new Set());
  }
  const wasOffline = onlineUsers.get(uid).size === 0;
  onlineUsers.get(uid).add(socket.id);

  if (wasOffline) {
    io.emit('presence:update', { userId: uid, online: true, lastSeenAt: Date.now() });
  }

  socket.on('typing:start', ({ conversationId } = {}) => {
    const convId = Number(conversationId);
    if (!convId || !isMember(convId, uid)) return;
    const memberIds = getConversationMemberIds(convId);
    for (const mid of memberIds) {
      if (mid !== uid) {
        io.to(`user:${mid}`).emit('typing:update', {
          conversationId: convId,
          userId: uid,
          displayName: socket.user.display_name,
          isTyping: true,
        });
      }
    }
  });

  socket.on('typing:stop', ({ conversationId } = {}) => {
    const convId = Number(conversationId);
    if (!convId || !isMember(convId, uid)) return;
    const memberIds = getConversationMemberIds(convId);
    for (const mid of memberIds) {
      if (mid !== uid) {
        io.to(`user:${mid}`).emit('typing:update', {
          conversationId: convId,
          userId: uid,
          displayName: socket.user.display_name,
          isTyping: false,
        });
      }
    }
  });

  socket.on('message:send', (payload, ack) => {
    try {
      const convId = Number(payload?.conversationId);
      const msg = createAndBroadcastMessage(uid, convId, payload || {});
      if (typeof ack === 'function') ack({ ok: true, message: msg });
    } catch (err) {
      if (typeof ack === 'function') ack({ ok: false, error: err.message || 'Gửi thất bại' });
    }
  });

  socket.on('message:read', ({ conversationId, messageId } = {}) => {
    const convId = Number(conversationId);
    const msgId = Number(messageId);
    if (!convId || !msgId || !isMember(convId, uid)) return;
    db.prepare(`
      UPDATE conversation_members
      SET last_read_message_id = CASE WHEN last_read_message_id < ? THEN ? ELSE last_read_message_id END
      WHERE conversation_id = ? AND user_id = ?
    `).run(msgId, msgId, convId, uid);
    const memberIds = getConversationMemberIds(convId);
    for (const mid of memberIds) {
      io.to(`user:${mid}`).emit('message:read', {
        conversationId: convId,
        userId: uid,
        messageId: msgId,
      });
    }
  });

  // WebRTC 1-1 Audio / Video Call Signaling
  socket.on('call:offer', ({ toUserId, callType, offer, conversationId } = {}, ack) => {
    const targetId = Number(toUserId);
    if (!targetId || targetId === uid) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Người nhận không hợp lệ' });
      return;
    }
    if (isBlockedBetween(uid, targetId)) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Không thể gọi cho người dùng này' });
      return;
    }
    if (!isUserOnline(targetId)) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Người dùng hiện đang ngoại tuyến' });
      return;
    }
    const caller = serializeUser(getUserRow(uid));
    io.to(`user:${targetId}`).emit('call:incoming', {
      fromUser: caller,
      callType: callType === 'video' ? 'video' : 'audio',
      offer,
      conversationId: Number(conversationId) || null,
    });
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('call:answer', ({ toUserId, answer } = {}) => {
    const targetId = Number(toUserId);
    if (!targetId) return;
    io.to(`user:${targetId}`).emit('call:answered', { fromUserId: uid, answer });
  });

  socket.on('call:ice', ({ toUserId, candidate } = {}) => {
    const targetId = Number(toUserId);
    if (!targetId || !candidate) return;
    io.to(`user:${targetId}`).emit('call:ice', { fromUserId: uid, candidate });
  });

  socket.on('call:reject', ({ toUserId, reason } = {}) => {
    const targetId = Number(toUserId);
    if (!targetId) return;
    io.to(`user:${targetId}`).emit('call:rejected', { fromUserId: uid, reason: reason || 'rejected' });
  });

  socket.on('call:end', ({ toUserId } = {}) => {
    const targetId = Number(toUserId);
    if (!targetId) return;
    io.to(`user:${targetId}`).emit('call:ended', { fromUserId: uid });
  });

  socket.on('disconnect', () => {
    const set = onlineUsers.get(uid);
    if (set) {
      set.delete(socket.id);
      if (set.size === 0) {
        onlineUsers.delete(uid);
        const now = Date.now();
        db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now, uid);
        io.emit('presence:update', { userId: uid, online: false, lastSeenAt: now });
      }
    }
  });
});

server.listen(PORT, () => {
  console.log(`ZChat server đang chạy tại http://localhost:${PORT}`);
});
