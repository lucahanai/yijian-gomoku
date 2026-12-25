(() => {
  'use strict';
  const Core = window.GomokuCore;
  const API_BASE = location.hostname.endsWith('github.io') ? 'https://yijian-gomoku.hancyrust.workers.dev' : '';
  const apiUrl = (p) => (API_BASE ? `${API_BASE}/${p.replace(/^\//, '')}` : p);
  const $ = (id) => document.getElementById(id);

  const app = {
    mode: 'online', // online | local
    code: '',
    token: '',
    state: null,
    pollGen: 0,
    polling: false,
    connected: false,
    config: { publicUrl: null, lanUrl: null },
    hover: null,
    cursor: { r: 7, c: 7 },
    keyboardActive: false,
    soundOn: localStorage.getItem('yijian.sound') !== '0',
    activeTab: 'moves',
    chatUnread: 0,
    knownChatIds: new Set(),
    resultDismissedKey: null,
    lastMoveKey: '',
    lastAnim: null,
    notifiedRequestKeys: new Set(),
    actionPending: false,
    pollTimer: null,
    clockTimer: null,
  };

  let audioCtx = null;

  function ensureAudio() {
    if (!app.soundOn) return null;
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return audioCtx;
    } catch (_) { return null; }
  }

  function playTone(freq, duration, type = 'sine', gainValue = 0.08, delay = 0) {
    const ctx = ensureAudio();
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(gainValue, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  function playStoneSound() {
    const ctx = ensureAudio();
    if (!ctx) return;
    const duration = 0.045;
    const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * duration), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, 3);
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1250;
    filter.Q.value = 1.1;
    const gain = ctx.createGain();
    gain.gain.value = 0.42;
    noise.connect(filter).connect(gain).connect(ctx.destination);
    noise.start();
    playTone(210, 0.09, 'triangle', 0.12);
  }

  function playNotifySound() {
    playTone(660, 0.14, 'sine', 0.045, 0);
    playTone(880, 0.18, 'sine', 0.04, 0.11);
  }

  function playWinSound() {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => playTone(f, 0.34, 'sine', 0.065, i * 0.11));
  }

  function toast(message, isError = false) {
    const box = $('toastContainer');
    while (box.children.length >= 3) box.firstElementChild.remove();
    const el = document.createElement('div');
    el.className = 'toast' + (isError ? ' error' : '');
    el.textContent = message;
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity .25s';
      setTimeout(() => el.remove(), 260);
    }, isError ? 3600 : 2600);
  }

  async function api(url, options = {}) {
    const res = await fetch(apiUrl(url), {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    });
    let data = {};
    try { data = await res.json(); } catch (_) {}
    if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
    return data;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_) {}
      ta.remove();
      return ok;
    }
  }

  function getSavedName() {
    return localStorage.getItem('yijian.name') || '';
  }

  function getSession(code) {
    try { return JSON.parse(localStorage.getItem(`yijian.room.${code}`) || 'null'); }
    catch (_) { return null; }
  }

  function saveSession(code, token, name) {
    localStorage.setItem(`yijian.room.${code}`, JSON.stringify({ token, name }));
  }

  function clearSession(code) {
    localStorage.removeItem(`yijian.room.${code}`);
  }

  function basePath() {
    const p = location.pathname;
    return p.endsWith('/') ? p : p.replace(/\/[^/]*$/, '/');
  }

  function isLocalHost() {
    return ['localhost', '127.0.0.1', '0.0.0.0'].includes(location.hostname);
  }

  function inviteUrl() {
    if (isLocalHost() && app.config.publicUrl) return `${app.config.publicUrl}/?room=${encodeURIComponent(app.code)}`;
    return `${location.origin}${basePath()}?room=${encodeURIComponent(app.code)}`;
  }

  // ---------------- 首页 ----------------
  function showHomeError(msg) {
    const el = $('lobbyError');
    if (!msg) { el.hidden = true; el.textContent = ''; return; }
    el.textContent = msg;
    el.hidden = false;
  }

  function setHomeBusy(busy) {
    $('createRoomBtn').disabled = busy;
    $('joinRoomBtn').disabled = busy;
    $('createRoomBtn').querySelector('span').textContent = busy ? '正在准备棋室…' : '创建在线棋局';
  }

  async function createOnlineRoom() {
    const name = $('nameInput').value.trim() || `棋友${Math.floor(100 + Math.random() * 900)}`;
    localStorage.setItem('yijian.name', name);
    ensureAudio();
    setHomeBusy(true);
    showHomeError('');
    try {
      const data = await api('api/rooms', { method: 'POST', body: JSON.stringify({ name }) });
      saveSession(data.roomCode, data.token, name);
      enterOnlineRoom(data.roomCode, data.token, data.state);
      toast(`棋室已创建，房间号 ${data.roomCode}，快邀请朋友吧`);
    } catch (err) {
      showHomeError(err.message);
    } finally {
      setHomeBusy(false);
    }
  }

  async function joinOnlineRoom(rawInput, silentAuto = false) {
    const code = Core.parseRoomCode(rawInput);
    if (!code || code.length < 4) {
      if (!silentAuto) showHomeError('请输入有效的 6 位房间号，或直接粘贴好友发给你的邀请链接。');
      return false;
    }
    const saved = getSession(code);
    const name = $('nameInput').value.trim() || (saved && saved.name) || `棋友${Math.floor(100 + Math.random() * 900)}`;
    localStorage.setItem('yijian.name', name);
    if (!silentAuto) setHomeBusy(true);
    showHomeError('');
    try {
      const data = await api(`api/rooms/${code}/join`, {
        method: 'POST',
        body: JSON.stringify({ name, token: saved ? saved.token : undefined }),
      });
      saveSession(code, data.token, name);
      enterOnlineRoom(code, data.token, data.state);
      if (data.role === 'spectator') toast('黑白席位已满，你已进入旁观席');
      else if (data.state.you.role !== data.role || data.role === 'black') toast('欢迎回来，已恢复你的座位');
      return true;
    } catch (err) {
      clearSession(code);
      if (!silentAuto) showHomeError(err.message);
      else {
        $('inviteBanner').hidden = false;
        $('inviteCodeText').textContent = code;
        $('roomCodeInput').value = code;
      }
      return false;
    } finally {
      if (!silentAuto) setHomeBusy(false);
    }
  }

  // ---------------- 本地模式 ----------------
  function makeLocalState() {
    return {
      code: 'LOCAL',
      local: true,
      board: Core.createBoard(),
      turn: 1,
      status: 'playing',
      winner: 0,
      winLine: [],
      moves: [],
      startedAt: Date.now(),
      finishedAt: null,
      round: 1,
      players: { black: { name: '黑方（先手）', online: true }, white: { name: '白方（后手）', online: true } },
      spectatorCount: 0,
      requests: { undo: null, restart: null, draw: null },
      chat: [{ id: 'local-start', role: 'system', name: '系统', text: '本机双人对战开始：双方轮流在同一设备落子', at: Date.now() }],
      you: { role: 'black', name: '本机玩家' },
    };
  }

  function startLocalGame() {
    closeEvents();
    app.mode = 'local';
    app.code = 'LOCAL';
    app.token = '';
    app.lastMoveKey = '';
    app.knownChatIds = new Set(['local-start']);
    app.resultDismissedKey = null;
    app.connected = true;
    history.replaceState(null, '', basePath());
    showGameView();
    applyState(makeLocalState());
  }

  function performLocalAction(type, payload = {}) {
    const s = app.state;
    if (!s) return;
    const now = Date.now();
    if (type === 'move') {
      if (s.status !== 'playing') return toast('本局已经结束，点击重新开始再来一局', true);
      const { r, c } = payload;
      if (s.board[r * Core.SIZE + c] !== 0) return toast('这里已经有棋子了', true);
      const color = s.turn;
      s.board[r * Core.SIZE + c] = color;
      s.moves.push({ r, c, color, at: now });
      const line = Core.checkWin(s.board, r, c, color);
      app.lastAnim = { key: `local-anim-${now}`, start: performance.now() };
      playStoneSound();
      if (line) {
        s.status = 'won'; s.winner = color; s.winLine = line; s.finishedAt = now;
        s.chat.push({ id: `win-${now}`, role: 'system', name: '系统', text: `${color === 1 ? '黑' : '白'}棋五子连珠，赢下本局`, at: now });
        setTimeout(() => playWinSound(), 120);
      } else if (Core.isFull(s.board)) {
        s.status = 'draw'; s.finishedAt = now;
        s.chat.push({ id: `draw-${now}`, role: 'system', name: '系统', text: '棋盘已满，握手言和', at: now });
      } else {
        s.turn = color === 1 ? 2 : 1;
        s.you.role = s.turn === 1 ? 'black' : 'white';
      }
    } else if (type === 'undo') {
      const last = s.moves.pop();
      if (!last) return;
      s.board[last.r * Core.SIZE + last.c] = 0;
      s.turn = last.color;
      s.you.role = last.color === 1 ? 'black' : 'white';
      s.status = 'playing'; s.winner = 0; s.winLine = []; s.finishedAt = null;
      playStoneSound();
      app.lastMoveKey = lastKeyOf(s);
      renderAll();
      drawBoard();
      return;
    } else if (type === 'restart') {
      s.board = Core.createBoard(); s.turn = 1; s.moves = []; s.winner = 0; s.winLine = [];
      s.status = 'playing'; s.finishedAt = null; s.startedAt = now; s.round += 1;
      s.you.role = 'black';
      s.chat.push({ id: `restart-${now}`, role: 'system', name: '系统', text: `第 ${s.round} 局开始，黑棋先行`, at: now });
    } else if (type === 'draw') {
      if (s.status !== 'playing') return;
      s.status = 'draw'; s.winner = 0; s.finishedAt = now;
      s.chat.push({ id: `draw-${now}`, role: 'system', name: '系统', text: '双方本机和棋', at: now });
    } else if (type === 'chat') {
      if (!payload.text) return;
      s.chat.push({ id: `c-${now}-${Math.random()}`, role: s.you.role, name: s.you.role === 'black' ? '黑方' : '白方', text: payload.text, at: now });
      s.chat = s.chat.slice(-60);
      $('chatInput').value = '';
    }
    applyState({ ...s, board: [...s.board], moves: [...s.moves], chat: [...s.chat] }, true);
  }

  // ---------------- 在线同步 ----------------
  function enterOnlineRoom(code, token, initialState) {
    closeEvents();
    app.mode = 'online';
    app.code = code;
    app.token = token;
    app.lastMoveKey = initialState ? lastKeyOf(initialState) : '';
    app.knownChatIds = new Set(initialState ? initialState.chat.map((m) => m.id) : []);
    app.resultDismissedKey = null;
    history.replaceState(null, '', `${basePath()}?room=${code}`);
    showGameView();
    if (initialState) applyState(initialState, true);
    connectEvents();
  }

  function connectEvents() {
    closeEvents(false);
    if (app.mode !== 'online' || !app.token) return;
    const gen = ++app.pollGen;
    app.polling = true;
    (async () => {
      let failures = 0;
      while (app.mode === 'online' && app.token && gen === app.pollGen) {
        try {
          const since = app.state && typeof app.state.version === 'number' ? app.state.version : -1;
          const res = await fetch(apiUrl(`api/rooms/${app.code}/poll?token=${encodeURIComponent(app.token)}&since=${since}`));
          if (gen !== app.pollGen) break;
          if (res.status === 401 || res.status === 404) {
            app.connected = false;
            renderConnection();
            toast(res.status === 404 ? '棋局已结束或服务器已重启' : '座位凭证已失效，请重新加入房间', true);
            leaveToHome();
            break;
          }
          if (!res.ok) throw new Error('网络请求失败');
          const data = await res.json();
          app.connected = true;
          failures = 0;
          renderConnection();
          if (data.state) applyState(data.state);
        } catch (_) {
          if (gen !== app.pollGen) break;
          app.connected = false;
          renderConnection();
          failures += 1;
          await new Promise((resolve) => setTimeout(resolve, Math.min(4000, 500 * failures)));
        }
      }
      if (gen === app.pollGen) app.polling = false;
    })();
  }

  function closeEvents(resetFlag = true) {
    app.pollGen += 1;
    app.polling = false;
    if (resetFlag) app.connected = false;
  }

  async function sendAction(type, extra = {}) {
    if (app.mode === 'local') {
      if (type === 'move') performLocalAction('move', extra);
      else if (type === 'undo_request') performLocalAction('undo');
      else if (type === 'restart_request') performLocalAction('restart');
      else if (type === 'draw_request') performLocalAction('draw');
      else if (type === 'chat') performLocalAction('chat', extra);
      return;
    }
    if (app.actionPending && type === 'move') return;
    if (type === 'move') app.actionPending = true;
    try {
      const data = await api(`api/rooms/${app.code}/action`, {
        method: 'POST',
        body: JSON.stringify({ token: app.token, type, ...extra }),
      });
      if (data.state) applyState(data.state);
    } catch (err) {
      toast(err.message, true);
      playTone(180, 0.14, 'triangle', 0.06);
      // 操作冲突时主动拉一次最新状态
      try {
        const fresh = await api(`api/rooms/${app.code}/state?token=${encodeURIComponent(app.token)}`);
        applyState(fresh.state);
      } catch (_) {}
    } finally {
      if (type === 'move') app.actionPending = false;
    }
  }

  function lastKeyOf(s) {
    const last = s.moves[s.moves.length - 1];
    return last ? `${s.code}:${s.round}:${s.moves.length}:${last.r},${last.c}:${last.color}` : `${s.code}:${s.round}:0`;
  }

  function resultKeyOf(s) {
    return `${s.code}:${s.round}:${s.status}:${s.finishedAt || ''}`;
  }

  function applyState(next, silentSound = false) {
    const prev = app.state;
    if (prev && next.version != null && prev.version != null && next.version < prev.version) return;
    if (prev && prev.code === next.code && app.mode === 'online') {
      const prevKey = lastKeyOf(prev);
      const nextKey = lastKeyOf(next);
      if (prev.moves.length !== next.moves.length || prev.round !== next.round) {
        app.resultDismissedKey = null;
      }
      if (next.moves.length > 0 && nextKey !== prevKey && next.moves.length > prev.moves.length) {
        app.lastAnim = { key: nextKey, start: performance.now() };
        if (!silentSound) playStoneSound();
      }
      if ((next.status === 'won' || next.status === 'draw') && prev.status !== next.status && !silentSound) {
        setTimeout(() => playWinSound(), 120);
      }
    } else if (next.moves.length > 0) {
      app.lastAnim = { key: lastKeyOf(next), start: performance.now() };
    }

    // 请求通知
    const labels = { undo: '悔棋', restart: '重新开始', draw: '和棋' };
    for (const kind of Object.keys(labels)) {
      const req = next.requests && next.requests[kind];
      if (req && !req.mine) {
        const key = `${kind}:${req.by}:${req.at}`;
        if (!app.notifiedRequestKeys.has(key)) {
          app.notifiedRequestKeys.add(key);
          if (prev) {
            toast(`${req.byName} 向你发起「${labels[kind]}」请求`);
            playNotifySound();
          }
        }
      }
    }

    // 聊天未读
    if (next.chat) {
      for (const m of next.chat) {
        if (app.knownChatIds.has(m.id)) continue;
        app.knownChatIds.add(m.id);
        if (m.role !== 'system' && prev && app.activeTab !== 'chat' && (!next.you || m.role !== next.you.role)) {
          app.chatUnread++;
        }
      }
      if (app.knownChatIds.size > 300) app.knownChatIds = new Set(next.chat.map((m) => m.id));
    }

    app.state = next;
    renderAll();
    drawBoard();
  }

  function leaveToHome() {
    closeEvents();
    if (app.mode === 'online' && app.token && app.state && app.state.you.role !== 'spectator') {
      // 保留服务器席位，方便误退出或刷新后凭本地 token 回来
    }
    app.state = null;
    app.mode = 'online';
    app.code = '';
    app.token = '';
    $('gameView').hidden = true;
    $('homeView').hidden = false;
    history.replaceState(null, '', basePath());
    drawPreview();
  }

  function showGameView() {
    $('homeView').hidden = true;
    $('gameView').hidden = false;
    $('resultOverlay').hidden = true;
    setTimeout(() => { resizeBoardCanvas(); drawBoard(); }, 0);
  }

  // ---------------- UI 渲染 ----------------
  function renderConnection() {
    const el = $('connStatus');
    const isLocal = app.mode === 'local';
    el.hidden = isLocal;
    el.classList.toggle('reconnecting', !app.connected);
    $('connText').textContent = app.connected ? '实时已连接' : '正在重连…';
  }

  function renderAll() {
    const s = app.state;
    if (!s) return;
    const isLocal = app.mode === 'local' || s.local;
    const role = s.you ? s.you.role : null;
    const isBlack = role === 'black';
    const isWhite = role === 'white';
    const seated = isBlack || isWhite;
    const myColor = isBlack ? 1 : isWhite ? 2 : 0;

    renderConnection();
    $('roomBadge').hidden = isLocal;
    $('modePill').textContent = isLocal ? '本机双人' : (role === 'spectator' ? '旁观模式' : '在线对弈');
    $('modePill').classList.toggle('local', isLocal);
    $('roomCodeLabel').textContent = s.code;
    $('inviteBigCode').textContent = s.code;

    $('blackName').textContent = s.players.black ? s.players.black.name : '等待黑方…';
    $('whiteName').textContent = s.players.white ? s.players.white.name : '等待白方…';
    $('blackYouTag').hidden = !(isBlack && !isLocal);
    $('whiteYouTag').hidden = !(isWhite && !isLocal);
    $('blackOnlineDot').style.display = isLocal ? 'none' : '';
    $('whiteOnlineDot').style.display = isLocal ? 'none' : '';
    $('blackOnlineDot').classList.toggle('online', !!(s.players.black && s.players.black.online));
    $('whiteOnlineDot').classList.toggle('online', !!(s.players.white && s.players.white.online));
    $('blackStatusText').textContent = !s.players.black ? '席位空缺' : s.players.black.online || isLocal ? '先手 · 已在线' : '暂时离线';
    $('whiteStatusText').textContent = !s.players.white ? '等待加入' : s.players.white.online || isLocal ? '后手 · 已在线' : '暂时离线';
    $('blackCard').classList.toggle('active-turn', s.status === 'playing' && s.turn === 1);
    $('whiteCard').classList.toggle('active-turn', s.status === 'playing' && s.turn === 2);
    $('roundLabel').textContent = `第 ${s.round} 局`;
    $('moveCountLabel').textContent = `${s.moves.length} 手`;

    // 邀请卡片与座位状态
    $('inviteCard').hidden = isLocal;
    const bothSeated = !!(s.players.black && s.players.white);
    $('seatStateBadge').textContent = bothSeated ? '双人对弈就绪' : (s.players.black ? '等待白方' : '等待黑方');
    $('seatStateBadge').classList.toggle('ready', bothSeated);
    $('inviteHintText').textContent = bothSeated
      ? '好友已满员。新打开链接的朋友会自动进入旁观席，实时观看你们的棋局。'
      : '朋友打开链接会自动落座，无需下载或注册。';
    const lanBtn = $('copyLanBtn');
    if (app.config.lanUrl && isLocalHost() && !app.config.publicUrl) {
      lanBtn.hidden = false;
      lanBtn.textContent = `同一 Wi-Fi 局域网地址：${app.config.lanUrl}/?room=${s.code}（点击复制）`;
    } else if (app.config.lanUrl && isLocalHost()) {
      lanBtn.hidden = false;
      lanBtn.textContent = `朋友在同一 Wi-Fi？也可发局域网地址（点击复制）`;
    } else {
      lanBtn.hidden = true;
    }

    // 旁观栏
    $('spectatorBar').hidden = !( !isLocal && role === 'spectator' );
    $('claimBlackBtn').hidden = !!s.players.black;
    $('claimWhiteBtn').hidden = !!s.players.white;
    $('leaveSeatBtn').hidden = isLocal || !seated;

    // 状态提示
    const hintStone = $('turnStone');
    hintStone.className = 'turn-stone';
    let title = '', sub = '';
    if (s.status === 'waiting') {
      hintStone.classList.add('black-stone');
      title = s.players.black ? '等待白方加入棋局' : '等待黑方落座';
      sub = isLocal ? '准备开始' : '把邀请链接发给朋友，对方入座后自动开局';
    } else if (s.status === 'playing') {
      hintStone.classList.add(s.turn === 1 ? 'black-stone' : 'white-stone');
      const turnName = s.turn === 1 ? '黑棋' : '白棋';
      const mineTurn = isLocal || myColor === s.turn;
      title = isLocal ? `轮到${turnName}落子` : (!seated ? `轮到${turnName}落子 · 旁观中` : (mineTurn ? '轮到你了，请落子' : `对方（${turnName}）思考中`));
      sub = isLocal ? '双方轮流点击棋盘交叉点' : (!seated ? '双方落子后会实时同步到你的棋盘' : (mineTurn ? '点击棋盘上的交叉点即可落子' : '对方落子后会实时同步到你的棋盘'));
    } else if (s.status === 'won') {
      hintStone.classList.add(s.winner === 1 ? 'black-stone' : 'white-stone');
      title = `${s.winner === 1 ? '黑棋' : '白棋'}五子连珠获胜`;
      sub = isLocal ? '点击「重新开始」再来一局' : '点击「重新开始」与对方协商再来一局';
    } else if (s.status === 'draw') {
      hintStone.classList.add('neutral-stone');
      title = '本局握手言和';
      sub = '势均力敌，再来一局分高下吧';
    }
    $('turnHintTitle').textContent = title;
    $('turnHintSub').textContent = sub;
    $('emptyMovesHint').textContent = s.status === 'waiting' ? '好友入座后棋局自动开始' : '双方落子后，棋谱会实时记录在这里';

    // 操作按钮
    const pendingKind = ['undo', 'restart', 'draw'].find((k) => s.requests && s.requests[k] && s.requests[k].mine);
    $('undoBtn').hidden = !seated;
    $('drawBtn').hidden = !seated;
    $('restartBtn').hidden = !seated;
    $('undoBtn').disabled = !seated || s.moves.length === 0 || (s.status !== 'playing' && s.status !== 'won');
    $('undoBtn').textContent = s.requests && s.requests.undo && s.requests.undo.mine ? '取消悔棋' : (isLocal ? '悔棋' : '悔棋');
    $('drawBtn').disabled = !seated || s.status !== 'playing' || !!pendingKind;
    $('restartBtn').disabled = !seated;
    $('restartBtn').textContent = s.requests && s.requests.restart && s.requests.restart.mine ? '取消重开' : '重新开始';
    void pendingKind;

    renderRequestBanner();
    renderResultOverlay();
    renderMoves();
    renderChat();

    $('soundOnIcon').hidden = !app.soundOn;
    $('soundOffIcon').hidden = app.soundOn;
  }

  function renderRequestBanner() {
    const s = app.state;
    const banner = $('requestBanner');
    const kinds = [['undo', '悔棋'], ['restart', '重新开始'], ['draw', '和棋']];
    let active = null;
    for (const [key, label] of kinds) {
      if (s.requests && s.requests[key]) { active = { key, label, ...s.requests[key] }; break; }
    }
    if (!active || app.mode === 'local') { banner.hidden = true; return; }
    banner.hidden = false;
    if (active.mine) {
      $('requestTitle').textContent = `已向对手发出「${active.label}」请求`;
      $('requestDesc').textContent = '对方同意后立即生效';
      $('requestRespondBtns').hidden = true;
      $('cancelRequestBtn').hidden = false;
      banner.dataset.kind = active.key;
      banner.dataset.mode = 'mine';
    } else {
      $('requestTitle').textContent = `${active.byName} 请求「${active.label}」`;
      $('requestDesc').textContent = active.key === 'undo' ? '同意后撤回上一手棋' : active.key === 'draw' ? '同意后本局以和棋结束' : '同意后清空棋盘开始新一局';
      $('requestRespondBtns').hidden = false;
      $('cancelRequestBtn').hidden = true;
      banner.dataset.kind = active.key;
      banner.dataset.mode = 'respond';
    }
  }

  function renderResultOverlay() {
    const s = app.state;
    const isEnd = s.status === 'won' || s.status === 'draw';
    const key = resultKeyOf(s);
    const show = isEnd && app.resultDismissedKey !== key;
    $('resultOverlay').hidden = !show;
    if (!show) return;
    const seated = s.you && (s.you.role === 'black' || s.you.role === 'white');
    if (s.status === 'draw') {
      $('resultBadge').textContent = '势均力敌';
      $('resultTitle').textContent = '握手言和';
      $('resultDesc').textContent = `双方鏖战 ${s.moves.length} 手，不分高下`;
    } else {
      const winnerRole = s.winner === 1 ? 'black' : 'white';
      const name = s.players[winnerRole] ? s.players[winnerRole].name : (s.winner === 1 ? '黑棋' : '白棋');
      const iWon = app.mode === 'online' && s.you.role === winnerRole;
      $('resultBadge').textContent = iWon ? '恭喜获胜' : `第 ${s.round} 局结束`;
      $('resultTitle').textContent = iWon ? '你赢了！' : `${s.winner === 1 ? '黑棋' : '白棋'}获胜`;
      $('resultDesc').textContent = `${name} 五子连珠，共落子 ${s.moves.length} 手`;
    }
    $('resultRematchBtn').disabled = app.mode === 'online' && !seated;
  }

  function renderMoves() {
    const s = app.state;
    $('movesTabCount').textContent = s.moves.length;
    $('emptyMoves').hidden = s.moves.length > 0;
    const list = $('moveList');
    list.hidden = s.moves.length === 0;
    list.textContent = '';
    // 倒序展示最新一手在最前，方便复盘当前局面
    for (let i = s.moves.length - 1; i >= 0; i--) {
      const m = s.moves[i];
      const item = document.createElement('div');
      item.className = 'move-item' + (i === s.moves.length - 1 ? ' latest' : '');
      const stone = document.createElement('span');
      stone.className = `mini-stone ${m.color === 1 ? 'b' : 'w'}`;
      const label = document.createElement('span');
      label.textContent = Core.coordLabel(m.r, m.c);
      const idx = document.createElement('span');
      idx.className = 'move-idx';
      idx.textContent = `#${i + 1}`;
      item.append(stone, label, idx);
      list.appendChild(item);
    }
  }

  function renderChat() {
    $('chatUnreadBadge').hidden = app.chatUnread === 0;
    $('chatUnreadBadge').textContent = app.chatUnread > 99 ? '99+' : String(app.chatUnread);
    const box = $('chatMessages');
    const s = app.state;
    const prevScrollBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    const prevCount = Number(box.dataset.count || 0);
    box.textContent = '';
    for (const m of s.chat) {
      const row = document.createElement('div');
      const mine = m.role !== 'system' && s.you && m.role === s.you.role && app.mode !== 'local';
      row.className = 'chat-msg' + (m.role === 'system' ? ' system' : mine ? ' mine' : '');
      if (m.role !== 'system') {
        const meta = document.createElement('div');
        meta.className = 'chat-msg-meta';
        meta.textContent = m.role === 'spectator' ? `${m.name} · 旁观` : m.name;
        row.appendChild(meta);
      }
      const bubble = document.createElement('div');
      bubble.className = 'chat-msg-bubble';
      bubble.textContent = m.text;
      row.appendChild(bubble);
      box.appendChild(row);
    }
    box.dataset.count = String(s.chat.length);
    if (app.activeTab === 'chat' || s.chat.length > prevCount) {
      if (app.activeTab === 'chat') box.scrollTop = box.scrollHeight;
      else if (prevScrollBottom) box.scrollTop = box.scrollHeight;
    }
  }

  function switchTab(tab) {
    app.activeTab = tab;
    const moves = tab === 'moves';
    $('movesTab').classList.toggle('active', moves);
    $('movesTab').setAttribute('aria-selected', String(moves));
    $('chatTab').classList.toggle('active', !moves);
    $('chatTab').setAttribute('aria-selected', String(!moves));
    $('movesPanel').hidden = !moves;
    $('chatPanel').hidden = moves;
    if (!moves) {
      app.chatUnread = 0;
      renderChat();
      $('chatMessages').scrollTop = $('chatMessages').scrollHeight;
    }
  }

  // ---------------- 棋盘绘制 ----------------
  function setupCanvasHiDPI(canvas, cssSize) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const px = Math.round(cssSize * dpr);
    if (canvas.width !== px || canvas.height !== px) {
      canvas.width = px;
      canvas.height = px;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  function geometry(size) {
    const pad = size * 0.066;
    const step = (size - pad * 2) / 14;
    return { pad, step };
  }

  function drawWoodAndGrid(ctx, size) {
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, '#dfb173');
    grad.addColorStop(0.5, '#d6a564');
    grad.addColorStop(1, '#cb9959');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // 细腻木纹（确定性，不闪烁）
    ctx.save();
    ctx.lineWidth = 1;
    for (let i = 0; i < 46; i++) {
      const y = (i / 46) * size;
      ctx.strokeStyle = i % 3 === 0 ? 'rgba(110, 67, 22, 0.045)' : 'rgba(255, 240, 210, 0.045)';
      ctx.beginPath();
      ctx.moveTo(0, y);
      for (let x = 0; x <= size; x += 40) {
        ctx.lineTo(x, y + Math.sin(x * 0.011 + i * 1.7) * 3.2);
      }
      ctx.stroke();
    }
    ctx.restore();

    const { pad, step } = geometry(size);
    const gridEnd = pad + step * 14;
    ctx.strokeStyle = 'rgba(66, 39, 14, 0.8)';
    ctx.lineWidth = Math.max(1, size * 0.0021);
    ctx.beginPath();
    for (let i = 0; i < 15; i++) {
      const p = pad + i * step;
      ctx.moveTo(p, pad); ctx.lineTo(p, gridEnd);
      ctx.moveTo(pad, p); ctx.lineTo(gridEnd, p);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(66, 39, 14, 0.45)';
    ctx.lineWidth = Math.max(1, size * 0.003);
    ctx.strokeRect(pad, pad, gridEnd - pad, gridEnd - pad);

    // 星位
    const stars = [[3, 3], [3, 11], [7, 7], [11, 3], [11, 11]];
    ctx.fillStyle = 'rgba(58, 33, 11, 0.85)';
    for (const [r, c] of stars) {
      ctx.beginPath();
      ctx.arc(pad + c * step, pad + r * step, Math.max(2.5, step * 0.095), 0, Math.PI * 2);
      ctx.fill();
    }

    // 坐标字母与数字
    ctx.fillStyle = 'rgba(70, 42, 16, 0.56)';
    ctx.font = `600 ${Math.max(8, size * 0.018)}px "SF Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 15; i++) {
      const p = pad + i * step;
      ctx.fillText(Core.LETTERS[i], p, size - pad * 0.44);
      ctx.fillText(String(i + 1), pad * 0.42, p);
    }
  }

  function drawStone(ctx, x, y, radius, color, alpha = 1, scale = 1) {
    ctx.save();
    ctx.globalAlpha = alpha;
    const r = radius * scale;
    ctx.translate(x, y);
    ctx.shadowColor = 'rgba(38, 23, 8, 0.38)';
    ctx.shadowBlur = r * 0.36;
    ctx.shadowOffsetX = r * 0.1;
    ctx.shadowOffsetY = r * 0.18;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    const g = ctx.createRadialGradient(-r * 0.36, -r * 0.38, r * 0.08, 0, 0, r * 1.1);
    if (color === 1) {
      g.addColorStop(0, '#646861');
      g.addColorStop(0.28, '#2b2d2a');
      g.addColorStop(0.85, '#111210');
      g.addColorStop(1, '#090a09');
    } else {
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.45, '#f8f5ee');
      g.addColorStop(0.88, '#ded8cb');
      g.addColorStop(1, '#c8c1b3');
    }
    ctx.fillStyle = g;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = color === 1 ? 'rgba(255,255,255,0.07)' : 'rgba(120,105,80,0.22)';
    ctx.lineWidth = Math.max(0.7, r * 0.035);
    ctx.stroke();
    ctx.restore();
  }

  function renderBoard(canvas, board, opts = {}) {
    const rect = canvas.getBoundingClientRect();
    const size = rect.width || 500;
    if (!size) return;
    const ctx = setupCanvasHiDPI(canvas, size);
    drawWoodAndGrid(ctx, size);
    const { pad, step } = geometry(size);
    const radius = step * 0.455;

    // 胜利连线底层高亮
    if (opts.winLine && opts.winLine.length) {
      ctx.save();
      const first = opts.winLine[0];
      const last = opts.winLine[opts.winLine.length - 1];
      ctx.strokeStyle = 'rgba(196, 71, 52, 0.28)';
      ctx.lineWidth = radius * 1.55;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(pad + first[1] * step, pad + first[0] * step);
      ctx.lineTo(pad + last[1] * step, pad + last[0] * step);
      ctx.stroke();
      ctx.restore();
    }

    let lastIdx = -1;
    if (opts.moves && opts.moves.length) {
      const m = opts.moves[opts.moves.length - 1];
      lastIdx = m.r * Core.SIZE + m.c;
    }

    for (let r = 0; r < Core.SIZE; r++) {
      for (let c = 0; c < Core.SIZE; c++) {
        const color = board[r * Core.SIZE + c];
        if (!color) continue;
        const idx = r * Core.SIZE + c;
        let scale = 1;
        if (idx === lastIdx && opts.animKey && opts.animStart) {
          const t = Math.min(1, (performance.now() - opts.animStart) / 170);
          if (t < 1) {
            const ease = 1 - Math.pow(1 - t, 3);
            scale = 0.72 + 0.28 * ease;
          }
        }
        drawStone(ctx, pad + c * step, pad + r * step, radius, color, 1, scale);
      }
    }

    // 最后一手标记
    if (lastIdx >= 0) {
      const lr = Math.floor(lastIdx / Core.SIZE);
      const lc = lastIdx % Core.SIZE;
      const x = pad + lc * step;
      const y = pad + lr * step;
      ctx.save();
      ctx.strokeStyle = '#c44734';
      ctx.lineWidth = Math.max(1.6, radius * 0.13);
      ctx.beginPath();
      ctx.arc(x, y, radius * 0.27, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 胜利棋子红圈
    if (opts.winLine && opts.winLine.length) {
      ctx.save();
      ctx.strokeStyle = '#c44734';
      ctx.lineWidth = Math.max(1.8, radius * 0.12);
      for (const [r, c] of opts.winLine) {
        ctx.beginPath();
        ctx.arc(pad + c * step, pad + r * step, radius * 0.72, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 悬停预览（幽灵棋子）
    if (opts.hover && opts.showGhost) {
      const { r, c } = opts.hover;
      if (Core.inBounds(r, c) && board[r * Core.SIZE + c] === 0) {
        drawStone(ctx, pad + c * step, pad + r * step, radius, opts.ghostColor || 1, 0.38, 1);
        ctx.save();
        ctx.strokeStyle = 'rgba(196, 71, 52, 0.75)';
        ctx.lineWidth = 1.4;
        ctx.strokeRect(pad + c * step - radius * 1.18, pad + r * step - radius * 1.18, radius * 2.36, radius * 2.36);
        ctx.restore();
      }
    }

    // 键盘光标
    if (opts.keyboardActive && opts.cursor) {
      const { r, c } = opts.cursor;
      ctx.save();
      ctx.strokeStyle = '#c44734';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      const d = radius * 1.2;
      ctx.strokeRect(pad + c * step - d, pad + r * step - d, d * 2, d * 2);
      ctx.restore();
    }
  }

  function resizeBoardCanvas() {
    const canvas = $('boardCanvas');
    const rect = canvas.parentElement.getBoundingClientRect();
    if (rect.width > 0) setupCanvasHiDPI(canvas, rect.width);
  }

  function drawBoard() {
    const s = app.state;
    if (!s || $('gameView').hidden) return;
    const myColor = s.you && s.you.role === 'black' ? 1 : s.you && s.you.role === 'white' ? 2 : 0;
    const canPlace = s.status === 'playing' && (app.mode === 'local' || (myColor !== 0 && s.turn === myColor));
    const hover = app.hover && (!app.hover.fromTouch) ? { r: app.hover.r, c: app.hover.c } : null;
    renderBoard($('boardCanvas'), s.board, {
      moves: s.moves,
      winLine: s.winLine,
      hover,
      showGhost: canPlace,
      ghostColor: app.mode === 'local' ? s.turn : myColor,
      keyboardActive: app.keyboardActive,
      cursor: app.cursor,
      animKey: app.lastAnim ? app.lastAnim.key : null,
      animStart: app.lastAnim ? app.lastAnim.start : 0,
    });
    if (app.lastAnim && performance.now() - app.lastAnim.start < 190) {
      requestAnimationFrame(drawBoard);
    }
  }

  function eventToCell(ev) {
    const canvas = $('boardCanvas');
    const rect = canvas.getBoundingClientRect();
    const x = ((ev.clientX - rect.left) / rect.width) * (rect.width || 500);
    const { pad, step } = geometry(rect.width);
    const c = Math.round((x - pad) / step);
    const y = ((ev.clientY - rect.top) / rect.width) * (rect.height || rect.width);
    const r = Math.round((y - pad) / step);
    if (!Core.inBounds(r, c)) return null;
    const px = pad + c * step;
    const py = pad + r * step;
    if (Math.abs(x - px) > step * 0.52 || Math.abs(y - py) > step * 0.52) return null;
    return { r, c };
  }

  function tryPlaceAt(r, c) {
    ensureAudio();
    app.keyboardActive = false;
    sendAction('move', { r, c });
  }

  // ---------------- 首页装饰棋盘 ----------------
  const PREVIEW_SEQUENCE = [
    [7, 7, 1], [7, 8, 2], [8, 7, 1], [6, 8, 2], [9, 7, 1], [5, 8, 2],
    [8, 8, 1], [8, 6, 2], [9, 9, 1], [10, 10, 2], [6, 6, 1], [6, 7, 2],
    [7, 6, 1], [10, 8, 2], [5, 5, 1], [11, 11, 2], [7, 9, 1], [4, 4, 2],
  ];
  let previewStep = 11;
  let previewTimer = null;

  function drawPreview() {
    const canvas = $('previewCanvas');
    if (!canvas || $('homeView').hidden) return;
    const rect = canvas.getBoundingClientRect();
    const size = rect.width || 500;
    const board = Core.createBoard();
    for (let i = 0; i < previewStep; i++) {
      const [r, c, color] = PREVIEW_SEQUENCE[i];
      board[r * Core.SIZE + c] = color;
    }
    const last = PREVIEW_SEQUENCE[previewStep - 1];
    const fakeMoves = last ? [{ r: last[0], c: last[1], color: last[2] }] : [];
    renderBoard(canvas, board, { moves: fakeMoves });
  }

  // ---------------- 事件绑定与启动 ----------------
  function bindEvents() {
    $('createRoomBtn').addEventListener('click', createOnlineRoom);
    $('joinForm').addEventListener('submit', (e) => {
      e.preventDefault();
      joinOnlineRoom($('roomCodeInput').value);
    });
    $('homeLocalBtn').addEventListener('click', startLocalGame);
    $('navLocalBtn').addEventListener('click', startLocalGame);
    $('nameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') createOnlineRoom(); });

    document.querySelectorAll('[data-open-rules]').forEach((b) => b.addEventListener('click', () => { $('rulesModal').hidden = false; }));
    $('closeRulesBtn').addEventListener('click', () => { $('rulesModal').hidden = true; });
    $('rulesOkBtn').addEventListener('click', () => { $('rulesModal').hidden = true; });
    $('rulesModal').addEventListener('click', (e) => { if (e.target === $('rulesModal')) $('rulesModal').hidden = true; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('rulesModal').hidden = true; });

    $('brandHomeBtn').addEventListener('click', leaveToHome);
    $('leaveRoomBtn').addEventListener('click', leaveToHome);

    $('soundBtn').addEventListener('click', () => {
      app.soundOn = !app.soundOn;
      localStorage.setItem('yijian.sound', app.soundOn ? '1' : '0');
      if (app.soundOn) playNotifySound();
      renderAll();
    });

    $('movesTab').addEventListener('click', () => switchTab('moves'));
    $('chatTab').addEventListener('click', () => switchTab('chat'));

    const doCopyCode = async () => {
      if (await copyText(app.code)) toast(`房间号 ${app.code} 已复制`);
    };
    $('copyCodeInlineBtn').addEventListener('click', doCopyCode);
    $('copyLinkBtn').addEventListener('click', async () => {
      const text = `来和我下一盘五子棋！点击链接直接加入房间 ${app.code}：\n${inviteUrl()}`;
      if (await copyText(text)) toast('邀请文案和链接已复制，直接粘贴发给朋友吧');
      else toast('复制失败，请手动复制浏览器地址栏链接', true);
    });
    $('copyLanBtn').addEventListener('click', async () => {
      const url = `${app.config.lanUrl}/?room=${app.code}`;
      if (await copyText(url)) toast('局域网邀请链接已复制（仅限同一 Wi-Fi 下使用）');
    });
    $('shareBtn').addEventListener('click', async () => {
      if (navigator.share) {
        try { await navigator.share({ title: '弈间五子棋', text: `来和我下五子棋！房间号 ${app.code}`, url: inviteUrl() }); } catch (_) {}
      } else {
        if (await copyText(inviteUrl())) toast('当前浏览器不支持系统分享，已为你复制链接');
      }
    });

    $('undoBtn').addEventListener('click', async () => {
      if (app.mode === 'online' && app.state.requests.undo && app.state.requests.undo.mine) {
        sendAction('cancel_request', { kind: 'undo' });
        toast('已取消悔棋请求');
        return;
      }
      sendAction('undo_request');
      if (app.mode === 'online') toast('悔棋请求已发出，等待对方同意');
    });
    $('restartBtn').addEventListener('click', () => {
      if (app.mode === 'online' && app.state.requests.restart && app.state.requests.restart.mine) {
        sendAction('cancel_request', { kind: 'restart' });
        return;
      }
      sendAction('restart_request');
      if (app.mode === 'online') toast('已发出重新开始请求');
    });
    $('drawBtn').addEventListener('click', () => {
      sendAction('draw_request');
      if (app.mode === 'online') toast('求和请求已发出，等待对方同意');
    });
    $('leaveSeatBtn').addEventListener('click', () => {
      sendAction('leave_seat');
      toast('你已离开座位，转为旁观');
    });
    $('claimBlackBtn').addEventListener('click', () => sendAction('claim', { role: 'black' }));
    $('claimWhiteBtn').addEventListener('click', () => sendAction('claim', { role: 'white' }));

    $('cancelRequestBtn').addEventListener('click', () => {
      const kind = $('requestBanner').dataset.kind;
      if (kind) sendAction('cancel_request', { kind });
    });
    $('acceptRequestBtn').addEventListener('click', () => {
      const kind = $('requestBanner').dataset.kind;
      if (kind) sendAction(`${kind}_respond`, { accept: true });
    });
    $('rejectRequestBtn').addEventListener('click', () => {
      const kind = $('requestBanner').dataset.kind;
      if (kind) sendAction(`${kind}_respond`, { accept: false });
    });

    $('resultDismissBtn').addEventListener('click', () => {
      app.resultDismissedKey = resultKeyOf(app.state);
      renderResultOverlay();
    });
    $('resultRematchBtn').addEventListener('click', () => {
      $('resultOverlay').hidden = true;
      $('restartBtn').click();
    });

    $('chatForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const text = $('chatInput').value.trim();
      if (!text) return;
      sendAction('chat', { text });
      if (app.mode === 'online') $('chatInput').value = '';
    });
    document.querySelectorAll('[data-phrase]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const text = btn.dataset.phrase;
        sendAction('chat', { text });
      });
    });

    // 棋盘交互
    const canvas = $('boardCanvas');
    canvas.addEventListener('pointermove', (ev) => {
      const cell = eventToCell(ev);
      app.hover = cell ? { ...cell, fromTouch: ev.pointerType === 'touch' } : null;
      drawBoard();
    });
    canvas.addEventListener('pointerleave', () => { app.hover = null; drawBoard(); });
    canvas.addEventListener('click', (ev) => {
      const cell = eventToCell(ev);
      if (cell) tryPlaceAt(cell.r, cell.c);
    });
    canvas.addEventListener('keydown', (e) => {
      const keys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', ' '];
      if (!keys.includes(e.key)) return;
      e.preventDefault();
      app.keyboardActive = true;
      if (e.key === 'ArrowUp') app.cursor.r = Math.max(0, app.cursor.r - 1);
      if (e.key === 'ArrowDown') app.cursor.r = Math.min(14, app.cursor.r + 1);
      if (e.key === 'ArrowLeft') app.cursor.c = Math.max(0, app.cursor.c - 1);
      if (e.key === 'ArrowRight') app.cursor.c = Math.min(14, app.cursor.c + 1);
      if (e.key === 'Enter' || e.key === ' ') tryPlaceAt(app.cursor.r, app.cursor.c);
      drawBoard();
    });

    window.addEventListener('resize', () => { drawPreview(); resizeBoardCanvas(); drawBoard(); });
    document.addEventListener('visibilitychange', async () => {
      if (!document.hidden && app.mode === 'online' && app.token) {
        try {
          const data = await api(`api/rooms/${app.code}/state?token=${encodeURIComponent(app.token)}`);
          app.connected = true;
          applyState(data.state);
        } catch (_) {}
      }
    });

    if (window.ResizeObserver) {
      const ro = new ResizeObserver(() => { drawBoard(); drawPreview(); });
      ro.observe($('boardCanvas').parentElement);
      ro.observe($('previewCanvas'));
    }
  }

  async function boot() {
    bindEvents();
    $('nameInput').value = getSavedName();

    // 邀请参数同步预填，确保用户立刻点击「加入」也能拿到正确房间号
    const params = new URLSearchParams(location.search);
    const codeFromUrl = Core.parseRoomCode(params.get('room') || '');
    let autoJoinPromise = null;
    if (codeFromUrl) {
      $('roomCodeInput').value = codeFromUrl;
      $('inviteBanner').hidden = false;
      $('inviteCodeText').textContent = codeFromUrl;
      const saved = getSession(codeFromUrl);
      if (saved && saved.token) autoJoinPromise = joinOnlineRoom(codeFromUrl, true);
    }

    try {
      app.config = await api('api/config');
      if (!app.config.publicUrl && !isLocalHost()) app.config.publicUrl = location.origin;
      if (app.state && app.mode === 'online') renderAll();
    } catch (_) {}

    if (autoJoinPromise) {
      const ok = await autoJoinPromise;
      if (!ok) {
        $('roomCodeInput').value = codeFromUrl;
        $('inviteBanner').hidden = false;
        $('inviteCodeText').textContent = codeFromUrl;
      }
    }

    drawPreview();
    previewTimer = setInterval(() => {
      if ($('homeView').hidden) return;
      previewStep = previewStep >= PREVIEW_SEQUENCE.length ? 6 : previewStep + 1;
      drawPreview();
    }, 1500);
    void previewTimer;
  }

  boot();
})();
