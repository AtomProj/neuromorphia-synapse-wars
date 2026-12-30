// ============================================================================
// NEUROMORPHIA: NEURONS (Нейронс) — UI Controller, Email/MAX Auth & Online Lobby
// ============================================================================

function initUI(game) {
  const $ = (id) => document.getElementById(id);

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const lobbyScreen = $('lobby-screen');
  const gameHud = $('game-hud');
  const arsenalDrawer = $('arsenal-drawer');
  const settingsDialog = $('settings-dialog');
  const pauseDialog = $('pause-dialog');
  const victoryDialog = $('victory-dialog');
  const controlsDialog = $('controls-dialog');
  const onlineDialog = $('online-dialog');
  const profileDialog = $('profile-dialog');
  const authDialog = $('auth-dialog');

  const allModals = [settingsDialog, pauseDialog, victoryDialog, controlsDialog, onlineDialog, profileDialog, authDialog];
  const openTimestamps = new WeakMap();

  function isModalOpen(el) {
    return el && !el.hidden;
  }

  function anyModalOpen() {
    return allModals.some((m) => isModalOpen(m));
  }

  function openModal(el) {
    if (!el) return;
    openTimestamps.set(el, performance.now());
    el.hidden = false;
  }

  let maxPollTimer = null;
  function stopMaxPolling() {
    if (maxPollTimer) {
      clearInterval(maxPollTimer);
      maxPollTimer = null;
    }
  }

  function closeModal(el) {
    if (!el || el.hidden) return;
    el.hidden = true;
    if (el === authDialog) {
      stopMaxPolling();
    }
    if (el === onlineDialog && !game.isOnline) {
      stopLobbyRoomsSub();
    }
    if (!game.inLobby && !anyModalOpen()) {
      game.paused = false;
    }
  }

  for (const el of [settingsDialog, controlsDialog, pauseDialog, onlineDialog, profileDialog, authDialog]) {
    el.addEventListener('click', (e) => {
      if (e.target !== el) return;
      const openedAt = openTimestamps.get(el) || 0;
      if (performance.now() - openedAt > 200) {
        closeModal(el);
      }
    });
  }

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      closeModal(btn.closest('.modal-overlay'));
    });
  });

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (btn && !btn.closest('.modal-overlay') && !btn.closest('#lobby-screen')) {
      btn.blur();
    }
  });

  if (!CSS.supports('accent-color', 'auto')) {
    for (const range of document.querySelectorAll('input[type="range"]')) {
      const syncVar = () => {
        const min = parseFloat(range.min || '0');
        const max = parseFloat(range.max || '100');
        const pct = ((parseFloat(range.value) - min) / (max - min)) * 100;
        range.style.setProperty('--progress', `${pct}%`);
      };
      syncVar();
      range.addEventListener('input', syncVar);
    }
  }

  // ---- LOBBY QUICK SELECTORS ----
  function renderLobbyQuickOptions() {
    const s = game.settings;
    document.querySelectorAll('[data-quick-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.quickMode === s.mode);
    });
    document.querySelectorAll('[data-quick-diff]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.quickDiff === s.botDifficulty);
    });
    document.querySelectorAll('[data-quick-map]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.quickMap === s.mapType);
    });
    const diffLabel = (BOT_DIFFICULTIES[s.botDifficulty] || BOT_DIFFICULTIES.tactician).label;
    const mapObj = MAP_PRESETS.find((m) => m.id === s.mapType) || MAP_PRESETS[0];
    const teamText =
      s.mode === 'hotseat'
        ? '2 игрока (Хот-сит)'
        : s.mode === 'mixed'
          ? `2 игрока + ${Math.max(1, s.botTeams - 1)} бот(а)`
          : `Вы vs ${s.botTeams} ${s.botTeams === 1 ? 'бот-команда' : 'бот-команды'} (${diffLabel})`;
    const timerTxt = Number(s.turnTime) === 0 ? '∞' : `${s.turnTime}с`;
    $('lobby-summary').textContent = `${teamText} · ${s.neuronsPerTeam} нейрона · ${s.startingHp} HP · ход ${timerTxt} · ${mapObj.name}`;
  }

  document.querySelectorAll('[data-quick-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      game.settings.mode = btn.dataset.quickMode;
      saveSettings(game.settings);
      renderLobbyQuickOptions();
      syncSettingsForm();
    });
  });
  document.querySelectorAll('[data-quick-diff]').forEach((btn) => {
    btn.addEventListener('click', () => {
      game.settings.botDifficulty = btn.dataset.quickDiff;
      saveSettings(game.settings);
      renderLobbyQuickOptions();
      syncSettingsForm();
    });
  });
  document.querySelectorAll('[data-quick-map]').forEach((btn) => {
    btn.addEventListener('click', () => {
      game.settings.mapType = btn.dataset.quickMap;
      saveSettings(game.settings);
      renderLobbyQuickOptions();
      syncSettingsForm();
    });
  });

  $('btn-play-now').addEventListener('click', () => {
    game.audio.ensureContext();
    game.startNewMatch();
  });
  $('btn-start-training').addEventListener('click', () => {
    game.audio.ensureContext();
    game.startTrainingMode();
  });
  $('btn-lobby-settings').addEventListener('click', (e) => {
    e.stopPropagation();
    openSettings('match');
  });
  $('btn-lobby-controls').addEventListener('click', (e) => {
    e.stopPropagation();
    openModal(controlsDialog);
  });

  // ---- AUTH STRIP, EMAIL / MAX MODAL & ONLINE ROOMS CONTROLLER ----
  let lobbyRoomsUnsub = null;
  let waitingRoom = null;
  let authEmailMode = 'login'; // 'login' | 'register' | 'otp'
  let activeMaxChallenge = null;

  function stopLobbyRoomsSub() {
    if (lobbyRoomsUnsub) {
      lobbyRoomsUnsub();
      lobbyRoomsUnsub = null;
    }
  }

  function setAuthMsg(el, text, isError = false) {
    if (!el) return;
    if (!text) {
      el.hidden = true;
      el.textContent = '';
      el.classList.remove('error');
      return;
    }
    el.hidden = false;
    el.textContent = text;
    el.classList.toggle('error', isError);
  }

  function switchAuthTab(tabName) {
    document.querySelectorAll('.atab-btn').forEach((b) => {
      const act = b.dataset.atab === tabName;
      b.classList.toggle('active', act);
      b.setAttribute('aria-selected', String(act));
    });
    document.querySelectorAll('.auth-pane').forEach((p) => {
      p.hidden = p.dataset.apane !== tabName;
    });
    setAuthMsg($('auth-email-msg'), '');
    setAuthMsg($('auth-max-msg'), '');
    if (tabName === 'max') {
      syncMaxTabStatus();
    } else {
      stopMaxPolling();
    }
  }

  function setEmailSubMode(mode) {
    authEmailMode = mode;
    document.querySelectorAll('[data-email-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.emailMode === mode);
    });
    $('auth-email-pwd-form').hidden = mode === 'otp';
    $('auth-email-otp-form').hidden = mode !== 'otp';
    $('auth-nick-field').hidden = mode !== 'register';
    $('btn-auth-email-submit').textContent = mode === 'register' ? '✨ Создать аккаунт' : '🔓 Войти';
    setAuthMsg($('auth-email-msg'), '');
  }

  function syncMaxTabStatus() {
    const cfg = window.CloudSync?.getAuthConfig?.();
    const maxReady = Boolean(cfg?.providers?.maxBot);
    $('max-unconfigured-note').hidden = maxReady;
    $('btn-max-start').hidden = !maxReady;
    if (!maxReady) {
      $('max-challenge-box').hidden = true;
    }
  }

  function openAuthModal(defaultTab = 'email') {
    stopMaxPolling();
    activeMaxChallenge = null;
    $('max-challenge-box').hidden = true;
    setEmailSubMode('login');
    switchAuthTab(defaultTab);
    openModal(authDialog);
    if (defaultTab === 'max') {
      const cfg = window.CloudSync?.getAuthConfig?.();
      if (cfg?.providers?.maxBot) {
        triggerMaxChallengeStart();
      }
    }
  }

  function onSuccessfulSignIn() {
    stopMaxPolling();
    closeModal(authDialog);
    const pending = window.CloudSync?.getPendingInviteCode?.();
    if (pending) {
      openOnlineModal();
      tryJoinCode(pending);
    } else if (isModalOpen(onlineDialog)) {
      refreshOnlineModalView();
    }
  }

  document.querySelectorAll('.atab-btn').forEach((b) => {
    b.addEventListener('click', () => switchAuthTab(b.dataset.atab));
  });
  document.querySelectorAll('[data-email-mode]').forEach((b) => {
    b.addEventListener('click', () => setEmailSubMode(b.dataset.emailMode));
  });

  $('btn-open-auth-email').addEventListener('click', (e) => {
    e.stopPropagation();
    openAuthModal('email');
  });
  $('btn-open-auth-max').addEventListener('click', (e) => {
    e.stopPropagation();
    openAuthModal('max');
  });
  $('btn-online-auth-email').addEventListener('click', (e) => {
    e.stopPropagation();
    openAuthModal('email');
  });
  $('btn-online-auth-max').addEventListener('click', (e) => {
    e.stopPropagation();
    openAuthModal('max');
  });

  $('auth-email-pwd-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!window.CloudSync) return;
    const msgEl = $('auth-email-msg');
    const submitBtn = $('btn-auth-email-submit');
    const email = $('auth-email-input').value.trim();
    const password = $('auth-pwd-input').value;
    const displayName = $('auth-nick-input').value.trim();
    setAuthMsg(msgEl, '');
    submitBtn.disabled = true;
    try {
      if (authEmailMode === 'register') {
        await window.CloudSync.registerEmail({ email, password, displayName });
      } else {
        await window.CloudSync.loginEmail({ email, password });
      }
      $('auth-pwd-input').value = '';
      onSuccessfulSignIn();
    } catch (err) {
      setAuthMsg(msgEl, err.message || 'Не удалось выполнить вход.', true);
    } finally {
      submitBtn.disabled = false;
    }
  });

  $('btn-send-otp').addEventListener('click', async () => {
    if (!window.CloudSync) return;
    const msgEl = $('auth-email-msg');
    const email = $('auth-otp-email').value.trim();
    const btn = $('btn-send-otp');
    setAuthMsg(msgEl, '');
    btn.disabled = true;
    try {
      await window.CloudSync.sendEmailCode(email);
      $('auth-otp-verify-block').hidden = false;
      setAuthMsg(msgEl, 'Код отправлен на почту! Проверьте «Входящие» и «Спам» (действует 10 мин).', false);
    } catch (err) {
      setAuthMsg(msgEl, err.message || 'Не удалось отправить код.', true);
    } finally {
      btn.disabled = false;
    }
  });

  $('auth-email-otp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!window.CloudSync) return;
    const msgEl = $('auth-email-msg');
    const btn = $('btn-verify-otp');
    const email = $('auth-otp-email').value.trim();
    const code = $('auth-otp-code').value.trim();
    const displayName = $('auth-otp-nick').value.trim();
    setAuthMsg(msgEl, '');
    btn.disabled = true;
    try {
      await window.CloudSync.verifyEmailCode({ email, code, displayName });
      $('auth-otp-code').value = '';
      onSuccessfulSignIn();
    } catch (err) {
      setAuthMsg(msgEl, err.message || 'Неверный код.', true);
    } finally {
      btn.disabled = false;
    }
  });

  async function triggerMaxChallengeStart() {
    if (!window.CloudSync) return;
    const msgEl = $('auth-max-msg');
    const btn = $('btn-max-start');
    setAuthMsg(msgEl, '');
    stopMaxPolling();
    btn.disabled = true;
    try {
      const ch = await window.CloudSync.startMaxLogin();
      activeMaxChallenge = ch;
      $('btn-max-deeplink').href = ch.deeplink;
      $('max-short-code').textContent = ch.shortCode;
      $('max-wait-status').textContent = '⏳ Ожидаем подтверждения в мессенджере MAX...';
      $('max-challenge-box').hidden = false;
      btn.textContent = '🔄 Обновить ссылку MAX';

      maxPollTimer = setInterval(async () => {
        if (!activeMaxChallenge || !isModalOpen(authDialog)) {
          stopMaxPolling();
          return;
        }
        try {
          const st = await window.CloudSync.pollMaxStatus(activeMaxChallenge.challengeId);
          if (st.status === 'authenticated') {
            $('max-wait-status').textContent = '✅ Вход через MAX подтверждён!';
            onSuccessfulSignIn();
          } else if (st.status === 'expired' || st.status === 'not_found') {
            stopMaxPolling();
            $('max-wait-status').textContent = '⌛ Ссылка устарела — нажмите «Обновить ссылку MAX».';
          }
        } catch {}
      }, 2000);
    } catch (err) {
      setAuthMsg(msgEl, err.message || 'MAX вход пока недоступен.', true);
    } finally {
      btn.disabled = false;
    }
  }

  $('btn-max-start').addEventListener('click', () => triggerMaxChallengeStart());
  $('btn-copy-max-code').addEventListener('click', async () => {
    const code = $('max-short-code').textContent;
    if (!code || code === '------') return;
    try {
      await navigator.clipboard.writeText(`/login ${code}`);
      $('btn-copy-max-code').textContent = '✓ Скопировано';
      setTimeout(() => {
        $('btn-copy-max-code').textContent = '📋 Код';
      }, 1800);
    } catch {}
  });

  function updateAccountStrip(state) {
    const { user, profile, serverAvailable } = state || {};
    const bar = $('lobby-account-bar');
    if (!window.CloudSync || serverAvailable === false) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;

    const outRow = $('acct-signed-out');
    const inRow = $('acct-signed-in');
    if (user) {
      outRow.hidden = true;
      inRow.hidden = false;
      $('acct-auth-error').hidden = true;
      const name = profile?.displayName || user.displayName || 'Игрок';
      const lvl = profile?.level || 1;
      const xp = profile?.xp || 0;
      const viaMax = Array.isArray(user.authProviders) && user.authProviders.includes('max');
      const badgeHtml = viaMax
        ? '<span class="provider-badge">MAX</span>'
        : user.email
          ? '<span class="provider-badge">✉️</span>'
          : '';
      $('acct-name').innerHTML = `${esc(name)}${badgeHtml}`;
      $('acct-lvl').textContent = `Уровень ${lvl} · ${xp} XP`;
      const avatar = $('acct-avatar');
      const photo = profile?.photoURL || user.photoURL || '';
      if (photo) {
        avatar.src = photo;
        avatar.hidden = false;
      } else {
        avatar.hidden = true;
      }
      if (isModalOpen(onlineDialog)) {
        refreshOnlineModalView();
      }
    } else {
      outRow.hidden = false;
      inRow.hidden = true;
      if (isModalOpen(onlineDialog)) {
        refreshOnlineModalView();
      }
    }
  }

  $('btn-signout').addEventListener('click', async () => {
    waitingRoom = null;
    stopLobbyRoomsSub();
    if (window.CloudSync) await window.CloudSync.signOut();
  });

  function setOnlineMsg(msg, isError = false) {
    const el = $('online-status-msg');
    if (!msg) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.textContent = msg;
    el.style.borderColor = isError ? 'rgba(251, 113, 101, 0.6)' : 'rgba(56, 217, 192, 0.4)';
    el.style.color = isError ? '#fca5a5' : 'var(--text)';
  }

  function renderRoomsList(rooms) {
    const list = $('online-rooms-list');
    if (!rooms || rooms.length === 0) {
      list.innerHTML = '<div class="empty-note">Нет открытых комнат — создайте первую!</div>';
      return;
    }
    list.innerHTML = rooms
      .map((r) => {
        const modeTxt = r.mode === 'coop' ? '🤝 Кооп' : '⚔️ PvP';
        const mapObj = MAP_PRESETS.find((m) => m.id === r.settings?.mapType);
        const tt = Number(r.settings?.turnTime) === 0 ? '∞' : `${r.settings?.turnTime || 35}с`;
        const hostName = r.seats?.[0]?.displayName || 'Хост';
        return `<div class="room-row">
          <div class="room-meta">
            <strong>${modeTxt} · ${esc(hostName)} <span style="opacity:.7">(${esc(r.code)})</span></strong>
            <span class="room-sub">${esc(mapObj?.name || 'Кора')} · ${r.seats?.length || 1}/${r.maxPlayers} · ${r.settings?.startingHp || 100} HP · ход ${tt}</span>
          </div>
          <button type="button" class="btn btn-compact btn-primary" data-join-room-id="${esc(r.roomId)}">Войти</button>
        </div>`;
      })
      .join('');
    list.querySelectorAll('[data-join-room-id]').forEach((b) => {
      b.addEventListener('click', () => joinRoomByOpts({ roomId: b.dataset.joinRoomId }));
    });
  }

  function renderWaitingRoom(room) {
    if (!room) return;
    waitingRoom = room;
    $('online-lobby-view').hidden = true;
    $('online-waiting-view').hidden = false;
    $('wait-room-code').textContent = room.code || '------';

    const modeTxt = room.mode === 'coop' ? '🤝 Кооператив против ботов' : '⚔️ PvP дуэль / схватка';
    const mapObj = MAP_PRESETS.find((m) => m.id === room.settings?.mapType);
    const tt = Number(room.settings?.turnTime) === 0 ? '∞ Без таймера' : `${room.settings?.turnTime || 35}с`;
    $('wait-room-meta').textContent = `${modeTxt} · ${mapObj?.name || 'Извилины Коры'} · ${room.settings?.startingHp || 100} HP · ход ${tt}`;

    const me = window.CloudSync?.getUser();
    const mySeat = room.seats?.find((s) => s.uid === me?.uid && !s.isBot);

    const seatsHtml = (room.seats || [])
      .map((s) => {
        const preset = TEAM_PRESETS[clamp(s.teamIndex || 0, 0, 3)];
        const isHost = s.uid === room.hostUid;
        return `<div class="seat-row">
          <div style="display:flex;align-items:center;gap:8px">
            <span class="team-dot" style="background:${preset.color};width:11px;height:11px"></span>
            <strong>${esc(s.displayName)}${isHost ? ' 👑' : ''}${s.isBot ? ' 🤖' : ''}</strong>
            <span class="room-sub">${esc(preset.name)}</span>
          </div>
          <span class="seat-badge ${s.ready ? 'ready' : ''}">${s.ready ? 'Готов' : 'Не готов'}</span>
        </div>`;
      })
      .join('');
    $('wait-seats-list').innerHTML = seatsHtml;

    if (mySeat) {
      $('wait-team-select').value = String(mySeat.teamIndex || 0);
      $('btn-wait-ready').textContent = mySeat.ready ? '⏸ Не готов' : '✓ Готов';
    }

    const isHost = room.hostUid === me?.uid;
    const startBtn = $('btn-wait-start');
    startBtn.hidden = !isHost;
    if (isHost) {
      const humans = (room.seats || []).filter((s) => !s.isBot).length;
      startBtn.disabled = room.mode === 'pvp' ? humans < 2 : humans < 1;
      startBtn.textContent =
        room.mode === 'pvp' && humans < 2 ? 'Ожидание 2-го игрока...' : '🚀 Начать онлайн-бой';
    }
  }

  function enterRoomSubscription(room) {
    renderWaitingRoom(room);
    stopLobbyRoomsSub();
    if (!window.CloudSync) return;
    window.CloudSync.subscribeRoom(
      room.roomId,
      (updated) => {
        if (updated.status === 'waiting') {
          if (isModalOpen(onlineDialog)) renderWaitingRoom(updated);
        } else if (updated.status === 'active') {
          if (!game.isOnline || game.onlineRoom?.roomId !== updated.roomId) {
            closeModal(onlineDialog);
            waitingRoom = null;
            window.CloudSync.clearPendingInviteCode();
            game.startOnlineMatch(updated);
          } else {
            game.onOnlineRoomUpdate(updated);
          }
        } else if (updated.status === 'completed') {
          if (game.isOnline) {
            game.onOnlineRoomUpdate(updated);
          } else {
            waitingRoom = null;
            refreshOnlineModalView();
          }
        }
      },
      (turnDoc) => {
        game.onOnlineTurnDoc(turnDoc);
      }
    );
  }

  async function joinRoomByOpts(opts) {
    if (!window.CloudSync) return;
    setOnlineMsg('Подключение к комнате...');
    try {
      const res = await window.CloudSync.joinRoom(opts);
      setOnlineMsg('');
      window.CloudSync.clearPendingInviteCode();
      enterRoomSubscription(res.room);
    } catch (err) {
      setOnlineMsg(err.message, true);
    }
  }

  function tryJoinCode(code) {
    const clean = String(code || '').toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 6);
    $('input-room-code').value = clean;
    if (clean.length === 6 && window.CloudSync?.getUser()) {
      joinRoomByOpts({ code: clean });
    }
  }

  function refreshOnlineModalView() {
    const offline = !window.CloudSync || !window.CloudSync.isServerAvailable();
    $('online-offline-note').hidden = !offline;
    if (offline) {
      $('online-auth-gate').hidden = true;
      $('online-lobby-view').hidden = true;
      $('online-waiting-view').hidden = true;
      return;
    }

    const user = window.CloudSync.getUser();
    if (!user) {
      $('online-auth-gate').hidden = false;
      $('online-lobby-view').hidden = true;
      $('online-waiting-view').hidden = true;
      stopLobbyRoomsSub();
      return;
    }

    $('online-auth-gate').hidden = true;
    if (waitingRoom) {
      renderWaitingRoom(waitingRoom);
    } else {
      $('online-waiting-view').hidden = true;
      $('online-lobby-view').hidden = false;
      if (!lobbyRoomsUnsub) {
        lobbyRoomsUnsub = window.CloudSync.subscribeLobbyRooms(renderRoomsList);
      }
    }
  }

  function openOnlineModal() {
    setOnlineMsg('');
    refreshOnlineModalView();
    openModal(onlineDialog);
    const pending = window.CloudSync?.getPendingInviteCode();
    if (pending) $('input-room-code').value = pending;
  }

  $('btn-open-online').addEventListener('click', (e) => {
    e.stopPropagation();
    openOnlineModal();
  });

  $('btn-join-by-code').addEventListener('click', () => {
    tryJoinCode($('input-room-code').value);
  });

  $('btn-create-room').addEventListener('click', async () => {
    if (!window.CloudSync?.getUser()) return;
    setOnlineMsg('Создание комнаты...');
    try {
      const mode = $('room-mode').value;
      const res = await window.CloudSync.createRoom({
        mode,
        isPublic: $('room-public').checked,
        maxPlayers: mode === 'coop' ? 2 : 4,
        settings: {
          mapType: $('room-map').value,
          startingHp: parseInt($('room-hp').value, 10),
          turnTime: parseInt($('room-turn-time').value, 10),
          botDifficulty: $('room-bot-diff').value,
          botTeams: parseInt($('room-bot-teams').value, 10),
          neuronsPerTeam: game.settings.neuronsPerTeam,
          windMode: game.settings.windMode,
          gravityMode: game.settings.gravityMode,
          synapseFeatures: game.settings.synapseFeatures,
          crateFrequency: game.settings.crateFrequency,
          fallDamage: game.settings.fallDamage,
        },
      });
      setOnlineMsg('');
      enterRoomSubscription(res.room);
    } catch (err) {
      setOnlineMsg(err.message, true);
    }
  });

  $('btn-copy-invite').addEventListener('click', async () => {
    if (!waitingRoom) return;
    const url = `${window.location.origin}${window.location.pathname}?room=${waitingRoom.code}`;
    try {
      await navigator.clipboard.writeText(url);
      $('btn-copy-invite').textContent = '✓ Ссылка скопирована!';
      setTimeout(() => {
        $('btn-copy-invite').textContent = '📋 Скопировать ссылку-приглашение';
      }, 2000);
    } catch {
      $('wait-room-meta').textContent = `Скопируйте ссылку: ${url}`;
    }
  });

  $('btn-wait-ready').addEventListener('click', async () => {
    if (!waitingRoom || !window.CloudSync) return;
    const me = window.CloudSync.getUser();
    const mySeat = waitingRoom.seats?.find((s) => s.uid === me?.uid && !s.isBot);
    try {
      const res = await window.CloudSync.updateReady(waitingRoom.roomId, { ready: !mySeat?.ready });
      renderWaitingRoom(res.room);
    } catch (err) {
      setOnlineMsg(err.message, true);
    }
  });

  $('wait-team-select').addEventListener('change', async (e) => {
    if (!waitingRoom || !window.CloudSync) return;
    try {
      const res = await window.CloudSync.updateReady(waitingRoom.roomId, {
        teamIndex: parseInt(e.target.value, 10),
      });
      renderWaitingRoom(res.room);
    } catch {}
  });

  $('btn-wait-start').addEventListener('click', async () => {
    if (!waitingRoom || !window.CloudSync) return;
    try {
      const res = await window.CloudSync.startRoom(waitingRoom.roomId);
      closeModal(onlineDialog);
      waitingRoom = null;
      game.startOnlineMatch(res.room);
    } catch (err) {
      $('wait-room-meta').textContent = err.message;
    }
  });

  $('btn-wait-leave').addEventListener('click', async () => {
    if (!waitingRoom || !window.CloudSync) return;
    const id = waitingRoom.roomId;
    waitingRoom = null;
    window.CloudSync.unsubscribeRoom();
    await window.CloudSync.leaveRoom(id).catch(() => {});
    refreshOnlineModalView();
  });

  // ---- PROFILE, XP, LEADERBOARD & MATCH LOGS ----
  function switchProfileTab(name) {
    document.querySelectorAll('.ptab-btn').forEach((b) => b.classList.toggle('active', b.dataset.ptab === name));
    document.querySelectorAll('.profile-pane').forEach((p) => {
      p.hidden = p.dataset.ppane !== name;
    });
    if (name === 'leaderboard') loadLeaderboard();
    if (name === 'logs') loadMatchLogs();
  }

  document.querySelectorAll('.ptab-btn').forEach((b) => {
    b.addEventListener('click', () => switchProfileTab(b.dataset.ptab));
  });

  function renderProfileStats() {
    const p = window.CloudSync?.getProfile();
    if (!p) return;
    const lvl = p.level || 1;
    const xp = p.xp || 0;
    const prevReq = (lvl - 1) * (lvl - 1) * 120;
    const nextReq = lvl * lvl * 120;
    const pct = clamp(((xp - prevReq) / Math.max(1, nextReq - prevReq)) * 100, 0, 100);
    $('prof-lvl-label').textContent = `Уровень ${lvl}`;
    $('prof-xp-label').textContent = `${xp} / ${nextReq} XP`;
    $('prof-xp-fill').style.width = `${pct}%`;

    const shots = p.shotsFired || 0;
    const acc = shots > 0 ? Math.round(((p.shotsHit || 0) / shots) * 100) : 0;
    let favW = '—';
    const entries = Object.entries(p.weaponCounts || {});
    if (entries.length > 0) {
      entries.sort((a, b) => b[1] - a[1]);
      const wObj = WEAPON_BY_ID[entries[0][0]];
      favW = wObj ? `${wObj.icon} ${wObj.short}` : entries[0][0];
    }

    $('prof-stats-grid').innerHTML = `
      <div class="stat-tile"><strong>${p.matchesPlayed || 0}</strong><span>Матчей</span></div>
      <div class="stat-tile"><strong>${p.wins || 0}</strong><span>Побед</span></div>
      <div class="stat-tile"><strong>${p.coopWins || 0}</strong><span>Кооп побед</span></div>
      <div class="stat-tile"><strong>${acc}%</strong><span>Точность</span></div>
      <div class="stat-tile"><strong>${p.totalDamage || 0}</strong><span>Урон всего</span></div>
      <div class="stat-tile"><strong style="font-size:0.86rem">${esc(favW)}</strong><span>Любимое</span></div>
    `;
    $('prof-nickname').value = p.displayName || '';
    $('prof-team').value = String(p.preferredTeam || 0);
  }

  async function loadLeaderboard() {
    const box = $('leaderboard-list');
    box.innerHTML = '<div class="empty-note">Загрузка рейтинга...</div>';
    const rows = await window.CloudSync.fetchLeaderboard();
    if (!rows.length) {
      box.innerHTML = '<div class="empty-note">Пока нет записей в рейтинге.</div>';
      return;
    }
    box.innerHTML = rows
      .map((r, idx) => {
        const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`;
        return `<div class="lb-row">
          <div><strong>${medal} ${esc(r.displayName)}</strong> <span class="room-sub">Ур. ${r.level || 1}</span></div>
          <div style="font-family:var(--font-mono);font-size:0.8rem">${r.xp || 0} XP · ${r.wins || 0}W/${r.losses || 0}L</div>
        </div>`;
      })
      .join('');
  }

  async function loadMatchLogs() {
    const box = $('match-logs-list');
    box.innerHTML = '<div class="empty-note">Загрузка истории...</div>';
    const matches = await window.CloudSync.fetchRecentMatches();
    if (!matches.length) {
      box.innerHTML = '<div class="empty-note">Сыграйте бой против ботов или онлайн, чтобы сохранить первый лог!</div>';
      return;
    }
    box.innerHTML = matches
      .map((m) => {
        const modeTxt = m.mode === 'coop' ? '🤝 Кооп' : m.mode === 'pvp' ? '⚔️ PvP' : '🤖 Соло';
        const dtStr = m.createdAt ? new Date(m.createdAt).toLocaleDateString('ru-RU') : '';
        const chips = (m.turnSummary || [])
          .slice(0, 30)
          .map((t) => {
            const wObj = WEAPON_BY_ID[t.w];
            return `<span class="turn-chip">#${t.s} ${wObj ? wObj.icon : ''} ${t.d || 0}dmg${t.k ? ` 💀${t.k}` : ''}${t.p ? ' 🌀' : ''}</span>`;
          })
          .join('');
        return `<details class="match-log-card">
          <summary>
            <span>${modeTxt} · ${esc(m.winnerName || 'Матч')}</span>
            <span class="room-sub">${m.turnsPlayed || 0} ходов · ${dtStr}</span>
          </summary>
          <div class="room-sub">Карта: ${esc(m.mapType)} · seed ${m.mapSeed || 0}</div>
          <div class="turn-chip-list">${chips || '<span class="room-sub">Без подробного лога</span>'}</div>
        </details>`;
      })
      .join('');
  }

  $('btn-open-profile').addEventListener('click', (e) => {
    e.stopPropagation();
    $('prof-save-msg').hidden = true;
    renderProfileStats();
    switchProfileTab('stats');
    openModal(profileDialog);
  });

  $('btn-save-profile').addEventListener('click', async () => {
    const msg = $('prof-save-msg');
    msg.hidden = true;
    try {
      await window.CloudSync.updateProfile({
        displayName: $('prof-nickname').value.trim(),
        preferredTeam: parseInt($('prof-team').value, 10),
      });
      msg.textContent = 'Профиль обновлён!';
      msg.hidden = false;
      renderProfileStats();
    } catch (err) {
      msg.textContent = err.message;
      msg.hidden = false;
    }
  });

  // Subscribe to CloudSync auth changes (safe even if CloudSync isn't bundled)
  const attachCloud = () => {
    if (!window.CloudSync) {
      $('lobby-account-bar').hidden = true;
      return;
    }
    window.CloudSync.onAuthChange((state) => {
      updateAccountStrip(state);
    });
    const pending = window.CloudSync.getPendingInviteCode();
    if (pending) {
      openOnlineModal();
      if (window.CloudSync.getUser()) tryJoinCode(pending);
    }
  };
  setTimeout(attachCloud, 0);

  // ---- SETTINGS SHEET ----
  function switchSettingsTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach((b) => {
      const active = b.dataset.tab === tabName;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.settings-pane').forEach((p) => {
      p.hidden = p.dataset.pane !== tabName;
    });
  }
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.addEventListener('click', () => switchSettingsTab(b.dataset.tab));
  });

  function openSettings(defaultTab = 'match') {
    syncSettingsForm();
    switchSettingsTab(defaultTab);
    if (!game.inLobby) game.paused = true;
    openModal(settingsDialog);
  }

  function syncSettingsForm() {
    const s = game.settings;
    $('set-mode').value = s.mode;
    $('set-bot-teams').value = String(s.botTeams);
    $('val-bot-teams').textContent = String(s.botTeams);
    $('set-neurons-count').value = String(s.neuronsPerTeam);
    $('val-neurons-count').textContent = String(s.neuronsPerTeam);
    $('set-difficulty').value = s.botDifficulty;
    $('set-team-color').value = String(s.playerTeamIndex);
    $('set-team-name').value = s.playerTeamName;
    $('set-hp').value = String(s.startingHp);
    $('set-turn-time').value = String(s.turnTime);
    $('set-map-type').value = s.mapType;
    $('set-wind').value = s.windMode;
    $('set-gravity').value = s.gravityMode;
    $('set-sudden-death').value = String(s.suddenDeathSec);
    $('set-crates').value = s.crateFrequency;
    $('set-fall-damage').checked = !!s.fallDamage;
    $('set-synapse-features').checked = !!s.synapseFeatures;
    $('set-theme').value = s.theme;
    $('set-gfx-preset').value = s.graphicsPreset;
    $('set-glow').checked = !!s.glow;
    $('set-particles').value = String(Math.round(s.particlesMult * 100));
    $('val-particles').textContent = `${Math.round(s.particlesMult * 100)}%`;
    $('set-ambient-web').checked = !!s.ambientWeb;
    $('set-shake').checked = !!s.shakeAndSlowmo;
    $('set-high-dpi').checked = !!s.highDpi;
    $('set-water-detail').checked = !!s.waterDetail;
    $('set-trajectory').value = s.trajectoryAid;
    $('set-sfx-vol').value = String(Math.round(s.sfxVolume * 100));
    $('val-sfx-vol').textContent = `${Math.round(s.sfxVolume * 100)}%`;
    $('set-ambient-audio').checked = !!s.ambientAudio;
    $('settings-match-hint').hidden = game.inLobby;
  }

  function readSettingsFromForm() {
    const s = game.settings;
    s.mode = $('set-mode').value;
    s.botTeams = parseInt($('set-bot-teams').value, 10);
    s.neuronsPerTeam = parseInt($('set-neurons-count').value, 10);
    s.botDifficulty = $('set-difficulty').value;
    s.playerTeamIndex = parseInt($('set-team-color').value, 10);
    s.playerTeamName = $('set-team-name').value.trim() || TEAM_PRESETS[s.playerTeamIndex].name;
    s.startingHp = parseInt($('set-hp').value, 10);
    s.turnTime = parseInt($('set-turn-time').value, 10);
    s.mapType = $('set-map-type').value;
    s.windMode = $('set-wind').value;
    s.gravityMode = $('set-gravity').value;
    s.suddenDeathSec = parseInt($('set-sudden-death').value, 10);
    s.crateFrequency = $('set-crates').value;
    s.fallDamage = $('set-fall-damage').checked;
    s.synapseFeatures = $('set-synapse-features').checked;

    const prevTheme = s.theme;
    s.theme = $('set-theme').value;
    s.graphicsPreset = $('set-gfx-preset').value;
    s.glow = $('set-glow').checked;
    s.particlesMult = parseInt($('set-particles').value, 10) / 100;
    s.ambientWeb = $('set-ambient-web').checked;
    s.shakeAndSlowmo = $('set-shake').checked;
    s.highDpi = $('set-high-dpi').checked;
    s.waterDetail = $('set-water-detail').checked;
    s.trajectoryAid = $('set-trajectory').value;
    s.sfxVolume = parseInt($('set-sfx-vol').value, 10) / 100;
    s.ambientAudio = $('set-ambient-audio').checked;

    $('val-bot-teams').textContent = String(s.botTeams);
    $('val-neurons-count').textContent = String(s.neuronsPerTeam);
    $('val-particles').textContent = `${Math.round(s.particlesMult * 100)}%`;
    $('val-sfx-vol').textContent = `${Math.round(s.sfxVolume * 100)}%`;
    game.applySettingsLive(prevTheme !== s.theme);
    renderLobbyQuickOptions();
  }

  $('set-gfx-preset').addEventListener('change', (e) => {
    const preset = GRAPHICS_PRESETS[e.target.value];
    if (preset) {
      Object.assign(game.settings, preset, { graphicsPreset: e.target.value });
      syncSettingsForm();
      game.applySettingsLive(false);
    }
  });
  settingsDialog.querySelectorAll('input, select').forEach((el) => {
    if (el.id === 'set-gfx-preset') return;
    el.addEventListener('input', () => readSettingsFromForm());
    el.addEventListener('change', () => readSettingsFromForm());
  });
  $('btn-settings-restart').addEventListener('click', () => {
    readSettingsFromForm();
    closeModal(settingsDialog);
    if (game.isTraining) game.startTrainingMode();
    else game.startNewMatch();
  });
  $('btn-reset-settings').addEventListener('click', () => {
    game.settings = { ...DEFAULT_SETTINGS };
    syncSettingsForm();
    game.applySettingsLive(true);
    renderLobbyQuickOptions();
  });

  // ---- ARSENAL (21 Weapons + Skip Go!) ----
  function buildArsenalGrid() {
    const grid = $('arsenal-grid');
    grid.innerHTML = '';
    for (const w of WEAPONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = w.crateOnly ? 'weapon-card crate-legend' : 'weapon-card';
      btn.dataset.weaponId = w.id;
      btn.innerHTML = `
        <span class="w-icon">${w.icon}</span>
        <span class="w-meta">
          <span class="w-titles">
            <span class="w-name">${esc(w.short)}</span>
            <span class="w-tag">${esc(w.tag || '')}</span>
          </span>
          <span class="w-ammo" data-ammo-for="${w.id}">∞</span>
        </span>
      `;
      btn.title = `${w.name}: ${w.desc}`;
      btn.addEventListener('click', () => {
        game.selectWeapon(w.id);
        arsenalDrawer.hidden = true;
      });
      grid.appendChild(btn);
    }
  }
  buildArsenalGrid();

  $('btn-hud-arsenal').addEventListener('click', () => {
    arsenalDrawer.hidden = !arsenalDrawer.hidden;
  });
  $('btn-close-arsenal').addEventListener('click', () => {
    arsenalDrawer.hidden = true;
  });
  $('btn-hud-settings').addEventListener('click', (e) => {
    e.stopPropagation();
    openSettings('graphics');
  });
  $('btn-hud-pause').addEventListener('click', (e) => {
    e.stopPropagation();
    togglePause();
  });
  $('btn-hud-help').addEventListener('click', (e) => {
    e.stopPropagation();
    if (!game.inLobby) game.paused = true;
    openModal(controlsDialog);
  });
  $('btn-hud-overdrive').addEventListener('click', () => game.activateOverdrive());

  $('btn-train-reset').addEventListener('click', () => game.resetTrainingRange());
  $('btn-train-wind').addEventListener('click', () => game.cycleTrainingWind());
  $('btn-train-crate').addEventListener('click', () => {
    game.audio.ensureContext();
    game.spawnTrainingCrate();
  });
  $('btn-train-battle').addEventListener('click', () => game.startNewMatch());
  $('btn-train-collapse').addEventListener('click', () => {
    const body = $('train-body');
    body.hidden = !body.hidden;
    $('btn-train-collapse').textContent = body.hidden ? '+' : '—';
  });

  document.querySelectorAll('[data-fuse]').forEach((btn) => {
    btn.addEventListener('click', () => {
      game.grenadeFuse = parseInt(btn.dataset.fuse, 10);
      game.audio.playTick(false);
      syncHud(game);
    });
  });

  function bindHoldButton(el, keyName) {
    const start = (e) => {
      e.preventDefault();
      game.audio.ensureContext();
      game.virtualInput[keyName] = true;
      el.classList.add('pressed');
    };
    const stop = () => {
      game.virtualInput[keyName] = false;
      el.classList.remove('pressed');
    };
    el.addEventListener('pointerdown', start);
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointerleave', stop);
    el.addEventListener('pointercancel', stop);
  }
  bindHoldButton($('btn-walk-left'), 'left');
  bindHoldButton($('btn-walk-right'), 'right');
  bindHoldButton($('btn-aim-up'), 'up');
  bindHoldButton($('btn-aim-down'), 'down');

  const fireBtn = $('btn-fire-hold');
  fireBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    game.audio.ensureContext();
    game.beginCharge();
  });
  const endFire = () => {
    if (game.phase === 'charging') game.releaseCharge();
  };
  fireBtn.addEventListener('pointerup', endFire);
  fireBtn.addEventListener('pointercancel', endFire);
  fireBtn.addEventListener('pointerleave', endFire);

  $('btn-jump-fwd').addEventListener('click', () => game.triggerJump(false));
  $('btn-jump-back').addEventListener('click', () => game.triggerJump(true));
  $('btn-center-cam').addEventListener('click', () => {
    game.camera.manualPan = false;
    const active = game.getActiveNeuron();
    if (active) game.focusOn(active.x, active.y);
  });
  $('btn-cut-chute').addEventListener('click', () => {
    game.audio.ensureContext();
    game.cutCrateParachutes();
  });

  function togglePause() {
    if (game.inLobby || game.phase === 'game_over') return;
    if (isModalOpen(pauseDialog)) closeModal(pauseDialog);
    else {
      if (!game.isOnline) game.paused = true;
      openModal(pauseDialog);
    }
  }

  $('btn-pause-resume').addEventListener('click', () => closeModal(pauseDialog));
  $('btn-pause-restart').addEventListener('click', () => {
    closeModal(pauseDialog);
    if (game.isOnline) game.returnToLobby();
    else if (game.isTraining) game.startTrainingMode();
    else game.startNewMatch();
  });
  $('btn-pause-settings').addEventListener('click', () => {
    closeModal(pauseDialog);
    openSettings('graphics');
  });
  $('btn-pause-lobby').addEventListener('click', () => {
    closeModal(pauseDialog);
    game.returnToLobby();
  });

  $('btn-vic-rematch').addEventListener('click', () => {
    closeModal(victoryDialog);
    if (game.isOnline) game.returnToLobby();
    else game.startNewMatch();
  });
  $('btn-vic-lobby').addEventListener('click', () => {
    closeModal(victoryDialog);
    game.returnToLobby();
  });

  // ---- LIVE HUD SYNC ----
  let turnBannerTimer = null;

  function syncHud(g) {
    if (g.inLobby) return;

    const active = g.getActiveNeuron();
    const team = active ? g.teams[active.teamIndex] : null;
    const weapon = WEAPON_BY_ID[g.selectedWeaponId];
    const isMyTurn = g.isLocalHumanTurn();
    const unlimited = g.isTraining || Number(g._activeSetting('turnTime')) === 0;

    $('training-panel').hidden = !g.isTraining;
    $('hud-teams').hidden = g.isTraining;

    if (g.isTraining) {
      const st = g.trainingStats;
      $('train-stats').textContent = `Попаданий: ${st.hits} · Сбито: ${st.destroyed} · Макс: ${st.bestDmg}`;
      const ck = g.trainingChecklist;
      const items = [
        { done: ck.moved, text: 'Походить (◀ ▶ или A/D)' },
        { done: ck.jumped, text: 'Прыжок (Q) или сальто (E)' },
        { done: ck.hitTarget, text: 'Прицел (▲ ▼) и выстрел в мишень' },
        { done: ck.switchedWeapon, text: 'Сменить оружие (21 вид + легенды!)' },
        { done: ck.triggeredNode, text: 'Подорвать Синаптический узел' },
      ];
      $('train-checklist').innerHTML = items
        .map(
          (it) =>
            `<div class="train-step ${it.done ? 'done' : ''}"><span>${it.done ? '✓' : '○'}</span> ${esc(it.text)}</div>`
        )
        .join('');
    }

    const timerEl = $('hud-timer');
    if (unlimited && g.phase !== 'retreat') {
      timerEl.textContent = '∞';
      timerEl.classList.remove('urgent', 'retreat');
    } else {
      const sec = g.phase === 'retreat' ? Math.ceil(g.retreatTimer) : Math.ceil(g.turnTimer);
      timerEl.textContent = String(Math.max(0, sec));
      timerEl.classList.toggle('urgent', sec <= 5 && g.phase !== 'resolving');
      timerEl.classList.toggle('retreat', g.phase === 'retreat');
    }

    if (team && active) {
      const suffix = team.isBot ? ' (БОТ)' : g.isOnline && !isMyTurn ? ' (Ожидание)' : '';
      $('hud-turn-team').textContent = g.isTraining ? '🎯 Полигон' : `${team.name}${suffix}`;
      $('hud-turn-team').style.color = team.color;
      const roleTxt = active.role ? ` · ${active.role.icon} ${active.role.label}` : '';
      $('hud-turn-neuron').textContent =
        g.phase === 'retreat'
          ? `${active.name} · Отход!`
          : g.phase === 'resolving'
            ? 'Обработка...'
            : `${active.name}${roleTxt}`;
    }

    const maxW = g._activeSetting('windMode') === 'storm' ? 220 : 120;
    const normWind = clamp(g.wind / maxW, -1, 1);
    const windFill = $('hud-wind-fill');
    if (normWind >= 0) {
      windFill.style.left = '50%';
      windFill.style.width = `${normWind * 50}%`;
    } else {
      windFill.style.left = `${50 + normWind * 50}%`;
      windFill.style.width = `${Math.abs(normWind) * 50}%`;
    }
    const windVal = Math.round(Math.abs(g.wind));
    $('hud-wind-text').textContent = windVal < 5 ? 'Штиль' : `${g.wind > 0 ? '→' : '←'} ${windVal}`;

    const bioEl = $('hud-bio-pill');
    if (unlimited && g.isTraining) {
      bioEl.textContent = '∞ Без таймера';
      bioEl.style.color = '#38d9c0';
      bioEl.hidden = false;
    } else if (g.suddenDeath) {
      bioEl.textContent = '🌊 Внезапная смерть';
      bioEl.style.color = '#fb7165';
      bioEl.hidden = false;
    } else if (g._activeSetting('synapseFeatures')) {
      bioEl.textContent = `🧬 ${g.activeBioEvent.name}`;
      bioEl.style.color = g.activeBioEvent.color;
      bioEl.hidden = false;
    } else {
      bioEl.hidden = true;
    }

    if (!g.isTraining) {
      const teamsBox = $('hud-teams');
      if (teamsBox.childElementCount !== g.teams.length) {
        teamsBox.innerHTML = '';
        for (const t of g.teams) {
          const row = document.createElement('div');
          row.className = 'team-hp-row';
          row.dataset.teamIdx = String(t.index);
          row.innerHTML = `
            <span class="team-dot" style="background:${t.color}"></span>
            <span class="team-lbl">${esc(t.name)}${t.isBot ? ' 🤖' : ''}</span>
            <span class="team-bar"><span class="team-bar-fill" style="background:${t.color}"></span></span>
            <span class="team-val">0</span>
          `;
          teamsBox.appendChild(row);
        }
      }
      const perTeam = Number(g._activeSetting('neuronsPerTeam')) || 4;
      const startHp = Number(g._activeSetting('startingHp')) || 100;
      const maxTeamHp = perTeam * startHp;
      for (const t of g.teams) {
        const hpSum = g.neurons
          .filter((n) => n.teamIndex === t.index && n.alive)
          .reduce((acc, n) => acc + n.hp, 0);
        const row = teamsBox.querySelector(`[data-team-idx="${t.index}"]`);
        if (row) {
          row.classList.toggle('current-team', team && team.index === t.index);
          row.classList.toggle('eliminated', hpSum <= 0);
          row.querySelector('.team-bar-fill').style.width = `${clamp((hpSum / maxTeamHp) * 100, 0, 100)}%`;
          row.querySelector('.team-val').textContent = String(hpSum);
        }
      }
    }

    const cutBtn = $('btn-cut-chute');
    const hasChute = typeof g.hasParachutingCrate === 'function' && g.hasParachutingCrate();
    cutBtn.disabled = g.inLobby || g.phase === 'game_over' || !hasChute;
    cutBtn.classList.toggle('chute-ready', hasChute && !g.inLobby && g.phase !== 'game_over');

    if (weapon && team) {
      $('hud-weapon-icon').textContent = weapon.icon;
      $('hud-weapon-name').textContent = weapon.short;
      const ammo = team.ammo[weapon.id];
      $('hud-weapon-ammo').textContent = Number.isFinite(ammo) ? `×${ammo}` : '∞';
      $('hud-weapon-desc').textContent = `${weapon.name} — ${weapon.desc}`;

      $('hud-fuse-box').hidden = !weapon.hasFuse;
      document.querySelectorAll('[data-fuse]').forEach((b) => {
        b.classList.toggle('active', parseInt(b.dataset.fuse, 10) === g.grenadeFuse);
      });

      const odBtn = $('btn-hud-overdrive');
      const showOd = g._activeSetting('synapseFeatures') || g.isTraining;
      odBtn.hidden = !showOd;
      if (showOd) {
        $('hud-od-fill').style.width = `${team.charge}%`;
        $('hud-od-pct').textContent = g.overdriveArmed ? 'АКТИВЕН!' : `${team.charge}%`;
        odBtn.classList.toggle('ready', team.charge >= 100 && isMyTurn);
        odBtn.classList.toggle('armed', g.overdriveArmed);
        odBtn.disabled = !isMyTurn || (team.charge < 100 && !g.overdriveArmed);
      }

      for (const w of WEAPONS) {
        const card = arsenalDrawer.querySelector(`[data-weapon-id="${w.id}"]`);
        if (!card) continue;
        const a = team.ammo[w.id] || 0;
        card.classList.toggle('selected', w.id === g.selectedWeaponId);
        card.classList.toggle('crate-locked', !!w.crateOnly && a <= 0);
        card.disabled = !isMyTurn || a <= 0;
        const ammoEl = card.querySelector(`[data-ammo-for="${w.id}"]`);
        if (ammoEl) {
          ammoEl.textContent = Number.isFinite(a) ? (w.crateOnly && a <= 0 ? '★0' : `×${a}`) : '∞';
        }
      }

      const humanActive = isMyTurn && (g.phase === 'aiming' || g.phase === 'charging');
      const canMove = isMyTurn && (g.phase === 'aiming' || g.phase === 'retreat');
      const hasSheep = g.sheeps.length > 0 && g.isLocalControllerForActive();
      fireBtn.disabled = !humanActive && !hasSheep;
      $('btn-jump-fwd').disabled = !canMove;
      $('btn-jump-back').disabled = !canMove;
      $('btn-walk-left').disabled = !canMove;
      $('btn-walk-right').disabled = !canMove;
      $('btn-aim-up').disabled = !humanActive;
      $('btn-aim-down').disabled = !humanActive;

      fireBtn.textContent = hasSheep
        ? '💥 Подорвать!'
        : weapon.category === 'donkey'
          ? '🗿 Тап — сброс'
          : weapon.category === 'skip'
            ? '⏭️ Пропустить'
            : weapon.category === 'armageddon'
              ? '☄️ Армагеддон!'
              : weapon.category === 'vampire'
                ? '🧛 Луч вампира'
                : weapon.category === 'mad_herd'
                  ? '🐃 Выпустить рой'
                  : weapon.category === 'girder'
                    ? '🧱 Тап — мост'
                    : weapon.category === 'target' || weapon.category === 'teleport'
                      ? '🎯 Тап по карте'
                      : weapon.category === 'homing' && !g.homingTarget
                        ? '🎯 Тап — маяк'
                        : weapon.category === 'utility_rope'
                          ? active.rope.active
                            ? '✂️ Отцепить'
                            : '🪝 Захват'
                          : weapon.chargeable
                            ? '🔥 Огонь'
                            : '⚡ Выстрел';
    }
  }

  window.uiHooks = {
    hideLobby() {
      lobbyScreen.hidden = true;
      gameHud.hidden = false;
      arsenalDrawer.hidden = true;
    },
    showLobby() {
      lobbyScreen.hidden = false;
      gameHud.hidden = true;
      arsenalDrawer.hidden = true;
      renderLobbyQuickOptions();
    },
    syncHud,
    toggleArsenal() {
      arsenalDrawer.hidden = !arsenalDrawer.hidden;
    },
    togglePause,
    closeTopModal() {
      for (const m of [authDialog, controlsDialog, settingsDialog, pauseDialog, onlineDialog, profileDialog]) {
        if (isModalOpen(m)) {
          closeModal(m);
          return;
        }
      }
    },
    announceTurn(team, neuron) {
      const banner = $('turn-banner');
      $('turn-banner-title').textContent = `Ход: ${team.name}${team.isBot ? ' 🤖' : ''}`;
      $('turn-banner-title').style.color = team.color;
      const rTxt = neuron.role ? ` (${neuron.role.icon} ${neuron.role.label})` : '';
      $('turn-banner-sub').textContent = `${neuron.name}${rTxt} · ${neuron.hp} HP`;
      banner.classList.add('visible');
      clearTimeout(turnBannerTimer);
      turnBannerTimer = setTimeout(() => banner.classList.remove('visible'), 1750);
    },
    announceSuddenDeath() {
      const banner = $('turn-banner');
      $('turn-banner-title').textContent = '🌊 ВНЕЗАПНАЯ СМЕРТЬ!';
      $('turn-banner-title').style.color = '#fb7165';
      $('turn-banner-sub').textContent = 'Уровень ликвора поднимается каждый ход!';
      banner.classList.add('visible');
      clearTimeout(turnBannerTimer);
      turnBannerTimer = setTimeout(() => banner.classList.remove('visible'), 2600);
    },
    updateKillFeed(list) {
      const box = $('hud-killfeed');
      box.innerHTML = list
        .slice(0, 4)
        .map((item) => `<div class="kf-item">${esc(item.msg)}</div>`)
        .join('');
    },
    showVictory(winner, teams, neurons, turns, meta = {}) {
      if (meta.winnerSide === 'coop_players') {
        $('vic-title').textContent = 'Победа команды игроков!';
        $('vic-title').style.color = '#4ade80';
        $('vic-sub').textContent = 'Вы совместно переиграли нейро-ботов и сохранили контроль над корой!';
      } else if (meta.winnerSide === 'draw') {
        $('vic-title').textContent = 'Ничья!';
        $('vic-title').style.color = '#fbbf24';
        $('vic-sub').textContent = 'Все нейроны растворились в ликворе одновременно.';
      } else if (winner) {
        $('vic-title').textContent = `Победа: ${winner.name}!`;
        $('vic-title').style.color = winner.color;
        $('vic-sub').textContent = winner.isBot
          ? 'Нейросеть захватила доминирование в коре головного мозга.'
          : 'Отряд установил полный контроль над синапсами!';
      } else {
        $('vic-title').textContent = 'Ничья!';
        $('vic-title').style.color = '#fbbf24';
        $('vic-sub').textContent = 'Все нейроны растворились в ликворе одновременно.';
      }

      const statsHtml = teams
        .map((t) => {
          const alive = neurons.filter((n) => n.teamIndex === t.index && n.alive).length;
          const hp = neurons
            .filter((n) => n.teamIndex === t.index && n.alive)
            .reduce((a, b) => a + b.hp, 0);
          return `<div class="vic-row">
            <span style="color:${t.color};font-weight:700">${esc(t.name)}${t.isBot ? ' 🤖' : ''}</span>
            <span>Выжило: ${alive} · ${hp} HP</span>
          </div>`;
        })
        .join('');
      $('vic-stats').innerHTML = `<div class="vic-meta">Сыграно ходов: ${turns}</div>${statsHtml}`;
      $('btn-vic-rematch').textContent = meta.isOnline ? '🌐 В онлайн-лобби' : '🔄 Реванш';
      openModal(victoryDialog);
    },
  };

  syncSettingsForm();
  renderLobbyQuickOptions();
}

window.addEventListener('DOMContentLoaded', () => {
  const canvas = document.getElementById('game-canvas');
  const game = new SynapseGame(canvas);
  window.synapseGame = game;
  initUI(game);
});
