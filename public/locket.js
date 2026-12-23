import { api } from './api.js';
import { ICONS } from './icons.js';
import { escapeHtml, formatShortRelative, renderAvatar } from './utils.js';

const LOCKET_REACTIONS = ['❤️', '🔥', '😂', '😮', '😍', '👏'];

export function createLocketController({ getState, onToast, onOpenConversation, onBadgeChange }) {
  let isOpen = false;
  let mode = 'camera';
  let moments = [];
  let filterUserId = 0;
  let unseenCount = 0;
  let stream = null;
  let facingMode = 'user';
  let cameraError = '';
  let draftBlob = null;
  let draftPreviewUrl = '';
  let draftCaption = '';
  let draftVisibility = 'friends';
  let posting = false;
  let focusMomentId = null;

  let overlayEl = null;

  function getUser() {
    return getState().user;
  }

  function getFriends() {
    return getState().friendsData?.friends || [];
  }

  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
  }

  function revokeDraft() {
    if (draftPreviewUrl) {
      URL.revokeObjectURL(draftPreviewUrl);
      draftPreviewUrl = '';
    }
    draftBlob = null;
    draftCaption = '';
  }

  function ensureOverlay() {
    if (!overlayEl) {
      overlayEl = document.createElement('div');
      overlayEl.id = 'locket-overlay';
      overlayEl.className = 'locket-overlay';
      document.body.appendChild(overlayEl);
    }
    return overlayEl;
  }

  async function fetchMoments() {
    const query = filterUserId ? `?userId=${filterUserId}` : '';
    const data = await api(`/api/moments${query}`);
    moments = data.moments || [];
  }

  async function startCamera() {
    stopCamera();
    cameraError = '';
    const videoEl = overlayEl?.querySelector('#locket-video');
    if (!videoEl) return;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      cameraError = 'Trình duyệt không hỗ trợ camera trực tiếp. Hãy bấm nút chụp / chọn ảnh bên dưới.';
      renderBody();
      return;
    }

    try {
      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => reject(new Error('CAMERA_TIMEOUT')), 3500);
      });
      stream = await Promise.race([
        navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1080 },
            height: { ideal: 1080 },
          },
          audio: false,
        }),
        timeoutPromise,
      ]);
      const currentVideo = overlayEl?.querySelector('#locket-video');
      if (currentVideo && stream) {
        currentVideo.srcObject = stream;
        currentVideo.classList.toggle('mirrored', facingMode === 'user');
        await currentVideo.play().catch(() => {});
      }
    } catch {
      cameraError = 'Chưa cấp quyền hoặc chưa phát hiện camera. Bạn có thể chụp bằng camera máy hoặc chọn ảnh sẵn có.';
      renderBody();
    }
  }

  function captureFromVideo() {
    const video = overlayEl?.querySelector('#locket-video');
    if (!video || !video.videoWidth || !video.videoHeight) {
      onToast('Camera chưa sẵn sàng, hãy thử chọn ảnh từ máy', 'error');
      return;
    }

    const flash = overlayEl?.querySelector('#locket-flash');
    if (flash) {
      flash.classList.add('active');
      setTimeout(() => flash.classList.remove('active'), 180);
    }

    const size = Math.min(video.videoWidth, video.videoHeight, 1080);
    const sx = (video.videoWidth - size) / 2;
    const sy = (video.videoHeight - size) / 2;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (facingMode === 'user') {
      ctx.translate(size, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, sx, sy, size, size, 0, 0, size, size);

    canvas.toBlob((blob) => {
      if (!blob) return;
      revokeDraft();
      draftBlob = blob;
      draftPreviewUrl = URL.createObjectURL(blob);
      stopCamera();
      renderBody();
      setTimeout(() => overlayEl?.querySelector('#locket-caption-input')?.focus(), 50);
    }, 'image/jpeg', 0.88);
  }

  function loadFileAsDraft(file) {
    if (!file || !file.type.startsWith('image/')) {
      onToast('Vui lòng chọn tệp hình ảnh hợp lệ', 'error');
      return;
    }
    revokeDraft();
    draftBlob = file;
    draftPreviewUrl = URL.createObjectURL(file);
    stopCamera();
    mode = 'camera';
    render();
    setTimeout(() => overlayEl?.querySelector('#locket-caption-input')?.focus(), 50);
  }

  async function publishDraft() {
    if (!draftBlob || posting) return;
    posting = true;
    renderBody();
    try {
      const fd = new FormData();
      const filename = draftBlob.name || `locket-${Date.now()}.jpg`;
      fd.append('photo', draftBlob, filename);
      fd.append('caption', draftCaption.trim());
      fd.append('visibility', draftVisibility);

      const res = await api('/api/moments', { method: 'POST', body: fd });
      if (res.moment && !moments.some((m) => m.id === res.moment.id)) {
        moments.unshift(res.moment);
      }
      revokeDraft();
      onToast('Đã đăng khoảnh khắc Locket! ✨', 'success');
      mode = 'feed';
      focusMomentId = res.moment?.id || null;
      render();
    } catch (err) {
      onToast(err.message || 'Không thể đăng ảnh', 'error');
    } finally {
      posting = false;
      renderBody();
    }
  }

  function groupMomentReactions(reactions) {
    const map = new Map();
    const meId = getUser()?.id;
    for (const r of reactions || []) {
      if (!map.has(r.emoji)) map.set(r.emoji, { emoji: r.emoji, count: 0, mine: false, users: [] });
      const g = map.get(r.emoji);
      g.count += 1;
      g.users.push(r.displayName);
      if (r.userId === meId) g.mine = true;
    }
    return [...map.values()].sort((a, b) => b.count - a.count);
  }

  function renderHeader() {
    const header = overlayEl?.querySelector('#locket-header');
    if (!header) return;
    const friends = getFriends();
    const me = getUser();

    header.innerHTML = `
      <button class="locket-pill-btn" id="locket-close" title="Quay lại ZChat">
        <span class="icon sm">${ICONS.back}</span>
        <span>Chat</span>
      </button>

      <select class="locket-filter-select" id="locket-filter" aria-label="Lọc theo bạn bè">
        <option value="0" ${filterUserId === 0 ? 'selected' : ''}>Tất cả bạn bè</option>
        ${me ? `<option value="${me.id}" ${filterUserId === me.id ? 'selected' : ''}>Chỉ mình tôi</option>` : ''}
        ${friends.map((f) => `<option value="${f.id}" ${filterUserId === f.id ? 'selected' : ''}>${escapeHtml(f.displayName)}</option>`).join('')}
      </select>

      <div class="locket-header-right">
        <button class="locket-icon-pill ${mode === 'camera' ? 'active' : ''}" data-lmode="camera" title="Chụp ảnh">
          <span class="icon sm">${ICONS.camera}</span>
        </button>
        <button class="locket-icon-pill ${mode === 'feed' ? 'active' : ''}" data-lmode="feed" title="Bảng tin khoảnh khắc">
          <span class="icon sm">${ICONS.layers}</span>
        </button>
        <button class="locket-icon-pill ${mode === 'grid' ? 'active' : ''}" data-lmode="grid" title="Lưới ảnh lịch sử">
          <span class="icon sm">${ICONS.grid}</span>
        </button>
      </div>
    `;

    header.querySelector('#locket-close')?.addEventListener('click', close);
    header.querySelector('#locket-filter')?.addEventListener('change', async (e) => {
      filterUserId = Number(e.target.value) || 0;
      await fetchMoments();
      if (mode === 'camera') mode = 'feed';
      render();
    });
    header.querySelectorAll('[data-lmode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.lmode;
        if (nextMode === mode) return;
        mode = nextMode;
        if (mode !== 'camera') stopCamera();
        render();
      });
    });
  }

  function renderBody() {
    const body = overlayEl?.querySelector('#locket-body');
    if (!body) return;

    if (mode === 'camera') {
      const latest = moments[0] || null;
      const isDraft = Boolean(draftPreviewUrl);

      body.innerHTML = `
        <div class="locket-camera-stage">
          <div class="locket-viewfinder">
            ${isDraft
              ? `
                <img src="${escapeHtml(draftPreviewUrl)}" alt="Ảnh xem trước" class="locket-preview-img" />
                <div class="locket-caption-overlay">
                  <input id="locket-caption-input" type="text" maxlength="140" placeholder="Thêm lời nhắn..." value="${escapeHtml(draftCaption)}" />
                </div>
              `
              : (cameraError
                  ? `
                    <div class="locket-camera-fallback">
                      <div class="locket-fallback-icon"><span class="icon lg">${ICONS.camera}</span></div>
                      <div class="locket-fallback-title">Chụp hoặc chọn ảnh nhanh</div>
                      <div class="locket-fallback-desc">${escapeHtml(cameraError)}</div>
                      <div class="locket-fallback-btns">
                        <button class="locket-gold-btn" id="locket-native-cam-btn">
                          <span class="icon sm">${ICONS.camera}</span>Mở camera máy
                        </button>
                        <button class="locket-ghost-btn" id="locket-retry-cam-btn">Thử lại live cam</button>
                      </div>
                    </div>
                  `
                  : `<video id="locket-video" autoplay playsinline muted class="locket-video ${facingMode === 'user' ? 'mirrored' : ''}"></video>`
                )
            }
            <div class="locket-flash" id="locket-flash"></div>
          </div>

          <input id="locket-file-gallery" type="file" accept="image/*" hidden />
          <input id="locket-file-capture" type="file" accept="image/*" capture="environment" hidden />

          ${isDraft
            ? `
              <div class="locket-visibility-row">
                <button class="locket-vis-chip ${draftVisibility === 'friends' ? 'active' : ''}" data-vis="friends">👥 Chỉ bạn bè</button>
                <button class="locket-vis-chip ${draftVisibility === 'all' ? 'active' : ''}" data-vis="all">🌐 Tất cả mọi người</button>
              </div>
              <div class="locket-controls-row">
                <button class="locket-round-btn" id="locket-discard-btn" title="Chụp lại / Xóa" ${posting ? 'disabled' : ''}>
                  <span class="icon lg">${ICONS.x}</span>
                </button>
                <button class="locket-send-btn" id="locket-publish-btn" title="Đăng khoảnh khắc" ${posting ? 'disabled' : ''}>
                  ${posting ? '<span class="locket-spinner"></span>' : `<span class="icon lg">${ICONS.send}</span>`}
                </button>
                <button class="locket-round-btn" id="locket-swap-file-btn" title="Đổi ảnh khác" ${posting ? 'disabled' : ''}>
                  <span class="icon">${ICONS.image}</span>
                </button>
              </div>
            `
            : `
              <div class="locket-controls-row">
                <button class="locket-round-btn" id="locket-gallery-btn" title="Chọn từ thư viện">
                  <span class="icon">${ICONS.image}</span>
                </button>
                <button class="locket-shutter-btn" id="locket-shutter-btn" title="Chụp ảnh">
                  <span class="locket-shutter-core"></span>
                </button>
                <button class="locket-round-btn" id="locket-flip-btn" title="Đổi camera trước / sau">
                  <span class="icon">${ICONS.flipCamera}</span>
                </button>
              </div>
              <button class="locket-history-teaser" id="locket-to-feed">
                ${latest ? `<img src="${escapeHtml(latest.imageUrl)}" alt="" />` : `<span class="icon sm">${ICONS.layers}</span>`}
                <span>${moments.length > 0 ? `Xem ${moments.length} khoảnh khắc bạn bè` : 'Chưa có khoảnh khắc nào'}</span>
              </button>
            `
          }
        </div>
      `;

      const galleryInput = body.querySelector('#locket-file-gallery');
      const captureInput = body.querySelector('#locket-file-capture');

      galleryInput?.addEventListener('change', (e) => {
        const f = e.target.files?.[0];
        if (f) loadFileAsDraft(f);
        e.target.value = '';
      });
      captureInput?.addEventListener('change', (e) => {
        const f = e.target.files?.[0];
        if (f) loadFileAsDraft(f);
        e.target.value = '';
      });

      body.querySelector('#locket-native-cam-btn')?.addEventListener('click', () => captureInput?.click());
      body.querySelector('#locket-retry-cam-btn')?.addEventListener('click', () => startCamera());
      body.querySelector('#locket-gallery-btn')?.addEventListener('click', () => galleryInput?.click());
      body.querySelector('#locket-swap-file-btn')?.addEventListener('click', () => galleryInput?.click());

      body.querySelector('#locket-shutter-btn')?.addEventListener('click', () => {
        if (cameraError || !stream) {
          captureInput?.click();
        } else {
          captureFromVideo();
        }
      });

      body.querySelector('#locket-flip-btn')?.addEventListener('click', async () => {
        facingMode = facingMode === 'user' ? 'environment' : 'user';
        await startCamera();
      });

      body.querySelector('#locket-to-feed')?.addEventListener('click', () => {
        mode = 'feed';
        stopCamera();
        render();
      });

      body.querySelector('#locket-caption-input')?.addEventListener('input', (e) => {
        draftCaption = e.target.value;
      });
      body.querySelector('#locket-caption-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          publishDraft();
        }
      });

      body.querySelectorAll('[data-vis]').forEach((btn) => {
        btn.addEventListener('click', () => {
          draftVisibility = btn.dataset.vis;
          body.querySelectorAll('[data-vis]').forEach((b) => b.classList.toggle('active', b === btn));
        });
      });

      body.querySelector('#locket-discard-btn')?.addEventListener('click', () => {
        revokeDraft();
        renderBody();
      });
      body.querySelector('#locket-publish-btn')?.addEventListener('click', publishDraft);

      if (!isDraft && !cameraError && !stream) {
        startCamera();
      }
      return;
    }

    if (mode === 'grid') {
      body.innerHTML = `
        <div class="locket-grid-wrap">
          ${moments.length === 0
            ? `<div class="locket-empty">Chưa có khoảnh khắc nào. Hãy bấm <b>Chụp ảnh</b> để mở đầu nhé!</div>`
            : `<div class="locket-grid">
                ${moments.map((m) => `
                  <button class="locket-grid-tile" data-open-moment="${m.id}">
                    <img src="${escapeHtml(m.imageUrl)}" alt="${escapeHtml(m.caption || '')}" loading="lazy" />
                    <div class="locket-grid-meta">
                      ${renderAvatar(m.author, 'xs', false)}
                      <span>${escapeHtml(m.author.displayName)}</span>
                    </div>
                  </button>
                `).join('')}
              </div>`
          }
        </div>
      `;
      body.querySelectorAll('[data-open-moment]').forEach((btn) => {
        btn.addEventListener('click', () => {
          focusMomentId = Number(btn.dataset.openMoment);
          mode = 'feed';
          render();
        });
      });
      return;
    }

    body.innerHTML = `
      <div class="locket-feed" id="locket-feed">
        ${moments.length === 0
          ? `
            <div class="locket-empty">
              <p>Chưa có khoảnh khắc nào từ bạn bè.</p>
              <button class="locket-gold-btn" id="locket-empty-snap" style="margin-top:12px;">
                <span class="icon sm">${ICONS.camera}</span>Chụp khoảnh khắc đầu tiên
              </button>
            </div>
          `
          : moments.map((m) => {
              const grouped = groupMomentReactions(m.reactions);
              return `
                <article class="locket-card" data-moment-id="${m.id}">
                  <div class="locket-card-head">
                    <div class="locket-card-author">
                      ${renderAvatar(m.author, 'sm', true)}
                      <div>
                        <div class="locket-author-name">${escapeHtml(m.author.displayName)}${m.isMine ? ' (Bạn)' : ''}</div>
                        <div class="locket-author-time">${escapeHtml(formatShortRelative(m.createdAt))}${m.visibility === 'all' ? ' · Công khai' : ''}</div>
                      </div>
                    </div>
                    ${m.isMine ? `<button class="locket-icon-pill danger" data-delete-moment="${m.id}" title="Xóa khoảnh khắc"><span class="icon sm">${ICONS.trash}</span></button>` : ''}
                  </div>

                  <div class="locket-card-photo">
                    <img src="${escapeHtml(m.imageUrl)}" alt="${escapeHtml(m.caption || '')}" loading="lazy" />
                    ${m.caption ? `<div class="locket-photo-caption">${escapeHtml(m.caption)}</div>` : ''}
                  </div>

                  <div class="locket-card-reactions">
                    <div class="locket-react-bar">
                      ${LOCKET_REACTIONS.map((emoji) => {
                        const hit = grouped.find((g) => g.emoji === emoji);
                        return `
                          <button class="locket-react-chip ${hit?.mine ? 'mine' : ''}" data-react-moment="${m.id}" data-emoji="${emoji}">
                            <span>${emoji}</span>
                            ${hit ? `<span class="lrc-count">${hit.count}</span>` : ''}
                          </button>
                        `;
                      }).join('')}
                    </div>
                  </div>

                  ${!m.isMine ? `
                    <form class="locket-reply-form" data-reply-moment="${m.id}">
                      <input type="text" placeholder="Trả lời ${escapeHtml(m.author.displayName)}..." maxlength="500" />
                      <button type="submit" class="locket-reply-send" title="Gửi vào tin nhắn">
                        <span class="icon sm">${ICONS.send}</span>
                      </button>
                    </form>
                  ` : ''}
                </article>
              `;
            }).join('')
        }
      </div>
      <button class="locket-fab-snap" id="locket-fab-snap" title="Chụp ảnh mới">
        <span class="icon lg">${ICONS.camera}</span>
      </button>
    `;

    body.querySelector('#locket-empty-snap')?.addEventListener('click', () => {
      mode = 'camera';
      render();
    });
    body.querySelector('#locket-fab-snap')?.addEventListener('click', () => {
      mode = 'camera';
      render();
    });

    body.querySelectorAll('[data-react-moment]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.reactMoment);
        const emoji = btn.dataset.emoji;
        try {
          const res = await api(`/api/moments/${id}/react`, { method: 'POST', body: { emoji } });
          const target = moments.find((x) => x.id === id);
          if (target) {
            target.reactions = res.reactions;
            renderBody();
          }
        } catch (err) {
          onToast(err.message, 'error');
        }
      });
    });

    body.querySelectorAll('[data-delete-moment]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Bạn có chắc muốn xóa khoảnh khắc này?')) return;
        const id = Number(btn.dataset.deleteMoment);
        try {
          await api(`/api/moments/${id}`, { method: 'DELETE' });
          moments = moments.filter((x) => x.id !== id);
          onToast('Đã xóa khoảnh khắc');
          renderBody();
        } catch (err) {
          onToast(err.message, 'error');
        }
      });
    });

    body.querySelectorAll('[data-reply-moment]').forEach((form) => {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = Number(form.dataset.replyMoment);
        const input = form.querySelector('input');
        const content = input?.value.trim() || '';
        if (!content) return;
        try {
          const res = await api(`/api/moments/${id}/reply`, { method: 'POST', body: { content } });
          input.value = '';
          onToast('Đã gửi phản hồi vào tin nhắn! 💬', 'success');
          if (res.conversationId) {
            close();
            onOpenConversation(res.conversationId);
          }
        } catch (err) {
          onToast(err.message, 'error');
        }
      });
    });

    if (focusMomentId) {
      const targetEl = body.querySelector(`[data-moment-id="${focusMomentId}"]`);
      if (targetEl) targetEl.scrollIntoView({ behavior: 'auto', block: 'center' });
      focusMomentId = null;
    }
  }

  function render() {
    if (!isOpen) return;
    const el = ensureOverlay();
    if (!el.querySelector('#locket-header')) {
      el.innerHTML = `
        <div class="locket-shell">
          <div class="locket-header" id="locket-header"></div>
          <div class="locket-body" id="locket-body"></div>
        </div>
      `;
    }
    el.classList.add('open');
    renderHeader();
    renderBody();
  }

  async function open(initialMode = 'camera') {
    isOpen = true;
    mode = initialMode;
    unseenCount = 0;
    onBadgeChange?.(0);
    await fetchMoments().catch(() => {});
    render();
  }

  function close() {
    isOpen = false;
    stopCamera();
    if (overlayEl) {
      overlayEl.classList.remove('open');
    }
  }

  function handleMomentNew(moment) {
    if (!moment) return;
    const exists = moments.some((m) => m.id === moment.id);
    if (!exists && (!filterUserId || filterUserId === moment.userId)) {
      moments.unshift(moment);
    }
    if (!isOpen && !moment.isMine) {
      unseenCount += 1;
      onBadgeChange?.(unseenCount);
      onToast(`📸 ${moment.author?.displayName || 'Bạn bè'} vừa đăng khoảnh khắc mới!`);
    } else if (isOpen && mode !== 'camera') {
      renderBody();
    } else if (isOpen && mode === 'camera' && !draftPreviewUrl) {
      const teaser = overlayEl?.querySelector('#locket-to-feed');
      if (teaser) {
        teaser.innerHTML = `<img src="${escapeHtml(moment.imageUrl)}" alt="" /><span>Xem ${moments.length} khoảnh khắc bạn bè</span>`;
      }
    }
  }

  function handleMomentReaction({ momentId, reactions }) {
    const m = moments.find((x) => x.id === momentId);
    if (m) {
      m.reactions = reactions;
      if (isOpen && mode === 'feed') renderBody();
    }
  }

  function handleMomentDeleted({ momentId }) {
    moments = moments.filter((x) => x.id !== momentId);
    if (isOpen && mode !== 'camera') renderBody();
  }

  function getUnseenCount() {
    return unseenCount;
  }

  function isOverlayOpen() {
    return isOpen;
  }

  return {
    open,
    close,
    handleMomentNew,
    handleMomentReaction,
    handleMomentDeleted,
    getUnseenCount,
    isOverlayOpen,
  };
}
