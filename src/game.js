// ============================================================================
// NEUROMORPHIA: SYNAPSE WARS — Free Camera Pan, Button Aiming & Portals
// ============================================================================

class SynapseGame {
  constructor(canvas) {
    this.canvas = canvas;
    this.settings = loadSettings();
    this.theme = VISUAL_THEMES[this.settings.theme] || VISUAL_THEMES.biolum;
    this.audio = new SoundEngine();
    this.terrain = new CorticalTerrain(WORLD_WIDTH, WORLD_HEIGHT);
    this.particles = new ParticleSystem();
    this.renderer = new GameRenderer(canvas);
    this.botAI = new BotAI();

    this.teams = [];
    this.neurons = [];
    this.projectiles = [];
    this.mines = [];
    this.crates = [];
    this.synapseNodes = [];
    this.portals = [];
    this.gravestones = [];
    this.killFeed = [];

    this.running = false;
    this.paused = false;
    this.inLobby = true;
    this.isTraining = false;

    this.trainingStats = { hits: 0, destroyed: 0, bestDmg: 0 };
    this.trainingChecklist = {
      moved: false,
      jumped: false,
      hitTarget: false,
      switchedWeapon: false,
      triggeredNode: false,
    };

    this.turnNumber = 0;
    this.currentTeamIdx = 0;
    this.activeNeuron = null;
    this.phase = 'lobby';
    this.turnTimer = 35;
    this.retreatTimer = 0;
    this.resolveGrace = 0;
    this.resolveElapsed = 0;
    this.matchTime = 0;
    this.suddenDeath = false;
    this.waterLevel = WORLD_HEIGHT - 58;
    this.wind = 0;
    this.activeBioEvent = BIO_EVENTS[0];

    this.selectedWeaponId = 'bazooka';
    this.grenadeFuse = 3;
    this.chargePower = 0;
    this.shotsLeftThisTurn = 1;
    this.overdriveArmed = false;
    this.drillTimer = 0;
    this.drillAngle = 0;
    this.pendingStrikes = [];
    this.lastTickSec = -1;
    this.lastPlayerShot = null;

    this.hitStopTimer = 0;
    this.slowMoTimer = 0;

    this.camera = {
      x: WORLD_WIDTH * 0.5,
      y: WORLD_HEIGHT * 0.5,
      targetX: WORLD_WIDTH * 0.5,
      targetY: WORLD_HEIGHT * 0.5,
      zoom: 0.92,
      targetZoom: 0.92,
      manualPan: false,
      shakeMag: 0,
      shakeX: 0,
      shakeY: 0,
    };
    this.minimapRect = null;

    this.keys = new Set();
    this.virtualInput = { left: false, right: false, up: false, down: false };
    this.mouseScreen = null;
    this.mouseWorld = null;

    // Multi-pointer tracking for silky drag-pan & pinch-zoom on both desktop and phones!
    this.activePointers = new Map();
    this.isPanning = false;
    this.panStart = null;
    this.pinchStartDist = 0;
    this.pinchStartZoom = 1;

    this._lastFrame = performance.now();
    this._acc = 0;
    this._hudSyncAcc = 0;

    this.applySettingsLive();
    this._bindInputs();
    this._startLoop();
  }

  applySettingsLive(regenerateVisual = false) {
    const prevTheme = this.theme;
    this.theme = VISUAL_THEMES[this.settings.theme] || VISUAL_THEMES.biolum;
    document.documentElement.dataset.theme = this.theme.light ? 'light' : 'dark';
    document.documentElement.style.setProperty('--brand-accent', this.theme.uiAccent);

    this.audio.setVolume(this.settings.sfxVolume);
    this.audio.setAmbient(this.settings.ambientAudio);
    this.renderer.resize(this.settings.highDpi);

    if (regenerateVisual || (prevTheme && prevTheme.id !== this.theme.id && !this.inLobby)) {
      this.terrain.renderVisual(this.theme);
    }
    saveSettings(this.settings);
    this.syncHud();
  }

  getGravity() {
    const base =
      this.settings.gravityMode === 'low'
        ? 390
        : this.settings.gravityMode === 'high'
          ? 760
          : 560;
    return base * this.activeBioEvent.gravMult;
  }

  getActiveNeuron() {
    return this.activeNeuron;
  }

  _spawnPortals(customSpots = null) {
    this.portals = [];
    if (!this.settings.synapseFeatures && !this.isTraining) return;
    let pAx, pAy, pBx, pBy;
    if (customSpots) {
      ({ pAx, pAy, pBx, pBy } = customSpots);
    } else {
      pAx = randRange(360, 680);
      pAy = Math.max(150, this.terrain.findSurfaceY(pAx, 40, this.waterLevel - 80) - 95);
      pBx = randRange(1320, 1640);
      pBy = Math.max(150, this.terrain.findSurfaceY(pBx, 40, this.waterLevel - 80) - 95);
    }
    const pA = new SynapticPortal(pAx, pAy, 'A', '#38f2d8');
    const pB = new SynapticPortal(pBx, pBy, 'B', '#fbbf24');
    pA.partner = pB;
    pB.partner = pA;
    this.portals = [pA, pB];
  }

