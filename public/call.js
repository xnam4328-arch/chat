import { ICONS } from './icons.js';
import { escapeHtml, renderAvatar } from './utils.js';

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

export function createCallController({ getSocket, onToast }) {
  let pc = null;
  let localStream = null;
  let remoteStream = null;
  let peerUser = null;
  let callType = 'audio'; // 'audio' | 'video'
  let phase = 'idle'; // 'idle' | 'calling' | 'incoming' | 'connected'
  let pendingOffer = null;
  let pendingIce = [];
  let micMuted = false;
  let camOff = false;
  let timerId = null;
  let seconds = 0;
  let overlayEl = null;

  function ensureOverlay() {
    if (!overlayEl) {
      overlayEl = document.createElement('div');
      overlayEl.id = 'call-overlay';
      overlayEl.className = 'call-overlay';
      document.body.appendChild(overlayEl);
    }
    return overlayEl;
  }

  function formatDuration(sec) {
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function startTimer() {
    stopTimer();
    seconds = 0;
    timerId = setInterval(() => {
      seconds += 1;
      const el = overlayEl?.querySelector('#call-timer');
      if (el) el.textContent = formatDuration(seconds);
    }, 1000);
  }

  function stopTimer() {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function cleanup() {
    stopTimer();
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.close();
      pc = null;
    }
    if (localStream) {
      localStream.getTracks().forEach((t) => t.stop());
      localStream = null;
    }
    remoteStream = null;
    peerUser = null;
    pendingOffer = null;
    pendingIce = [];
    micMuted = false;
    camOff = false;
    phase = 'idle';
    if (overlayEl) {
      overlayEl.classList.remove('open');
      overlayEl.innerHTML = '';
    }
  }

  async function acquireMedia(type) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Trình duyệt không hỗ trợ gọi thoại / video');
    }
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: type === 'video' ? { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } : false,
      });
    } catch {
      if (type === 'video') {
        onToast('Không tìm thấy camera, chuyển sang gọi thoại');
        callType = 'audio';
        return await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      }
      throw new Error('Chưa cấp quyền micro để thực hiện cuộc gọi');
    }
  }

  function createPeerConnection(targetUserId) {
    const sock = getSocket();
    pc = new RTCPeerConnection(ICE_CONFIG);
    remoteStream = new MediaStream();

    if (localStream) {
      localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));
    }

    pc.ontrack = (event) => {
      event.streams[0]?.getTracks().forEach((t) => remoteStream.addTrack(t));
      const rv = overlayEl?.querySelector('#call-remote-video');
      const ra = overlayEl?.querySelector('#call-remote-audio');
      if (rv && callType === 'video') {
        rv.srcObject = remoteStream;
        rv.play().catch(() => {});
      }
      if (ra) {
        ra.srcObject = remoteStream;
        ra.play().catch(() => {});
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate && sock) {
        sock.emit('call:ice', { toUserId: targetUserId, candidate: event.candidate });
      }
    };

    pc.onconnectionstatechange = () => {
      if (!pc) return;
      if (pc.connectionState === 'connected' && phase !== 'connected') {
        phase = 'connected';
        startTimer();
        render();
      } else if (['disconnected', 'failed', 'closed'].includes(pc.connectionState)) {
        endCall(false);
      }
    };
  }

  async function flushPendingIce() {
    if (!pc || !pc.remoteDescription) return;
    while (pendingIce.length > 0) {
      const c = pendingIce.shift();
      try {
        await pc.addIceCandidate(new RTCIceCandidate(c));
      } catch {
        // ignore
      }
    }
  }

  async function startCall(targetUser, type = 'audio', conversationId = null) {
    if (phase !== 'idle') {
      onToast('Bạn đang trong một cuộc gọi khác');
      return;
    }
    const sock = getSocket();
    if (!sock) {
      onToast('Chưa kết nối tới máy chủ', 'error');
      return;
    }

    peerUser = targetUser;
    callType = type === 'video' ? 'video' : 'audio';
    phase = 'calling';
    render();

    try {
      localStream = await acquireMedia(callType);
      createPeerConnection(targetUser.id);
      render();

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      sock.emit('call:offer', {
        toUserId: targetUser.id,
        callType,
        offer,
        conversationId,
      }, (ack) => {
        if (ack && !ack.ok) {
          onToast(ack.error || 'Không thể thực hiện cuộc gọi', 'error');
          cleanup();
        }
      });
    } catch (err) {
      onToast(err.message || 'Không thể bắt đầu cuộc gọi', 'error');
      cleanup();
    }
  }

  function handleIncoming({ fromUser, callType: incomingType, offer }) {
    const sock = getSocket();
    if (phase !== 'idle') {
      sock?.emit('call:reject', { toUserId: fromUser.id, reason: 'busy' });
      return;
    }
    peerUser = fromUser;
    callType = incomingType === 'video' ? 'video' : 'audio';
    pendingOffer = offer;
    pendingIce = [];
    phase = 'incoming';
    render();
  }

  async function acceptIncoming() {
    if (phase !== 'incoming' || !peerUser || !pendingOffer) return;
    const sock = getSocket();
    try {
      localStream = await acquireMedia(callType);
      createPeerConnection(peerUser.id);
      await pc.setRemoteDescription(new RTCSessionDescription(pendingOffer));
      await flushPendingIce();

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      sock?.emit('call:answer', { toUserId: peerUser.id, answer });

      phase = 'connected';
      startTimer();
      render();
    } catch (err) {
      onToast(err.message || 'Không thể nhận cuộc gọi', 'error');
      rejectIncoming();
    }
  }

  function rejectIncoming() {
    const sock = getSocket();
    if (peerUser) {
      sock?.emit('call:reject', { toUserId: peerUser.id, reason: 'rejected' });
    }
    cleanup();
  }

  async function handleAnswered({ fromUserId, answer }) {
    if (!pc || !peerUser || peerUser.id !== fromUserId) return;
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(answer));
      await flushPendingIce();
      phase = 'connected';
      startTimer();
      render();
    } catch {
      endCall(true);
    }
  }

  async function handleIce({ fromUserId, candidate }) {
    if (!peerUser || peerUser.id !== fromUserId || !candidate) return;
    if (pc && pc.remoteDescription) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // ignore
      }
    } else {
      pendingIce.push(candidate);
    }
  }

  function handleRejected({ reason }) {
    onToast(reason === 'busy' ? 'Người dùng đang bận cuộc gọi khác' : 'Cuộc gọi đã bị từ chối');
    cleanup();
  }

  function handleEnded() {
    onToast('Cuộc gọi đã kết thúc');
    cleanup();
  }

  function endCall(notifyPeer = true) {
    const sock = getSocket();
    if (notifyPeer && peerUser && sock) {
      sock.emit('call:end', { toUserId: peerUser.id });
    }
    cleanup();
  }

  function render() {
    if (phase === 'idle' || !peerUser) return;
    const el = ensureOverlay();
    el.classList.add('open');

    const name = peerUser.nickname || peerUser.displayName || 'Người dùng';
    const isVideo = callType === 'video';
    const statusLabel = phase === 'calling'
      ? 'Đang gọi...'
      : (phase === 'incoming' ? (isVideo ? 'Cuộc gọi video đến...' : 'Cuộc gọi thoại đến...') : formatDuration(seconds));

    el.innerHTML = `
      <div class="call-card ${isVideo ? 'video-mode' : ''}">
        <audio id="call-remote-audio" autoplay playsinline></audio>
        ${isVideo ? `
          <div class="call-video-stage">
            <video id="call-remote-video" class="call-remote-video" autoplay playsinline></video>
            <video id="call-local-video" class="call-local-video" autoplay playsinline muted></video>
            <div class="call-video-overlay-info">
              <div class="call-peer-name">${escapeHtml(name)}</div>
              <div class="call-status-text" id="call-timer">${escapeHtml(statusLabel)}</div>
            </div>
          </div>
        ` : `
          <div class="call-audio-stage">
            <div class="call-pulse-ring">${renderAvatar(peerUser, 'xl', false)}</div>
            <div class="call-peer-name">${escapeHtml(name)}</div>
            <div class="call-status-text" id="call-timer">${escapeHtml(statusLabel)}</div>
          </div>
        `}

        <div class="call-controls">
          ${phase === 'incoming' ? `
            <button class="call-btn reject" id="call-reject-btn" title="Từ chối"><span class="icon lg">${ICONS.phoneOff}</span></button>
            <button class="call-btn accept" id="call-accept-btn" title="Nghe máy"><span class="icon lg">${isVideo ? ICONS.video : ICONS.phone}</span></button>
          ` : `
            <button class="call-btn ${micMuted ? 'active' : ''}" id="call-mic-btn" title="${micMuted ? 'Bật micro' : 'Tắt micro'}">
              <span class="icon">${micMuted ? ICONS.micOff : ICONS.mic}</span>
            </button>
            ${isVideo ? `
              <button class="call-btn ${camOff ? 'active' : ''}" id="call-cam-btn" title="${camOff ? 'Bật camera' : 'Tắt camera'}">
                <span class="icon">${camOff ? ICONS.videoOff : ICONS.video}</span>
              </button>
            ` : ''}
            <button class="call-btn reject" id="call-end-btn" title="Kết thúc"><span class="icon lg">${ICONS.phoneOff}</span></button>
          `}
        </div>
      </div>
    `;

    const lv = el.querySelector('#call-local-video');
    if (lv && localStream && isVideo) {
      lv.srcObject = localStream;
      lv.play().catch(() => {});
    }
    const rv = el.querySelector('#call-remote-video');
    if (rv && remoteStream && isVideo) {
      rv.srcObject = remoteStream;
      rv.play().catch(() => {});
    }
    const ra = el.querySelector('#call-remote-audio');
    if (ra && remoteStream) {
      ra.srcObject = remoteStream;
      ra.play().catch(() => {});
    }

    el.querySelector('#call-accept-btn')?.addEventListener('click', acceptIncoming);
    el.querySelector('#call-reject-btn')?.addEventListener('click', rejectIncoming);
    el.querySelector('#call-end-btn')?.addEventListener('click', () => endCall(true));

    el.querySelector('#call-mic-btn')?.addEventListener('click', () => {
      micMuted = !micMuted;
      localStream?.getAudioTracks().forEach((t) => { t.enabled = !micMuted; });
      render();
    });

    el.querySelector('#call-cam-btn')?.addEventListener('click', () => {
      camOff = !camOff;
      localStream?.getVideoTracks().forEach((t) => { t.enabled = !camOff; });
      render();
    });
  }

  return {
    startCall,
    handleIncoming,
    handleAnswered,
    handleIce,
    handleRejected,
    handleEnded,
    endCall,
  };
}
