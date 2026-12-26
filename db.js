import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'zchat.db');

fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email TEXT UNIQUE COLLATE NOCASE,
    email_verified INTEGER NOT NULL DEFAULT 0,
    phone TEXT NOT NULL DEFAULT '',
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '',
    avatar_color TEXT NOT NULL DEFAULT '#0EA5E9',
    avatar_url TEXT,
    last_seen_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_nicknames (
    owner_id INTEGER NOT NULL,
    target_id INTEGER NOT NULL,
    nickname TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (owner_id, target_id),
    FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (target_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS email_verifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    email TEXT NOT NULL,
    code TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS friendships (
    user_id INTEGER NOT NULL,
    friend_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, friend_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (friend_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS friend_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL,
    receiver_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (sender_id, receiver_id),
    FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL CHECK (type IN ('direct', 'group')),
    name TEXT,
    avatar_color TEXT NOT NULL DEFAULT '#0EA5E9',
    avatar_url TEXT,
    direct_key TEXT UNIQUE,
    created_by INTEGER,
    pinned_message_id INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS conversation_members (
    conversation_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    last_read_message_id INTEGER NOT NULL DEFAULT 0,
    muted INTEGER NOT NULL DEFAULT 0,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (conversation_id, user_id),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL,
    sender_id INTEGER,
    type TEXT NOT NULL DEFAULT 'text' CHECK (type IN ('text', 'image', 'file', 'system')),
    content TEXT NOT NULL DEFAULT '',
    attachment_url TEXT,
    attachment_name TEXT,
    attachment_size INTEGER,
    attachment_mime TEXT,
    reply_to_id INTEGER,
    is_recalled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    edited_at INTEGER,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (reply_to_id) REFERENCES messages(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS message_reactions (
    message_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    emoji TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id),
    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS moments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    image_url TEXT NOT NULL,
    caption TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL DEFAULT 'friends' CHECK (visibility IN ('friends', 'all')),
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS moment_reactions (
    moment_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    emoji TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (moment_id, user_id, emoji),
    FOREIGN KEY (moment_id) REFERENCES moments(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS deleted_messages (
    message_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    deleted_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id),
    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS blocked_users (
    blocker_id INTEGER NOT NULL,
    blocked_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id),
    FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS saved_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (user_id, message_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_messages_conv_id ON messages(conversation_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_conv_members_user ON conversation_members(user_id);
  CREATE INDEX IF NOT EXISTS idx_friend_req_receiver ON friend_requests(receiver_id, status);
  CREATE INDEX IF NOT EXISTS idx_friend_req_sender ON friend_requests(sender_id, status);
  CREATE INDEX IF NOT EXISTS idx_moments_created ON moments(id DESC);
  CREATE INDEX IF NOT EXISTS idx_moments_user ON moments(user_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_email_verif_email ON email_verifications(email, used, id DESC);
  CREATE INDEX IF NOT EXISTS idx_saved_messages_user ON saved_messages(user_id, id DESC);
`);

// Safe migration for existing SQLite databases created before email verification / delete / block
const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
if (!userCols.includes('email')) {
  db.exec('ALTER TABLE users ADD COLUMN email TEXT;');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique ON users(email COLLATE NOCASE);');
}
if (!userCols.includes('email_verified')) {
  db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;');
}
if (!userCols.includes('phone')) {
  db.exec("ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT '';");
}
const memberCols = db.prepare('PRAGMA table_info(conversation_members)').all().map((c) => c.name);
if (!memberCols.includes('cleared_before_id')) {
  db.exec('ALTER TABLE conversation_members ADD COLUMN cleared_before_id INTEGER NOT NULL DEFAULT 0;');
}
if (!memberCols.includes('is_hidden')) {
  db.exec('ALTER TABLE conversation_members ADD COLUMN is_hidden INTEGER NOT NULL DEFAULT 0;');
}
db.prepare(`
  UPDATE users
  SET email = COALESCE(email, username || '@zchat.local'),
      email_verified = 1
  WHERE email IS NULL AND username IN ('minh', 'hoang', 'linh', 'khoa', 'trang')
`).run();

export function makeDirectKey(a, b) {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

export const AVATAR_COLORS = [
  '#0EA5E9',
  '#8B5CF6',
  '#06B6D4',
  '#EC4899',
  '#10B981',
  '#F97316',
  '#6366F1',
  '#0068FF',
];

function seedIfEmpty() {
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM users').get();
  if (count > 0) return;

  const now = Date.now();
  const min = 60 * 1000;
  const hour = 60 * min;

  const insertUser = db.prepare(`
    INSERT INTO users (username, email, email_verified, display_name, password_hash, bio, avatar_color, last_seen_at, created_at)
    VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)
  `);

  const demoPass = hashPassword('123456');

  const minh = Number(insertUser.run('minh', 'minh@zchat.local', 'Minh Anh', demoPass, 'Thiết kế UI/UX & thích cà phê ☕', '#0EA5E9', now - 2 * min, now - 30 * 24 * hour).lastInsertRowid);
  const hoang = Number(insertUser.run('hoang', 'hoang@zchat.local', 'Hoàng Nam', demoPass, 'Lập trình viên full-stack 🚀', '#059669', now - 5 * min, now - 28 * 24 * hour).lastInsertRowid);
  const linh = Number(insertUser.run('linh', 'linh@zchat.local', 'Thảo Linh', demoPass, 'Du lịch, chụp ảnh & ẩm thực 📸', '#EC4899', now - 14 * min, now - 25 * 24 * hour).lastInsertRowid);
  const khoa = Number(insertUser.run('khoa', 'khoa@zchat.local', 'Đức Khoa', demoPass, 'Chạy bộ mỗi sáng 🏃', '#EA580C', now - 3 * hour, now - 20 * 24 * hour).lastInsertRowid);
  const trang = Number(insertUser.run('trang', 'trang@zchat.local', 'Thu Trang', demoPass, 'Đọc sách & nghe podcast 🎧', '#8B5CF6', now - 40 * min, now - 10 * 24 * hour).lastInsertRowid);

  const insertFriend = db.prepare('INSERT INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)');
  const addFriendPair = (a, b) => {
    insertFriend.run(a, b, now - 15 * 24 * hour);
    insertFriend.run(b, a, now - 15 * 24 * hour);
  };
  addFriendPair(minh, hoang);
  addFriendPair(minh, linh);
  addFriendPair(minh, khoa);
  addFriendPair(hoang, linh);
  addFriendPair(hoang, khoa);

  db.prepare(`
    INSERT INTO friend_requests (sender_id, receiver_id, status, created_at, updated_at)
    VALUES (?, ?, 'pending', ?, ?)
  `).run(trang, minh, now - 25 * min, now - 25 * min);

  const insertConv = db.prepare(`
    INSERT INTO conversations (type, name, avatar_color, direct_key, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertMember = db.prepare(`
    INSERT INTO conversation_members (conversation_id, user_id, role, last_read_message_id, joined_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertMsg = db.prepare(`
    INSERT INTO messages (conversation_id, sender_id, type, content, attachment_url, attachment_name, attachment_size, attachment_mime, reply_to_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertReaction = db.prepare(`
    INSERT INTO message_reactions (message_id, user_id, emoji, created_at)
    VALUES (?, ?, ?, ?)
  `);

  const convMH = Number(insertConv.run('direct', null, '#059669', makeDirectKey(minh, hoang), minh, now - 5 * hour, now - 8 * min).lastInsertRowid);
  const m1 = Number(insertMsg.run(convMH, hoang, 'text', 'Chào Minh Anh! Giao diện kính mờ mới nhìn dịu mắt quá 👍', null, null, null, null, null, now - 2 * hour).lastInsertRowid);
  const m2 = Number(insertMsg.run(convMH, minh, 'text', 'Cảm ơn Nam nhé! Mình vừa chỉnh lại bảng màu xanh ngọc lam + tím vũ trụ và thanh điều hướng trên cùng.', null, null, null, null, m1, now - 115 * min).lastInsertRowid);
  const m3 = Number(insertMsg.run(convMH, hoang, 'text', 'Tối nay rảnh làm ván cầu lông không?', null, null, null, null, null, now - 18 * min).lastInsertRowid);
  const m4 = Number(insertMsg.run(convMH, minh, 'text', 'Oke luôn, 7h ở sân cũ nha! Để mình rủ thêm Khoa.', null, null, null, null, null, now - 8 * min).lastInsertRowid);
  insertReaction.run(m2, hoang, '❤️', now - 114 * min);
  insertReaction.run(m4, hoang, '👍', now - 7 * min);
  insertMember.run(convMH, minh, 'member', m4, now - 5 * hour);
  insertMember.run(convMH, hoang, 'member', m4, now - 5 * hour);

  const convGrp = Number(insertConv.run('group', 'Nhóm Cuối Tuần 🎉', '#8B5CF6', null, minh, now - 3 * 24 * hour, now - 12 * min).lastInsertRowid);
  const g0 = Number(insertMsg.run(convGrp, null, 'system', 'Minh Anh đã tạo nhóm "Nhóm Cuối Tuần 🎉"', null, null, null, null, null, now - 3 * 24 * hour).lastInsertRowid);
  const g1 = Number(insertMsg.run(convGrp, minh, 'text', 'Cuối tuần này mọi người đi cà phê hoặc dã ngoại nhé!', null, null, null, null, null, now - 4 * hour).lastInsertRowid);
  const g2 = Number(insertMsg.run(convGrp, linh, 'text', 'Ủng hộ 2 tay! Mình biết quán mới view hồ Tây siêu xinh ✨', null, null, null, null, g1, now - 3 * hour).lastInsertRowid);
  const g3 = Number(insertMsg.run(convGrp, khoa, 'text', 'Mình chốt kèo sáng Chủ nhật nha, 8h30 xuất phát.', null, null, null, null, null, now - 45 * min).lastInsertRowid);
  const g4 = Number(insertMsg.run(convGrp, hoang, 'text', 'Chốt! Để mình đặt bàn trước cho 4 người.', null, null, null, null, g3, now - 12 * min).lastInsertRowid);
  insertReaction.run(g2, minh, '❤️', now - 170 * min);
  insertReaction.run(g2, hoang, '😮', now - 165 * min);
  insertReaction.run(g4, linh, '👍', now - 10 * min);
  db.prepare('UPDATE conversations SET pinned_message_id = ? WHERE id = ?').run(g3, convGrp);
  insertMember.run(convGrp, minh, 'admin', g3, now - 3 * 24 * hour);
  insertMember.run(convGrp, hoang, 'member', g4, now - 3 * 24 * hour);
  insertMember.run(convGrp, linh, 'member', g4, now - 3 * 24 * hour);
  insertMember.run(convGrp, khoa, 'member', g3, now - 3 * 24 * hour);

  const convML = Number(insertConv.run('direct', null, '#EC4899', makeDirectKey(minh, linh), linh, now - 2 * 24 * hour, now - 3 * min).lastInsertRowid);
  const l1 = Number(insertMsg.run(convML, linh, 'image', 'Ảnh hoàng hôn hồ Tây lúc chiều nè ✨', '/demo-moments/sunset.jpg', 'hoang-hon-ho-tay.jpg', 728061, 'image/jpeg', null, now - 30 * min).lastInsertRowid);
  const l2 = Number(insertMsg.run(convML, minh, 'text', 'Đẹp quá trời ơi! Mình lưu vào Kho chung luôn nha 😍', null, null, null, null, l1, now - 20 * min).lastInsertRowid);
  const l3 = Number(insertMsg.run(convML, linh, 'text', 'Lúc nào rảnh đi chụp thêm bộ ảnh nữa nhé!', null, null, null, null, null, now - 3 * min).lastInsertRowid);
  insertReaction.run(l2, linh, '❤️', now - 19 * min);
  insertMember.run(convML, minh, 'member', l2, now - 2 * 24 * hour);
  insertMember.run(convML, linh, 'member', l3, now - 2 * 24 * hour);

  const convMK = Number(insertConv.run('direct', null, '#EA580C', makeDirectKey(minh, khoa), khoa, now - 4 * 24 * hour, now - 5 * hour).lastInsertRowid);
  const k1 = Number(insertMsg.run(convMK, khoa, 'text', 'Sáng mai có chạy bộ hồ không bạn?', null, null, null, null, null, now - 6 * hour).lastInsertRowid);
  const k2 = Number(insertMsg.run(convMK, minh, 'text', 'Có chứ, 6h gặp ở cổng chính nha!', null, null, null, null, null, now - 5 * hour).lastInsertRowid);
  insertMember.run(convMK, minh, 'member', k2, now - 4 * 24 * hour);
  insertMember.run(convMK, khoa, 'member', k2, now - 4 * 24 * hour);

  void g0;
  void k1;
}

function seedMomentsIfEmpty() {
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM moments').get();
  if (count > 0) return;

  const getUid = (username) => db.prepare('SELECT id FROM users WHERE username = ?').get(username)?.id;
  const minh = getUid('minh');
  const hoang = getUid('hoang');
  const linh = getUid('linh');
  const khoa = getUid('khoa');
  if (!hoang || !linh || !khoa) return;

  const now = Date.now();
  const min = 60 * 1000;
  const hour = 60 * min;

  const insertMoment = db.prepare(`
    INSERT INTO moments (user_id, image_url, caption, visibility, created_at)
    VALUES (?, ?, ?, 'friends', ?)
  `);
  const insertMomentReact = db.prepare(`
    INSERT OR IGNORE INTO moment_reactions (moment_id, user_id, emoji, created_at)
    VALUES (?, ?, ?, ?)
  `);

  const mRun = Number(insertMoment.run(khoa, '/demo-moments/run.jpg', 'Xong 5km buổi sáng rồi nè 🏃', now - 3 * hour).lastInsertRowid);
  const mCoffee = Number(insertMoment.run(hoang, '/demo-moments/coffee.jpg', 'Cà phê sữa đá trước khi code ☕', now - 48 * min).lastInsertRowid);
  const mSunset = Number(insertMoment.run(linh, '/demo-moments/sunset.jpg', 'Hoàng hôn hồ Tây hôm nay siêu xinh 🌅', now - 14 * min).lastInsertRowid);

  if (minh) {
    insertMomentReact.run(mSunset, minh, '❤️', now - 11 * min);
    insertMomentReact.run(mCoffee, minh, '🔥', now - 40 * min);
  }
  insertMomentReact.run(mSunset, hoang, '😍', now - 10 * min);
  insertMomentReact.run(mRun, linh, '👏', now - 2 * hour);
}

seedIfEmpty();
seedMomentsIfEmpty();