  // ==================== TRAINING MODE ====================
  startTrainingMode() {
    this.inLobby = false;
    this.paused = false;
    this.running = true;
    this.isTraining = true;
    this.turnNumber = 1;
    this.matchTime = 0;
    this.suddenDeath = false;
    this.waterLevel = WORLD_HEIGHT - 58;
    this.activeBioEvent = BIO_EVENTS[0];
    this.overdriveArmed = false;
    this.drillTimer = 0;
    this.pendingStrikes = [];
    this.killFeed = [];
    this.lastPlayerShot = null;

    this.trainingStats = { hits: 0, destroyed: 0, bestDmg: 0 };
    this.trainingChecklist = {
      moved: false,
      jumped: false,
      hitTarget: false,
      switchedWeapon: false,
      triggeredNode: false,
    };

    this.projectiles = [];
    this.mines = [];
    this.crates = [];
    this.gravestones = [];
    this.particles.clear();

    this.terrain.generate('training', this.theme);

    const pIdx = clamp(this.settings.playerTeamIndex || 0, 0, TEAM_PRESETS.length - 1);
    const pPreset = TEAM_PRESETS[pIdx];
    const tPreset = TEAM_PRESETS[(pIdx + 1) % TEAM_PRESETS.length];

    const infiniteAmmo = {};
    for (const w of WEAPONS) infiniteAmmo[w.id] = Infinity;

    this.teams = [
      {
        index: 0,
        name: this.settings.playerTeamName.trim() || pPreset.name,
        color: pPreset.color,
        glow: pPreset.glow,
        core: pPreset.core,
        dark: pPreset.dark,
        crest: pPreset.crest,
        isBot: false,
        ammo: infiniteAmmo,
        charge: 100,
        nextNeuronCursor: 0,
        presetNames: pPreset.names,
      },
      {
        index: 1,
        name: 'Мишени',
        color: tPreset.color,
        glow: tPreset.glow,
        core: tPreset.core,
        dark: tPreset.dark,
        crest: tPreset.crest,
        isBot: true,
        ammo: {},
        charge: 0,
        nextNeuronCursor: 0,
        presetNames: ['Ближняя', 'Холм', 'Укрытие', 'Платформа', 'Остров'],
      },
    ];

    this.neurons = [];
    const startY = this.terrain.findSurfaceY(260, 40, this.waterLevel - 20);
    const playerNeuron = new Neuron({
      id: 'train_player',
      name: pPreset.names[0],
      teamIndex: 0,
      team: this.teams[0],
      x: 260,
      y: startY,
      hp: 200,
      role: NEURON_ROLES[0],
    });
    playerNeuron.facing = 1;
    playerNeuron.aimAngle = -0.52;
    this.neurons.push(playerNeuron);
    this.activeNeuron = playerNeuron;
    this.currentTeamIdx = 0;

    this._spawnTrainingTargets();
    this._spawnTrainingNodes();
    this._spawnPortals({ pAx: 485, pAy: 415, pBx: 1520, pBy: 350 });

    this.wind = 0;
    this.selectedWeaponId = 'bazooka';
    this.shotsLeftThisTurn = 1;
    this.phase = 'aiming';
    this.turnTimer = 999;

    this.camera.x = 580;
    this.camera.y = 510;
    this.camera.targetX = 580;
    this.camera.targetY = 510;
    this.camera.targetZoom = this.renderer.viewW < 700 ? 0.62 : 0.85;
    this.camera.zoom = this.camera.targetZoom;

    this.addKillFeed('🎯 Полигон: тащите экран для обзора карты, прицел ▲/▼ (или W/S), Пробел — огонь!');
    this._hideLobbyUI();
    this.syncHud();
  }

  _spawnTrainingTargets() {
    this.neurons = this.neurons.filter((n) => !n.isTargetDummy);
    const dummyTeam = this.teams[1];
    const spots = [
      { x: 540, startY: 40, name: 'Ближняя', hp: 50 },
      { x: 760, startY: 40, name: 'Холм', hp: 70 },
      { x: 1030, startY: 40, name: 'Платформа', hp: 60 },
      { x: 1130, startY: 450, name: 'Укрытие', hp: 80 },
      { x: 1650, startY: 40, name: 'Остров', hp: 90 },
    ];
    spots.forEach((sp, i) => {
      const sy = this.terrain.findSurfaceY(sp.x, sp.startY, this.waterLevel - 20);
      this.neurons.push(
        new Neuron({
          id: `dummy_${Date.now()}_${i}`,
          name: sp.name,
          teamIndex: 1,
          team: dummyTeam,
          x: sp.x,
          y: sy,
          hp: sp.hp,
          isTargetDummy: true,
        })
      );
    });
  }

  _spawnTrainingNodes() {
    this.synapseNodes = [];
    const nodeXs = [640, 990, 1560];
    for (const nx of nodeXs) {
      const ny = this.terrain.findSurfaceY(nx, 40, this.waterLevel - 40) + 18;
      this.synapseNodes.push(new SynapseNode(nx, ny));
    }
  }

  resetTrainingRange() {
    if (!this.isTraining) return;
    this.terrain.generate('training', this.theme);
    this.projectiles = [];
    this.mines = [];
    this.crates = [];
    this.particles.clear();
    const p = this.neurons.find((n) => !n.isTargetDummy);
    if (p) {
      p.alive = true;
      p.dying = false;
      p.hp = p.maxHp;
      p.x = 260;
      p.y = this.terrain.findSurfaceY(260, 40, this.waterLevel - 20);
      p.vx = 0;
      p.vy = 0;
      p.rope.active = false;
      this.activeNeuron = p;
    }
    this._spawnTrainingTargets();
    this._spawnTrainingNodes();
    this._spawnPortals({ pAx: 485, pAy: 415, pBx: 1520, pBy: 350 });
    this.teams[0].charge = 100;
    this.phase = 'aiming';
    this.camera.manualPan = false;
    this.focusOn(480, 510);
    this.addKillFeed('🔄 Полигон, мишени и порталы восстановлены!');
    this.syncHud();
  }

  cycleTrainingWind() {
    if (!this.isTraining) return;
    if (Math.abs(this.wind) < 5) {
      this.wind = 75;
      this.addKillFeed('💨 Ветер полигона: умеренный (→ 75)');
    } else if (this.wind > 0) {
      this.wind = -155;
      this.addKillFeed('🌪️ Ветер полигона: шторм (← 155)');
    } else {
      this.wind = 0;
      this.addKillFeed('🍃 Ветер полигона: штиль (0)');
    }
    this.syncHud();
  }

  onPlayerMoved(neuron) {
    this.camera.manualPan = false;
    if (this.isTraining && !neuron.isTargetDummy && !this.trainingChecklist.moved) {
      this.trainingChecklist.moved = true;
      this.syncHud();
    }
  }

  onTrainingTargetHit(dummy, dmg) {
    if (!this.isTraining) return;
    this.trainingStats.hits++;
    this.trainingStats.bestDmg = Math.max(this.trainingStats.bestDmg, dmg);
    this.trainingChecklist.hitTarget = true;
    this.syncHud();
  }

  onTrainingTargetDestroyed() {
    if (!this.isTraining) return;
    this.trainingStats.destroyed++;
    const remaining = this.neurons.filter((n) => n.isTargetDummy && n.alive && !n.dying).length;
    if (remaining === 0) {
      this.addKillFeed('🏆 Все мишени уничтожены! Новая волна...');
      this.audio.playVictory();
      setTimeout(() => {
        if (this.isTraining && !this.inLobby) {
          this._spawnTrainingTargets();
          this._spawnTrainingNodes();
          this.syncHud();
        }
      }, 1400);
    }
    this.syncHud();
  }

  onSynapseNodeTriggered() {
    if (this.isTraining && !this.trainingChecklist.triggeredNode) {
      this.trainingChecklist.triggeredNode = true;
      this.syncHud();
    }
  }

