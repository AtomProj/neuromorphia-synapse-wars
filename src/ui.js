// ============================================================================
// NEUROMORPHIA: SYNAPSE WARS — UI Controller & Mobile-First Sheet Modals
// ============================================================================

function initUI(game) {
  const $ = (id) => document.getElementById(id);

  const lobbyScreen = $('lobby-screen');
  const gameHud = $('game-hud');
  const arsenalDrawer = $('arsenal-drawer');
  const settingsDialog = $('settings-dialog');
  const pauseDialog = $('pause-dialog');
  const victoryDialog = $('victory-dialog');
  const controlsDialog = $('controls-dialog');

  const allModals = [settingsDialog, pauseDialog, victoryDialog, controlsDialog];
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

  function closeModal(el) {
    if (!el || el.hidden) return;
    el.hidden = true;
    if (!game.inLobby && !anyModalOpen()) {
      game.paused = false;
    }
  }

  // Click backdrop to close dismissible modals (guarded against opening click!)
  for (const el of [settingsDialog, controlsDialog, pauseDialog]) {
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

  // Prevent focused HUD buttons from eating Space / Enter controls
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (btn && !btn.closest('.modal-overlay') && !btn.closest('#lobby-screen')) {
      btn.blur();
    }
  });

  // Dynamic WebKit range fallback when accent-color is unsupported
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
    $('lobby-summary').textContent = `${teamText} · ${s.neuronsPerTeam} нейрона · ${s.startingHp} HP · ${mapObj.name}`;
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

  // ---- ARSENAL (with clear weapon names & short tags!) ----
  function buildArsenalGrid() {
    const grid = $('arsenal-grid');
    grid.innerHTML = '';
    for (const w of WEAPONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'weapon-card';
      btn.dataset.weaponId = w.id;
      btn.innerHTML = `
        <span class="w-icon">${w.icon}</span>
        <span class="w-meta">
          <span class="w-titles">
            <span class="w-name">${w.short}</span>
            <span class="w-tag">${w.tag || ''}</span>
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

  // Training toolbar + collapse toggle
  $('btn-train-reset').addEventListener('click', () => game.resetTrainingRange());
  $('btn-train-wind').addEventListener('click', () => game.cycleTrainingWind());
  $('btn-train-battle').addEventListener('click', () => game.startNewMatch());
  $('btn-train-collapse').addEventListener('click', () => {
    const body = $('train-body');
    body.hidden = !body.hidden;
    $('btn-train-collapse').textContent = body.hidden ? '+' : '—';
  });

  // Fuse pills (1-5s)
  document.querySelectorAll('[data-fuse]').forEach((btn) => {
    btn.addEventListener('click', () => {
      game.grenadeFuse = parseInt(btn.dataset.fuse, 10);
      game.audio.playTick(false);
      syncHud(game);
    });
  });

  // On-screen Walk & Aim hold buttons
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
    const active = game.getActiveNeuron();
    if (active && !game.teams[active.teamIndex].isBot) {
      game.beginCharge();
    }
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

  function togglePause() {
    if (game.inLobby || game.phase === 'game_over') return;
    if (isModalOpen(pauseDialog)) {
      closeModal(pauseDialog);
    } else {
      game.paused = true;
      openModal(pauseDialog);
    }
  }

  $('btn-pause-resume').addEventListener('click', () => closeModal(pauseDialog));
  $('btn-pause-restart').addEventListener('click', () => {
    closeModal(pauseDialog);
    if (game.isTraining) game.startTrainingMode();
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
    game.startNewMatch();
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

    const trainPanel = $('training-panel');
    trainPanel.hidden = !g.isTraining;
    $('hud-teams').hidden = g.isTraining;

    if (g.isTraining) {
      const st = g.trainingStats;
      $('train-stats').textContent = `Попаданий: ${st.hits} · Сбито: ${st.destroyed} · Макс: ${st.bestDmg}`;
      const ck = g.trainingChecklist;
      const items = [
        { done: ck.moved, text: 'Походить (◀ ▶ или A/D)' },
        { done: ck.jumped, text: 'Прыжок (Q) или сальто (E)' },
        { done: ck.hitTarget, text: 'Прицел (▲ ▼) и выстрел в мишень' },
        { done: ck.switchedWeapon, text: 'Сменить оружие в Арсенале' },
        { done: ck.triggeredNode, text: 'Подорвать Синаптический узел' },
      ];
      $('train-checklist').innerHTML = items
        .map(
          (it) =>
            `<div class="train-step ${it.done ? 'done' : ''}"><span>${it.done ? '✓' : '○'}</span> ${it.text}</div>`
        )
        .join('');
    }

    const timerEl = $('hud-timer');
    if (g.isTraining) {
      timerEl.textContent = '∞';
      timerEl.classList.remove('urgent', 'retreat');
    } else {
      const sec = g.phase === 'retreat' ? Math.ceil(g.retreatTimer) : Math.ceil(g.turnTimer);
      timerEl.textContent = String(Math.max(0, sec));
      timerEl.classList.toggle('urgent', sec <= 5 && g.phase !== 'resolving');
      timerEl.classList.toggle('retreat', g.phase === 'retreat');
    }

    if (team && active) {
      $('hud-turn-team').textContent = g.isTraining
        ? '🎯 Полигон'
        : `${team.name}${team.isBot ? ' (БОТ)' : ''}`;
      $('hud-turn-team').style.color = team.color;
      const roleTxt = active.role ? ` · ${active.role.icon} ${active.role.label}` : '';
      $('hud-turn-neuron').textContent =
        g.phase === 'retreat'
          ? `${active.name} · Отход!`
          : g.phase === 'resolving'
            ? 'Обработка...'
            : `${active.name}${roleTxt}`;
    }

    const maxW = g.settings.windMode === 'storm' ? 220 : 120;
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
    $('hud-wind-text').textContent =
      windVal < 5 ? 'Штиль' : `${g.wind > 0 ? '→' : '←'} ${windVal}`;

    const bioEl = $('hud-bio-pill');
    if (g.isTraining) {
      bioEl.textContent = '∞ Без таймера';
      bioEl.style.color = '#38d9c0';
      bioEl.hidden = false;
    } else if (g.suddenDeath) {
      bioEl.textContent = '🌊 Внезапная смерть';
      bioEl.style.color = '#fb7165';
      bioEl.hidden = false;
    } else if (g.settings.synapseFeatures) {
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
            <span class="team-lbl">${t.name}${t.isBot ? ' 🤖' : ''}</span>
            <span class="team-bar"><span class="team-bar-fill" style="background:${t.color}"></span></span>
            <span class="team-val">0</span>
          `;
          teamsBox.appendChild(row);
        }
      }
      const maxTeamHp = (g.settings.neuronsPerTeam || 4) * (g.settings.startingHp || 100);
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
      odBtn.hidden = !g.settings.synapseFeatures && !g.isTraining;
      if (g.settings.synapseFeatures || g.isTraining) {
        $('hud-od-fill').style.width = `${team.charge}%`;
        $('hud-od-pct').textContent = g.overdriveArmed ? 'АКТИВЕН!' : `${team.charge}%`;
        odBtn.classList.toggle('ready', team.charge >= 100 && !team.isBot);
        odBtn.classList.toggle('armed', g.overdriveArmed);
        odBtn.disabled = team.isBot || (team.charge < 100 && !g.overdriveArmed);
      }

      for (const w of WEAPONS) {
        const card = arsenalDrawer.querySelector(`[data-weapon-id="${w.id}"]`);
        if (!card) continue;
        const a = team.ammo[w.id] || 0;
        card.classList.toggle('selected', w.id === g.selectedWeaponId);
        card.disabled = team.isBot || a <= 0;
        const ammoEl = card.querySelector(`[data-ammo-for="${w.id}"]`);
        if (ammoEl) ammoEl.textContent = Number.isFinite(a) ? `×${a}` : '∞';
      }

      const humanActive = !team.isBot && (g.phase === 'aiming' || g.phase === 'charging');
      const canMove = !team.isBot && (g.phase === 'aiming' || g.phase === 'retreat');
      fireBtn.disabled = !humanActive;
      $('btn-jump-fwd').disabled = !canMove;
      $('btn-jump-back').disabled = !canMove;
      $('btn-walk-left').disabled = !canMove;
      $('btn-walk-right').disabled = !canMove;
      $('btn-aim-up').disabled = !humanActive;
      $('btn-aim-down').disabled = !humanActive;

      fireBtn.textContent =
        weapon.category === 'target' || weapon.category === 'teleport'
          ? '🎯 Тап по карте'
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
      for (const m of [controlsDialog, settingsDialog, pauseDialog]) {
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
        .map((item) => `<div class="kf-item">${item.msg}</div>`)
        .join('');
    },
    showVictory(winner, teams, neurons, turns) {
      if (winner) {
        $('vic-title').textContent = `Победа: ${winner.name}!`;
        $('vic-title').style.color = winner.color;
        $('vic-sub').textContent = winner.isBot
          ? 'Нейросеть захватила доминирование в коре головного мозга.'
          : 'Ваши нейроны установили полный контроль над синапсами!';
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
            <span style="color:${t.color};font-weight:700">${t.name}${t.isBot ? ' 🤖' : ''}</span>
            <span>Выжило: ${alive} · ${hp} HP</span>
          </div>`;
        })
        .join('');
      $('vic-stats').innerHTML = `<div class="vic-meta">Сыграно ходов: ${turns}</div>${statsHtml}`;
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
