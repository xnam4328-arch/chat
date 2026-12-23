export const REACTIONS = ['❤️', '😂', '😮', '😢', '😡', '👍'];

export const EMOJI_LIST = [
  '😀','😃','😄','😁','😆','😅','🤣','😂',
  '🙂','😉','😊','😇','🥰','😍','🤩','😘',
  '😋','😛','😜','🤪','😝','🤗','🤭','🤔',
  '😐','😏','😒','🙄','😬','😔','😪','😴',
  '😢','😭','😤','😠','😡','🤯','😳','🥺',
  '😎','🤓','🥳','🤒','🤕','🤝','👍','👎',
  '👌','✌️','🤞','👏','🙌','🙏','💪','❤️',
  '🧡','💛','💚','💙','💜','💔','✨','🔥',
  '🎉','🎊','🎁','🎈','⭐','🌟','💯','☕',
  '🧋','🍜','🍕','🍰','🚗','✈️','🏠','💻',
];

export const AVATAR_COLORS = [
  '#0EA5E9', '#8B5CF6', '#06B6D4', '#EC4899',
  '#10B981', '#F97316', '#6366F1', '#0068FF',
];

export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function getInitials(name) {
  const clean = String(name || '').trim();
  if (!clean) return '?';
  const words = clean
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean);
  if (words.length === 0) {
    const chars = Array.from(clean);
    return chars[0] || '?';
  }
  if (words.length === 1) {
    return Array.from(words[0]).slice(0, 2).join('').toUpperCase();
  }
  return (Array.from(words[0])[0] + Array.from(words[words.length - 1])[0]).toUpperCase();
}

export function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatShortRelative(ts) {
  if (!ts) return '';
  const now = Date.now();
  const diff = Math.max(0, now - ts);
  const min = 60 * 1000;
  const hour = 60 * min;
  const day = 24 * hour;

  if (diff < min) return 'Vừa xong';
  if (diff < hour) return `${Math.floor(diff / min)} phút`;
  const d = new Date(ts);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return formatTime(ts);
  if (diff < 2 * day) return 'Hôm qua';
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function formatLastSeen(ts) {
  if (!ts) return 'Ngoại tuyến';
  const diff = Math.max(0, Date.now() - ts);
  const min = 60 * 1000;
  const hour = 60 * min;
  if (diff < min) return 'Hoạt động vừa xong';
  if (diff < hour) return `Hoạt động ${Math.floor(diff / min)} phút trước`;
  if (diff < 24 * hour) return `Hoạt động ${Math.floor(diff / hour)} giờ trước`;
  const d = new Date(ts);
  return `Hoạt động ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function formatDateSeparator(ts) {
  const d = new Date(ts);
  const now = new Date();
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return 'Hôm nay';
  if (d.toDateString() === y.toDateString()) return 'Hôm qua';
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

export function formatBytes(bytes) {
  if (!bytes || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isEmojiOnly(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed || trimmed.length > 14) return false;
  if (/[\p{L}\p{N}]/u.test(trimmed)) return false;
  return /\p{Extended_Pictographic}/u.test(trimmed);
}

export function renderAvatar(entity, size = 'md', showOnline = false) {
  const name = entity?.displayName || entity?.name || '?';
  const color = entity?.avatarColor || '#0EA5E9';
  const url = entity?.avatarUrl || null;
  const online = showOnline && Boolean(entity?.online);
  return `
    <span class="avatar ${size}">
      <span class="avatar-inner" style="background:${escapeHtml(color)}">
        ${url ? `<img src="${escapeHtml(url)}" alt="${escapeHtml(name)}" />` : escapeHtml(getInitials(name))}
      </span>
      ${online ? '<span class="online-dot"></span>' : ''}
    </span>
  `;
}

let audioCtx = null;
export function playNotifySound() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (!audioCtx) audioCtx = new AudioContextClass();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.19);
  } catch {
    // ignore autoplay restriction
  }
}