  // ==================== STANDARD BATTLE MATCH ====================
  startNewMatch() {
    this.inLobby = false;
    this.paused = false;
    this.running = true;
    this.isTraining = false;
    this.turnNumber = 0;
    this.matchTime = 0;
    this.suddenDeath = false;
    this.waterLevel = WORLD_HEIGHT - 58;
    this.activeBioEvent = BIO_EVENTS[0];
    this.overdriveArmed = false;
    this.drillTimer = 0;
    this.pendingStrikes = [];
    this.killFeed = [];
    this.lastPlayerShot = null;

    this.projectiles = [];
    this.mines = [];
    this.crates = [];
    this.gravestones = [];
    this.particles.clear();

    this.terrain.generate(this.settings.mapType, this.theme);

    this.teams = [];
    const pIdx = clamp(this.settings.playerTeamIndex || 0, 0, TEAM_PRESETS.length - 1);
    const orderedPresets = [
      TEAM_PRESETS[pIdx],
      ...TEAM_PRESETS.filter((_, idx) => idx !== pIdx),
    ];

    const totalTeams =
      this.settings.mode === 'hotseat'
        ? 2
        : clamp(1 + (this.settings.botTeams || 1), 2, 4);

    for (let i = 0; i < totalTeams; i++) {
      const preset = orderedPresets[i % orderedPresets.length];
      let isBot = false;
      if (this.settings.mode === 'bots') isBot = i > 0;
      else if (this.settings.mode === 'mixed') isBot = i >= 2;
      const ammo = {};
      for (const w of WEAPONS) ammo[w.id] = w.ammo;

      this.teams.push({
        index: i,
        name: i === 0 && this.settings.playerTeamName.trim() ? this.settings.playerTeamName.trim() : preset.name,
        color: preset.color,
        glow: preset.glow,
        core: preset.core,
        dark: preset.dark,
        crest: preset.crest,
        isBot,
        ammo,
        charge: 0,
        nextNeuronCursor: 0,
        presetNames: preset.names,
      });
    }

    const perTeam = clamp(this.settings.neuronsPerTeam || 4, 2, 6);
    const totalNeurons = totalTeams * perTeam;
    const spawns = this.terrain.findSpawnPoints(totalNeurons, this.waterLevel);
    this.neurons = [];
    let spIdx = 0;
    for (let nIdx = 0; nIdx < perTeam; nIdx++) {
      for (let tIdx = 0; tIdx < totalTeams; tIdx++) {
        const team = this.teams[tIdx];
        const sp = spawns[spIdx % spawns.length];
        spIdx++;
        this.neurons.push(
          new Neuron({
            id: `n_${tIdx}_${nIdx}`,
            name: team.presetNames[nIdx % team.presetNames.length],
            teamIndex: tIdx,
            team,
            x: sp.x,
            y: sp.y,
            hp: this.settings.startingHp || 100,
            role: NEURON_ROLES[nIdx % NEURON_ROLES.length],
          })
        );
      }
    }

    this.synapseNodes = [];
    if (this.settings.synapseFeatures) {
      const nodePts = this.terrain.findSynapseNodePoints(5, this.waterLevel);
      for (const pt of nodePts) this.synapseNodes.push(new SynapseNode(pt.x, pt.y));
    }
    this._spawnPortals();

    this.camera.x = WORLD_WIDTH * 0.5;
    this.camera.y = WORLD_HEIGHT * 0.5;
    this.camera.targetZoom = this.renderer.viewW < 700 ? 0.65 : 0.9;
    this.camera.zoom = this.camera.targetZoom;

    this.currentTeamIdx = -1;
    this.addKillFeed('🧠 Тащите карту для обзора врагов! Ходьба: ◀▶ / A-D, Прицел: ▲▼ / W-S.');
    this._hideLobbyUI();
    this.nextTurn();
  }

  returnToLobby() {
    this.inLobby = true;
    this.isTraining = false;
    this.paused = false;
    this.phase = 'lobby';
    this.audio.stopCharge();
    if (window.uiHooks) window.uiHooks.showLobby();
  }

  _hideLobbyUI() {
    if (window.uiHooks) window.uiHooks.hideLobby();
  }

  nextTurn() {
    this.audio.stopCharge();
    this.chargePower = 0;
    this.overdriveArmed = false;
    this.drillTimer = 0;
    this.lastTickSec = -1;
    this.camera.manualPan = false;

    if (this.isTraining) {
      let player = this.neurons.find((n) => !n.isTargetDummy);
      if (!player || !player.alive) {
        const sy = this.terrain.findSurfaceY(260, 40, this.waterLevel - 20);
        const pTeam = this.teams[0];
        player = new Neuron({
          id: `train_p_${Date.now()}`,
          name: pTeam.presetNames[0],
          teamIndex: 0,
          team: pTeam,
          x: 260,
          y: sy,
          hp: 200,
          role: NEURON_ROLES[0],
        });
        this.neurons.unshift(player);
        this.addKillFeed('✨ Тренировочный нейрон возрождён на старте.');
      }
      this.activeNeuron = player;
      this.shotsLeftThisTurn = WEAPON_BY_ID[this.selectedWeaponId].shotsPerTurn || 1;
      this.phase = 'aiming';
      this.turnTimer = 999;
      this.focusOn(player.x, player.y);
      this.syncHud();
      return;
    }

    const aliveTeamIndices = new Set(
      this.neurons.filter((n) => n.alive && !n.dying).map((n) => n.teamIndex)
    );
    if (aliveTeamIndices.size <= 1) {
      this._triggerGameOver([...aliveTeamIndices][0]);
      return;
    }

    this.turnNumber++;

    if (this.suddenDeath) {
      this.waterLevel = Math.max(260, this.waterLevel - 28);
      this.particles.spawnCallout(this.camera.x, this.waterLevel - 40, '⚠️ ПРИЛИВ ЛИКВОРА!', '#fb7165');
      this.addKillFeed('🌊 Внезапная смерть: уровень ликвора поднялся!');
    }

    if (this.settings.synapseFeatures && this.turnNumber > 1 && this.turnNumber % 3 === 1) {
      const nextEv = BIO_EVENTS[Math.floor(Math.random() * BIO_EVENTS.length)];
      this.activeBioEvent = nextEv;
      if (nextEv.id !== 'calm') {
        this.addKillFeed(`🧬 Био-событие: ${nextEv.name} — ${nextEv.desc}`);
      }
    }

    this._rollWind();

    const crateChance =
      this.settings.crateFrequency === 'frequent'
        ? 0.58
        : this.settings.crateFrequency === 'normal'
          ? 0.34
          : 0;
    if (this.turnNumber > 1 && this.crates.length < 3 && Math.random() < crateChance) {
      this._spawnCrate();
    }

    for (let step = 1; step <= this.teams.length; step++) {
      const candidate = (this.currentTeamIdx + step) % this.teams.length;
      if (aliveTeamIndices.has(candidate)) {
        this.currentTeamIdx = candidate;
        break;
      }
    }

    const team = this.teams[this.currentTeamIdx];
    const teamNeurons = this.neurons.filter(
      (n) => n.alive && !n.dying && n.teamIndex === this.currentTeamIdx
    );
    this.activeNeuron = teamNeurons[team.nextNeuronCursor % teamNeurons.length];
    team.nextNeuronCursor = (team.nextNeuronCursor + 1) % teamNeurons.length;

    const curW = WEAPON_BY_ID[this.selectedWeaponId];
    if (!curW || (team.ammo[curW.id] || 0) <= 0) {
      this.selectedWeaponId = 'bazooka';
    }
    this.shotsLeftThisTurn = WEAPON_BY_ID[this.selectedWeaponId].shotsPerTurn || 1;

    this.turnTimer = this.settings.turnTime || 35;
    this.phase = 'aiming';
    this.focusOn(this.activeNeuron.x, this.activeNeuron.y);

    if (team.isBot) this.botAI.startTurn(this.activeNeuron, this);
    else this.botAI.reset();

    if (window.uiHooks) window.uiHooks.announceTurn(team, this.activeNeuron);
    this.syncHud();
  }

  _rollWind() {
    if (this.settings.windMode === 'none') {
      this.wind = 0;
      return;
    }
    const maxW = this.settings.windMode === 'storm' ? 185 : 95;
    this.wind = randRange(-maxW, maxW) * this.activeBioEvent.windMult;
  }

  _spawnCrate() {
    const x = randRange(210, WORLD_WIDTH - 210);
    const y = this.terrain.isCavern ? 290 : 55;
    const roll = Math.random();
    const kind = roll < 0.42 ? 'medkit' : roll < 0.78 ? 'weapon' : 'overdrive';
    this.crates.push(new NeuroCrate(x, y, kind));
    this.addKillFeed('📦 Сброшена Нейро-капсула!');
  }

  selectWeapon(weaponId, silent = false) {
    if (!this.activeNeuron || this.phase !== 'aiming') return;
    const team = this.teams[this.activeNeuron.teamIndex];
    const w = WEAPON_BY_ID[weaponId];
    if (!w || (team.ammo[weaponId] || 0) <= 0) return;

    if (this.isTraining && weaponId !== this.selectedWeaponId) {
      this.trainingChecklist.switchedWeapon = true;
    }
    this.selectedWeaponId = weaponId;
    this.shotsLeftThisTurn = w.shotsPerTurn || 1;
    if (!silent) this.audio.playTick(false);
    this.syncHud();
  }

  activateOverdrive() {
    if (!this.settings.synapseFeatures && !this.isTraining) return;
    if (!this.activeNeuron || this.phase !== 'aiming') return;
    const team = this.teams[this.activeNeuron.teamIndex];
    if (team.charge < 100 || this.overdriveArmed) return;

    team.charge = this.isTraining ? 100 : 0;
    this.overdriveArmed = true;
    this.audio.playZap();
    this.particles.spawnBurst(this.activeNeuron.x, this.activeNeuron.y, '#fef08a', 24);
    this.particles.spawnCallout(this.activeNeuron.x, this.activeNeuron.y - 38, '⚡ ОВЕРДРАЙВ АКТИВЕН!', '#fef08a');
    this.addKillFeed(`⚡ ${this.activeNeuron.name} активировал ОВЕРДРАЙВ (+35% урона, без ветра)!`);
    this.syncHud();
  }

  beginCharge() {
    if (this.phase !== 'aiming' || !this.activeNeuron || this.activeNeuron.dying) return;
    const w = WEAPON_BY_ID[this.selectedWeaponId];
    if (!w) return;

    this.camera.manualPan = false;
    this.focusOn(this.activeNeuron.x, this.activeNeuron.y);

    if (w.category === 'utility_rope') {
      this._toggleRope();
      return;
    }
    if (w.category === 'target' || w.category === 'teleport') {
      this.particles.spawnCallout(this.activeNeuron.x, this.activeNeuron.y - 38, '🎯 Нажмите точку на карте!', w.color);
      return;
    }
    if (!w.chargeable) {
      this.fireCurrentWeapon(1.0);
      return;
    }

    this.phase = 'charging';
    this.chargePower = 0.08;
    this.audio.startCharge();
  }

  releaseCharge() {
    if (this.phase !== 'charging') return;
    this.audio.stopCharge();
    this.fireCurrentWeapon(clamp(this.chargePower, 0.1, 1.0));
  }

  _toggleRope() {
    const n = this.activeNeuron;
    if (!n) return;
    if (n.rope.active) {
      n.rope.active = false;
      n.vy -= 105;
      this.audio.playJump(false);
      return;
    }
    const team = this.teams[n.teamIndex];
    if ((team.ammo.rope || 0) <= 0) return;

    const ex = n.x + Math.cos(n.aimAngle) * n.rope.maxLength;
    const ey = n.y + Math.sin(n.aimAngle) * n.rope.maxLength;
    const hit = this.terrain.raycast(n.x, n.y, ex, ey, 3);
    if (hit.hit && hit.dist > 28) {
      if (Number.isFinite(team.ammo.rope)) team.ammo.rope--;
      n.rope.active = true;
      n.rope.ax = hit.x;
      n.rope.ay = hit.y;
      n.rope.length = Math.max(40, hit.dist - 6);
      n.grounded = false;
      this.audio.playRopeLatch();
      this.particles.spawnBurst(hit.x, hit.y, '#a7f3d0', 10);
      this.syncHud();
    } else {
      this.particles.spawnCallout(n.x, n.y - 34, 'Нет ткани в прицеле!', '#a7f3d0');
    }
  }

  fireCurrentWeapon(power) {
    const n = this.activeNeuron;
    if (!n || !n.alive || n.dying) return;
    const team = this.teams[n.teamIndex];
    const w = WEAPON_BY_ID[this.selectedWeaponId];
    if (!w || (team.ammo[w.id] || 0) <= 0) return;

    if (!team.isBot && w.chargeable) {
      this.lastPlayerShot = { angle: n.aimAngle, power };
    }

    n.rope.active = false;
    const muzzleX = n.x + Math.cos(n.aimAngle) * 19;
    const muzzleY = n.y + Math.sin(n.aimAngle) * 19;

    if (w.category === 'hitscan') {
      this.audio.playShotgun();
      const maxRange = 640;
      const ex = muzzleX + Math.cos(n.aimAngle) * maxRange;
      const ey = muzzleY + Math.sin(n.aimAngle) * maxRange;

      let hitX = ex;
      let hitY = ey;
      let hitNeuron = null;
      const steps = 160;
      for (let i = 1; i <= steps; i++) {
        const px = lerp(muzzleX, ex, i / steps);
        const py = lerp(muzzleY, ey, i / steps);
        if (this.terrain.isSolid(px, py)) {
          hitX = px;
          hitY = py;
          break;
        }
        for (const other of this.neurons) {
          if (!other.alive || other.dying || other === n) continue;
          if (Math.hypot(px - other.x, py - other.y) < other.radius + 3) {
            hitX = px;
            hitY = py;
            hitNeuron = other;
            break;
          }
        }
        if (hitNeuron) break;
      }

      this.particles.spawnLightning(muzzleX, muzzleY, hitX, hitY, this.overdriveArmed ? '#fef08a' : w.color);
      const sensoryBoost = hitNeuron && n.role && n.role.id === 'sensory' ? 1.2 : 1.0;
      const dmg = w.damage * (this.overdriveArmed ? 1.35 : 1) * this.activeBioEvent.dmgMult * sensoryBoost;
      this.explode(hitX, hitY, w.blastRadius, dmg, w.knockback, n, {
        color: w.color,
        overdrive: this.overdriveArmed,
        directHit: !!hitNeuron,
      });

      this.shotsLeftThisTurn--;
      if (this.shotsLeftThisTurn <= 0) {
        this.overdriveArmed = false;
        this._enterRetreat(this.isTraining ? 0 : w.retreatSec);
      } else {
        this.phase = 'aiming';
        this.particles.spawnCallout(n.x, n.y - 36, 'ОСТАЛСЯ 1 ВЫСТРЕЛ', '#fde047');
      }
      this.syncHud();
      return;
    }

    if (w.category === 'mine') {
      if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;
      const mine = new BioMine(n.x + n.facing * 12, n.y + 4, n);
      mine.vx = n.facing * 45;
      mine.vy = -40;
      this.mines.push(mine);
      this.audio.playBounce(0.6);
      this._enterRetreat(this.isTraining ? 0 : w.retreatSec);
      this.syncHud();
      return;
    }

    if (w.category === 'drill') {
      if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;
      this.drillTimer = 1.05;
      this.drillAngle = n.aimAngle;
      this.phase = 'firing';
      this.audio.playLaunch(0.8);
      this.syncHud();
      return;
    }

    if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;

    const speed = lerp(w.minSpeed, w.maxSpeed, power);
    const proj = new Projectile({
      type: w.id,
      x: muzzleX,
      y: muzzleY,
      vx: Math.cos(n.aimAngle) * speed,
      vy: Math.sin(n.aimAngle) * speed,
      owner: n,
      weapon: w,
      fuse: this.grenadeFuse,
      overdrive: this.overdriveArmed,
    });
    this.projectiles.push(proj);
    this.overdriveArmed = false;
    this.audio.playLaunch(power);
    this.particles.spawnBurst(muzzleX, muzzleY, w.color, 8, this.settings.particlesMult);
    this.phase = 'firing';
    this.camera.manualPan = false;
    this.syncHud();
  }

  fireTargetWeapon(wx, wy) {
    const n = this.activeNeuron;
    if (!n || this.phase !== 'aiming') return;
    const team = this.teams[n.teamIndex];
    const w = WEAPON_BY_ID[this.selectedWeaponId];
    if (!w || (team.ammo[w.id] || 0) <= 0) return;

    if (w.category === 'teleport') {
      if (wy >= this.waterLevel - 20 || this.terrain.isSolid(wx, wy) || this.terrain.isSolid(wx, wy + 8)) {
        this.particles.spawnCallout(wx, wy - 16, 'ЗАНЯТО ТКАНЬЮ!', '#fb7165');
        return;
      }
      if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;
      this.particles.spawnBurst(n.x, n.y, '#67e8f9', 22);
      n.x = clamp(wx, 30, WORLD_WIDTH - 30);
      n.y = clamp(wy, 30, this.waterLevel - 24);
      n.vx = 0;
      n.vy = 0;
      n.grounded = false;
      this.audio.playZap();
      this.particles.spawnBurst(n.x, n.y, '#67e8f9', 26);
      this.camera.manualPan = false;
      this.focusOn(n.x, n.y);
      this.phase = this.isTraining ? 'aiming' : 'resolving';
      this.resolveGrace = 0.85;
      this.resolveElapsed = 0;
      this.syncHud();
      return;
    }

    if (w.category === 'target') {
      if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;
      this.audio.playZap();
      const count = w.strikeCount || 5;
      this.pendingStrikes = [];
      for (let i = 0; i < count; i++) {
        this.pendingStrikes.push({
          delay: i * 0.14,
          x: clamp(wx + (i - (count - 1) * 0.5) * 38, 60, WORLD_WIDTH - 60),
          y: 12,
          vx: (this.overdriveArmed ? 0 : this.wind * 0.25) + 45,
          vy: 280,
          owner: n,
          weapon: w,
          overdrive: this.overdriveArmed,
        });
      }
      this.overdriveArmed = false;
      this.phase = 'firing';
      this.camera.manualPan = false;
      this.focusOn(wx, Math.max(200, wy - 100));
      this.syncHud();
    }
  }

  _enterRetreat(seconds) {
    if (this.isTraining) {
      this.phase = 'resolving';
      this.resolveGrace = 0.4;
      this.resolveElapsed = 0;
      return;
    }
    if (seconds > 0 && this.activeNeuron && this.activeNeuron.alive && !this.activeNeuron.dying) {
      this.phase = 'retreat';
      this.retreatTimer = seconds;
      if (this.teams[this.activeNeuron.teamIndex].isBot) {
        this.retreatTimer = Math.min(1.4, seconds);
      }
    } else {
      this.phase = 'resolving';
      this.resolveGrace = 0.8;
      this.resolveElapsed = 0;
    }
  }

  endTurnEarly() {
    this.phase = 'resolving';
    this.resolveGrace = 0.5;
    this.resolveElapsed = 0;
  }

  explode(x, y, radius, maxDamage, knockback, owner, opts = {}) {
    const color = opts.color || '#38f2d8';
    const scale = clamp(radius / 56, 0.45, 2.2);

    this.terrain.carveCrater(x, y, radius, this.theme);
    this.audio.playExplosion(scale);
    this.particles.spawnExplosion(x, y, radius, color, this.theme, this.settings.particlesMult);

    if (this.settings.shakeAndSlowmo) {
      this.camera.shakeMag = Math.max(this.camera.shakeMag, clamp(radius * 0.22, 4, 24));
      if (opts.isSupernova || opts.overdrive || (opts.directHit && maxDamage >= 40)) {
        this.hitStopTimer = 0.055;
        this.slowMoTimer = opts.isSupernova ? 0.55 : 0.25;
      }
    }

    let hits = 0;
    let totalEnemyDamage = 0;

    for (const n of this.neurons) {
      if (!n.alive || n.dying) continue;
      const d = Math.hypot(n.x - x, n.y - y);
      const effR = radius + n.radius + 14;
      if (d < effR) {
        const falloff = clamp(1 - (d / effR) * 0.78, 0.18, 1);
        const dmg = maxDamage * falloff;
        n.damage(dmg, this);

        const ang = Math.atan2(n.y - y - 10, n.x - x);
        const kb = knockback * falloff;
        n.applyImpulse(Math.cos(ang) * kb, Math.sin(ang) * kb - kb * 0.35, true);

        hits++;
        if (owner && n.teamIndex !== owner.teamIndex) totalEnemyDamage += dmg;
      }
    }

    if ((this.settings.synapseFeatures || this.isTraining) && !opts.isDeathBlast) {
      for (const node of this.synapseNodes) {
        if (node.active && Math.hypot(node.x - x, node.y - y) < radius + 26) {
          node.trigger(this, owner);
        }
      }
    }

    for (const m of this.mines) {
      if (!m.alive) continue;
      const d = Math.hypot(m.x - x, m.y - y);
      if (d < radius + 26) {
        const ang = Math.atan2(m.y - y - 8, m.x - x);
        m.vx += Math.cos(ang) * 240;
        m.vy += Math.sin(ang) * 240 - 120;
        m.triggered = true;
        m.fuse = Math.min(m.fuse, 0.55);
      }
    }

    if (owner && totalEnemyDamage > 0) {
      const team = this.teams[owner.teamIndex];
      const resMult = owner.role && owner.role.id === 'resonator' ? 1.45 : 1.0;
      if (this.settings.synapseFeatures || this.isTraining) {
        team.charge = Math.min(100, team.charge + Math.round(totalEnemyDamage * 0.65 * resMult));
      }
      if (hits >= 2) {
        this.particles.spawnCallout(x, y - 48, `🔥 МУЛЬТИ-УДАР ×${hits}!`, '#fbbf24');
      } else if (opts.directHit) {
        this.particles.spawnCallout(x, y - 42, '🎯 ПРЯМОЕ ПОПАДАНИЕ!', '#fef08a');
        if (Math.random() < 0.55) {
          owner.say(TAUNTS[Math.floor(Math.random() * TAUNTS.length)], 2.0);
        }
      }
    }
    this.syncHud();
  }

  spawnGravestone(neuron) {
    this.gravestones.push({
      x: neuron.x,
      y: neuron.y + 4,
      color: neuron.team.color,
      name: neuron.name,
    });
    this.addKillFeed(`💀 ${neuron.name} (${neuron.team.name}) рассыпался на импульсы!`);
  }

  addKillFeed(msg) {
    this.killFeed.unshift({ msg, time: performance.now() });
    if (this.killFeed.length > 5) this.killFeed.pop();
    if (window.uiHooks) window.uiHooks.updateKillFeed(this.killFeed);
  }

  focusOn(x, y) {
    this.camera.targetX = clamp(x, 120, WORLD_WIDTH - 120);
    this.camera.targetY = clamp(y, 100, WORLD_HEIGHT - 100);
  }

  _triggerGameOver(winnerTeamIndex) {
    this.phase = 'game_over';
    this.audio.playVictory();
    const winner = winnerTeamIndex !== undefined ? this.teams[winnerTeamIndex] : null;
    if (window.uiHooks) window.uiHooks.showVictory(winner, this.teams, this.neurons, this.turnNumber);
  }

  _step(dt) {
    if (this.inLobby || this.paused) return;

    if (this.hitStopTimer > 0) {
      this.hitStopTimer -= dt;
      return;
    }

    let simDt = dt;
    if (this.slowMoTimer > 0) {
      this.slowMoTimer -= dt;
      simDt = dt * 0.42;
    }

    if (this.phase !== 'game_over' && !this.isTraining) {
      this.matchTime += simDt;
      if (
        !this.suddenDeath &&
        this.settings.suddenDeathSec > 0 &&
        this.matchTime >= this.settings.suddenDeathSec
      ) {
        this.suddenDeath = true;
        this.audio.playChoir();
        this.addKillFeed('🚨 ВНЕЗАПНАЯ СМЕРТЬ! Ликвор начинает стремительно подниматься!');
        if (window.uiHooks) window.uiHooks.announceSuddenDeath();
      }
    }

    for (let i = this.pendingStrikes.length - 1; i >= 0; i--) {
      const st = this.pendingStrikes[i];
      st.delay -= simDt;
      if (st.delay <= 0) {
        this.projectiles.push(
          new Projectile({
            type: 'airstrike',
            x: st.x,
            y: st.y,
            vx: st.vx,
            vy: st.vy,
            owner: st.owner,
            weapon: st.weapon,
            overdrive: st.overdrive,
          })
        );
        this.audio.playLaunch(0.5);
        this.pendingStrikes.splice(i, 1);
      }
    }

    if (this.drillTimer > 0 && this.activeNeuron && this.activeNeuron.alive) {
      this.drillTimer -= simDt;
      const n = this.activeNeuron;
      const dx = Math.cos(this.drillAngle);
      const dy = Math.sin(this.drillAngle);
      n.x = clamp(n.x + dx * 105 * simDt, 28, WORLD_WIDTH - 28);
      n.y = clamp(n.y + dy * 105 * simDt, 28, this.waterLevel - 14);
      n.vx = 0;
      n.vy = 0;
      this.terrain.carveCrater(n.x + dx * 12, n.y + dy * 12, 22, this.theme);
      if (Math.random() < 0.7) {
        this.particles.spawnSpark(
          n.x + dx * 14,
          n.y + dy * 14,
          -dx * 120 + randRange(-50, 50),
          -dy * 120 + randRange(-50, 50),
          '#f472b6',
          3.5,
          0.35
        );
      }
      if (this.drillTimer <= 0) this._enterRetreat(2.5);
    }

    let activeInput = null;
    const active = this.activeNeuron;
    if (
      active &&
      active.alive &&
      !active.dying &&
      (this.phase === 'aiming' || this.phase === 'charging' || this.phase === 'retreat')
    ) {
      const team = this.teams[active.teamIndex];
      if (team.isBot) {
        if (this.phase === 'aiming' || this.phase === 'charging') {
          activeInput = this.botAI.update(simDt, active, this);
        }
      } else {
        const fine = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
        activeInput = {
          left: this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.virtualInput.left,
          right: this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.virtualInput.right,
          up: this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.virtualInput.up,
          down: this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.virtualInput.down,
          charging: this.phase === 'charging',
        };
        if (!active.rope.active) {
          const aimSpeed = fine ? 0.42 : 1.35;
          if (activeInput.up) {
            this.camera.manualPan = false;
            this._adjustAim(active, -aimSpeed * simDt);
          }
          if (activeInput.down) {
            this.camera.manualPan = false;
            this._adjustAim(active, aimSpeed * simDt);
          }
        }
      }
    }

    if (this.phase === 'charging') {
      this.chargePower += simDt * 0.56;
      if (this.chargePower >= 1.0) {
        this.chargePower = 1.0;
        this.releaseCharge();
      }
    }

    if (!this.isTraining) {
      if (this.phase === 'aiming' || this.phase === 'charging') {
        this.turnTimer -= simDt;
        const ceilSec = Math.ceil(this.turnTimer);
        if (ceilSec <= 5 && ceilSec > 0 && ceilSec !== this.lastTickSec) {
          this.lastTickSec = ceilSec;
          this.audio.playTick(ceilSec <= 2);
        }
        if (this.turnTimer <= 0) {
          this.turnTimer = 0;
          if (this.phase === 'charging') this.releaseCharge();
          else {
            this.phase = 'resolving';
            this.resolveGrace = 0.55;
            this.resolveElapsed = 0;
          }
        }
      } else if (this.phase === 'retreat') {
        this.retreatTimer -= simDt;
        if (this.retreatTimer <= 0) {
          this.phase = 'resolving';
          this.resolveGrace = 0.6;
          this.resolveElapsed = 0;
        }
      }
    }

    for (const n of this.neurons) n.update(simDt, this, n === active ? activeInput : null);
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      this.projectiles[i].update(simDt, this);
      if (!this.projectiles[i].alive) this.projectiles.splice(i, 1);
    }
    for (let i = this.mines.length - 1; i >= 0; i--) {
      this.mines[i].update(simDt, this);
      if (!this.mines[i].alive) this.mines.splice(i, 1);
    }
    for (let i = this.crates.length - 1; i >= 0; i--) {
      this.crates[i].update(simDt, this);
      if (!this.crates[i].alive) this.crates.splice(i, 1);
    }
    for (const node of this.synapseNodes) node.update(simDt);
    for (const portal of this.portals) portal.update(simDt);
    this.particles.update(simDt, this.getGravity());

    if (
      this.phase === 'firing' &&
      this.projectiles.length === 0 &&
      this.pendingStrikes.length === 0 &&
      this.drillTimer <= 0
    ) {
      const w = WEAPON_BY_ID[this.selectedWeaponId];
      if (!this.isTraining && active && active.alive && !active.dying && w && w.retreatSec > 0 && !active.tumbling) {
        this._enterRetreat(w.retreatSec);
      } else {
        this.phase = 'resolving';
        this.resolveGrace = this.isTraining ? 0.35 : 0.75;
        this.resolveElapsed = 0;
      }
    }

    if (this.phase === 'resolving') {
      this.resolveElapsed = (this.resolveElapsed || 0) + simDt;
      const anyActiveMine = this.mines.some((m) => m.triggered);
      const anyMoving = this.neurons.some((n) => !n.isSettled());
      const maxResolve = this.isTraining ? 1.8 : 4.2;
      if (
        (this.projectiles.length === 0 && !anyActiveMine && !anyMoving) ||
        (this.projectiles.length === 0 && !anyActiveMine && this.resolveElapsed >= maxResolve)
      ) {
        this.resolveGrace -= simDt;
        if (this.resolveGrace <= 0 || this.resolveElapsed >= maxResolve) {
          this.resolveElapsed = 0;
          this.nextTurn();
        }
      } else {
        this.resolveGrace = Math.max(this.resolveGrace, 0.3);
      }
    }

    this._updateCamera(dt);

    this._hudSyncAcc += dt;
    if (this._hudSyncAcc >= 0.12) {
      this._hudSyncAcc = 0;
      this.syncHud();
    }
  }

  _adjustAim(neuron, delta) {
    const upDown = Math.sin(neuron.aimAngle);
    const curElev = Math.asin(clamp(upDown, -0.99, 0.99));
    const nextElev = clamp(curElev + delta, -1.48, 1.35);
    neuron.aimAngle = neuron.facing === 1 ? nextElev : Math.PI - nextElev;
  }

  _updateCamera(dt) {
    const cam = this.camera;

    if (!cam.manualPan) {
      if (this.projectiles.length > 0) {
        const p = this.projectiles[0];
        this.focusOn(p.x, p.y);
      } else if (this.activeNeuron && this.activeNeuron.alive) {
        this.focusOn(this.activeNeuron.x, this.activeNeuron.y);
      }
    }

    const smooth = 1 - Math.exp(-dt * 6.5);
    cam.x = lerp(cam.x, cam.targetX, smooth);
    cam.y = lerp(cam.y, cam.targetY, smooth);
    cam.zoom = lerp(cam.zoom, cam.targetZoom, 1 - Math.exp(-dt * 8));

    const halfW = (this.renderer.viewW * 0.5) / cam.zoom;
    const halfH = (this.renderer.viewH * 0.5) / cam.zoom;
    if (WORLD_WIDTH > halfW * 2) {
      cam.x = clamp(cam.x, halfW - 60, WORLD_WIDTH - halfW + 60);
    } else {
      cam.x = WORLD_WIDTH * 0.5;
    }
    if (WORLD_HEIGHT > halfH * 2) {
      cam.y = clamp(cam.y, halfH - 40, WORLD_HEIGHT - halfH + 60);
    } else {
      cam.y = WORLD_HEIGHT * 0.5;
    }

    if (cam.shakeMag > 0.1) {
      cam.shakeX = (Math.random() * 2 - 1) * cam.shakeMag;
      cam.shakeY = (Math.random() * 2 - 1) * cam.shakeMag;
      cam.shakeMag *= Math.pow(0.015, dt);
    } else {
      cam.shakeMag = 0;
      cam.shakeX = 0;
      cam.shakeY = 0;
    }
  }

  screenToWorld(sx, sy) {
    const cam = this.camera;
    return {
      x: (sx - this.renderer.viewW * 0.5) / cam.zoom + cam.x,
      y: (sy - this.renderer.viewH * 0.5) / cam.zoom + cam.y,
    };
  }

  triggerJump(backflip = false) {
    const n = this.activeNeuron;
    if (!n || !n.alive || n.dying || this.paused || this.inLobby) return;
    if (this.teams[n.teamIndex].isBot) return;
    if (this.phase !== 'aiming' && this.phase !== 'retreat') return;

    this.camera.manualPan = false;
    if (this.isTraining) {
      this.trainingChecklist.jumped = true;
      this.syncHud();
    }

    if (n.rope.active) {
      n.rope.active = false;
      n.vy -= 120;
      this.audio.playJump(false);
      return;
    }

    if (!n.grounded || n.tumbling) return;
    const jumpMult = !n.isTargetDummy && n.role && n.role.id === 'motor' ? 1.12 : 1.0;
    n.grounded = false;
    n.squashX = 0.78;
    n.squashY = 1.28;
    if (backflip) {
      n.vx = -n.facing * 98 * jumpMult;
      n.vy = -420 * jumpMult;
      n.tumbleSpin = -n.facing * 11;
      n.tumbleAngle = -n.facing * 0.4;
      this.audio.playJump(true);
    } else {
      n.vx = n.facing * 182 * jumpMult;
      n.vy = -328 * jumpMult;
      this.audio.playJump(false);
    }
  }

  _bindInputs() {
    window.addEventListener('resize', () => this.renderer.resize(this.settings.highDpi));

    window.addEventListener('keydown', (e) => {
      if (this.inLobby) return;
      if (document.querySelector('.modal-overlay:not([hidden])')) {
        if (e.code === 'Escape' && window.uiHooks) window.uiHooks.closeTopModal();
        return;
      }

      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) {
        e.preventDefault();
      }
      this.keys.add(e.code);

      if (e.code === 'KeyP' || e.code === 'Escape') {
        if (window.uiHooks) window.uiHooks.togglePause();
        return;
      }
      if (this.paused) return;

      if (e.code === 'Tab' || e.code === 'KeyB') {
        if (window.uiHooks) window.uiHooks.toggleArsenal();
        return;
      }
      if (e.code === 'KeyC') {
        this.camera.manualPan = false;
        if (this.activeNeuron) this.focusOn(this.activeNeuron.x, this.activeNeuron.y);
        return;
      }
      if (e.code === 'KeyF') {
        this.activateOverdrive();
        return;
      }
      if (e.code === 'Enter' || e.code === 'KeyQ') {
        this.triggerJump(false);
        return;
      }
      if (e.code === 'Backspace' || e.code === 'KeyE') {
        this.triggerJump(true);
        return;
      }

      if (e.code.startsWith('Digit')) {
        const d = parseInt(e.code.replace('Digit', ''), 10);
        if (d >= 1 && d <= 5) {
          this.grenadeFuse = d;
          this.audio.playTick(false);
          this.syncHud();
        }
      }

      if (e.code === 'Space' && !e.repeat) {
        const active = this.activeNeuron;
        if (active && !this.teams[active.teamIndex].isBot) {
          this.beginCharge();
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      if (e.code === 'Space' && this.phase === 'charging') {
        const active = this.activeNeuron;
        if (active && !this.teams[active.teamIndex].isBot) {
          this.releaseCharge();
        }
      }
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.virtualInput.left = false;
      this.virtualInput.right = false;
      this.virtualInput.up = false;
      this.virtualInput.down = false;
      this.activePointers.clear();
      this.isPanning = false;
    });

    // FREE CAMERA DRAG-PAN & PINCH-ZOOM ON CANVAS!
    // Aiming stays cleanly on ▲/▼ and W/S so scouting enemies never ruins your aim!
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.inLobby || this.paused) return;
      if (document.activeElement && document.activeElement !== document.body) {
        document.activeElement.blur();
      }
      this.canvas.setPointerCapture?.(e.pointerId);
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      this.activePointers.set(e.pointerId, { sx, sy });

      // Pinch zoom start (2 fingers on mobile/tablet!)
      if (this.activePointers.size === 2) {
        const pts = [...this.activePointers.values()];
        this.pinchStartDist = Math.hypot(pts[1].sx - pts[0].sx, pts[1].sy - pts[0].sy) || 1;
        this.pinchStartZoom = this.camera.targetZoom;
        this.isPanning = false;
        return;
      }

      // Minimap click -> instant jump camera
      if (
        this.minimapRect &&
        sx >= this.minimapRect.x &&
        sx <= this.minimapRect.x + this.minimapRect.w &&
        sy >= this.minimapRect.y &&
        sy <= this.minimapRect.y + this.minimapRect.h
      ) {
        const wx = ((sx - this.minimapRect.x) / this.minimapRect.w) * WORLD_WIDTH;
        const wy = ((sy - this.minimapRect.y) / this.minimapRect.h) * WORLD_HEIGHT;
        this.camera.manualPan = true;
        this.focusOn(wx, wy);
        return;
      }

      this.mouseScreen = { sx, sy };
      this.mouseWorld = this.screenToWorld(sx, sy);

      // Start free camera panning on ANY drag!
      this.isPanning = true;
      this.panStart = {
        sx,
        sy,
        cx: this.camera.x,
        cy: this.camera.y,
        moved: false,
      };
      this.canvas.style.cursor = 'grabbing';
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (this.inLobby || this.paused) return;
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      this.mouseScreen = { sx, sy };
      this.mouseWorld = this.screenToWorld(sx, sy);

      if (this.activePointers.has(e.pointerId)) {
        this.activePointers.set(e.pointerId, { sx, sy });
      }

      // 2-finger pinch zoom
      if (this.activePointers.size === 2) {
        const pts = [...this.activePointers.values()];
        const d = Math.hypot(pts[1].sx - pts[0].sx, pts[1].sy - pts[0].sy);
        this.camera.targetZoom = clamp(this.pinchStartZoom * (d / this.pinchStartDist), 0.45, 1.85);
        return;
      }

      if (this.isPanning && this.panStart) {
        const dx = sx - this.panStart.sx;
        const dy = sy - this.panStart.sy;
        if (Math.hypot(dx, dy) > 5) {
          this.panStart.moved = true;
          this.camera.manualPan = true;
          this.camera.targetX = clamp(this.panStart.cx - dx / this.camera.zoom, 80, WORLD_WIDTH - 80);
          this.camera.targetY = clamp(this.panStart.cy - dy / this.camera.zoom, 60, WORLD_HEIGHT - 60);
        }
      }
    });

    const endPointer = (e) => {
      const wasTap = this.isPanning && this.panStart && !this.panStart.moved;
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size === 0) {
        this.isPanning = false;
        this.canvas.style.cursor = 'grab';
      }

      // Clean tap (no drag) triggers map-targeted weapons (Air Strike / Teleport)!
      if (wasTap && !this.inLobby && !this.paused) {
        const active = this.activeNeuron;
        if (active && !this.teams[active.teamIndex].isBot && this.phase === 'aiming') {
          const w = WEAPON_BY_ID[this.selectedWeaponId];
          if (w && (w.category === 'target' || w.category === 'teleport') && this.mouseWorld) {
            this.fireTargetWeapon(this.mouseWorld.x, this.mouseWorld.y);
          }
        }
      }
      this.panStart = null;
    };

    this.canvas.addEventListener('pointerup', endPointer);
    this.canvas.addEventListener('pointercancel', endPointer);
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        if (this.inLobby || this.paused) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        this.camera.targetZoom = clamp(this.camera.targetZoom * factor, 0.45, 1.85);
      },
      { passive: false }
    );
  }

  syncHud() {
    if (window.uiHooks) window.uiHooks.syncHud(this);
  }

  _startLoop() {
    const tick = (now) => {
      const rawDt = Math.min(0.05, (now - this._lastFrame) / 1000);
      this._lastFrame = now;

      if (!this.inLobby && !this.paused) {
        this._acc += rawDt;
        let safety = 0;
        while (this._acc >= FIXED_DT && safety < 5) {
          this._step(FIXED_DT);
          this._acc -= FIXED_DT;
          safety++;
        }
      }

      if (!this.inLobby) this.renderer.render(this, rawDt);
      else this._renderLobbyBackdrop(rawDt);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  _renderLobbyBackdrop(dt) {
    const ctx = this.renderer.ctx;
    this.renderer.time += dt;
    ctx.save();
    ctx.scale(this.renderer.dpr, this.renderer.dpr);
    const bgGrad = ctx.createLinearGradient(0, 0, 0, this.renderer.viewH);
    bgGrad.addColorStop(0, this.theme.bgTop);
    bgGrad.addColorStop(0.55, this.theme.bgMid);
    bgGrad.addColorStop(1, this.theme.bgBot);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, this.renderer.viewW, this.renderer.viewH);
    this.camera.x = WORLD_WIDTH * 0.5 + Math.sin(this.renderer.time * 0.18) * 180;
    this.camera.y = WORLD_HEIGHT * 0.48 + Math.cos(this.renderer.time * 0.14) * 60;
    this.renderer._drawDistantCorticalSilhouettes(ctx, this, this.theme);
    this.renderer._drawAmbientWeb(ctx, this, this.theme, dt);
    ctx.restore();
  }
}
