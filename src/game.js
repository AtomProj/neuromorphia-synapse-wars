// ============================================================================
// NEUROMORPHIA: NEURONS (Нейронс) — 21 Weapons, Co-op/PvP Sync & Telemetry Engine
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
    this.sheeps = [];
    this.monoliths = [];
    this.crates = [];
    this.synapseNodes = [];
    this.portals = [];
    this.gravestones = [];
    this.killFeed = [];
    this._pairBumpCooldowns = new Map();
    this._tabHidden = false;

    this.running = false;
    this.paused = false;
    this.inLobby = true;
    this.isTraining = false;

    // Online multiplayer state
    this.isOnline = false;
    this.onlineRoom = null;
    this.localUid = null;
    this.isOnlineHost = false;
    this.waitingRemoteTurn = false;
    this.onlineTurnSeq = 0;
    this.appliedTurnSeqs = new Set();
    this.pendingRemoteTurn = null;
    this.onlineSettleSent = false;
    this.onlineConfirmSent = false;
    this._actionPromise = null;
    this._finishingTurn = false;
    this.pendingSecondShotAngle = null;

    // Match telemetry (for profile XP, match logs & future adaptive AI datasets)
    this.matchSeed = 0;
    this.soloSessionId = null;
    this.turnStartPos = null;
    this.turnDamage = 0;
    this.turnKills = 0;
    this.turnPortalUsed = false;
    this.turnWeaponUsed = null;
    this.turnAimUsed = 0;
    this.turnPowerUsed = 0;
    this.turnTargetUsed = null;
    this.turnOverdriveUsed = false;
    this.turnActionSent = false;
    this.turnExtraShotAngle = null;
    this.soloStats = { damage: 0, shots: 0, hits: 0, weaponCounts: {}, turnSummary: [] };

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
    this.visualWaterLevel = WORLD_HEIGHT - 58;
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
    this.pendingFlames = [];
    this.pendingHerd = [];
    this.armageddonFlash = 0;
    this.homingTarget = null;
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
    const mode = this.isOnline && this.onlineRoom?.settings ? this.onlineRoom.settings.gravityMode : this.settings.gravityMode;
    const base = mode === 'low' ? 390 : mode === 'high' ? 760 : 560;
    return base * this.activeBioEvent.gravMult;
  }

  getActiveNeuron() {
    return this.activeNeuron;
  }

  isLocalHumanTurn() {
    const n = this.activeNeuron;
    if (!n || !n.alive || n.dying) return false;
    const team = this.teams[n.teamIndex];
    if (!team || team.isBot) return false;
    if (this.isOnline) {
      return Boolean(this.localUid && team.ownerUid === this.localUid);
    }
    return true;
  }

  isLocalControllerForActive() {
    const n = this.activeNeuron;
    if (!n) return false;
    const team = this.teams[n.teamIndex];
    if (!team) return false;
    if (!this.isOnline) return !team.isBot;
    return team.isBot ? this.isOnlineHost : team.ownerUid === this.localUid;
  }

  _activeSetting(key) {
    if (this.isOnline && this.onlineRoom?.settings && this.onlineRoom.settings[key] !== undefined) {
      return this.onlineRoom.settings[key];
    }
    return this.settings[key];
  }

  _resetTurnTelemetry() {
    this.turnStartPos = this.activeNeuron
      ? { x: Math.round(this.activeNeuron.x), y: Math.round(this.activeNeuron.y) }
      : null;
    this.turnDamage = 0;
    this.turnKills = 0;
    this.turnPortalUsed = false;
    this.turnWeaponUsed = null;
    this.turnAimUsed = this.activeNeuron ? this.activeNeuron.aimAngle : -0.5;
    this.turnPowerUsed = 0;
    this.turnTargetUsed = null;
    this.turnOverdriveUsed = false;
    this.turnActionSent = false;
  }

  recordTurnDamage(dmg, attacker) {
    if (!attacker || attacker.isTargetDummy) return;
    const team = this.teams[attacker.teamIndex];
    if (!team) return;
    this.turnDamage += Math.round(dmg);
    if (!this.isOnline && !this.isTraining && !team.isBot) {
      this.soloStats.damage += Math.round(dmg);
    }
  }

  recordTurnKill(attacker) {
    if (!attacker || attacker.isTargetDummy) return;
    this.turnKills += 1;
  }

  recordTurnPortal() {
    this.turnPortalUsed = true;
  }

  _spawnPortals(customSpots = null) {
    this.portals = [];
    if (!this._activeSetting('synapseFeatures') && !this.isTraining) return;
    let pAx, pAy, pBx, pBy;
    if (customSpots) {
      ({ pAx, pAy, pBx, pBy } = customSpots);
    } else {
      const a = this.terrain.findOpenAirPoint(300, 740, this.waterLevel, 28);
      const b = this.terrain.findOpenAirPoint(1260, 1700, this.waterLevel, 28);
      pAx = a.x;
      pAy = a.y;
      pBx = b.x;
      pBy = b.y;
    }
    const pA = new SynapticPortal(pAx, pAy, 'A', '#38f2d8');
    const pB = new SynapticPortal(pBx, pBy, 'B', '#fbbf24');
    pA.partner = pB;
    pB.partner = pA;
    this.portals = [pA, pB];
  }

  // ==================== TRAINING MODE ====================
  startTrainingMode() {
    this._leaveOnlineIfNeeded();
    setActiveRng(Math.random);
    this.inLobby = false;
    this.paused = false;
    this.running = true;
    this.isTraining = true;
    this.isOnline = false;
    this.onlineRoom = null;
    this.turnNumber = 1;
    this.matchTime = 0;
    this.suddenDeath = false;
    this.waterLevel = WORLD_HEIGHT - 58;
    this.visualWaterLevel = this.waterLevel;
    this.activeBioEvent = BIO_EVENTS[0];
    this.overdriveArmed = false;
    this.drillTimer = 0;
    this.pendingStrikes = [];
    this.pendingFlames = [];
    this.pendingHerd = [];
    this.armageddonFlash = 0;
    this.homingTarget = null;
    this.killFeed = [];
    this.lastPlayerShot = null;
    this._pairBumpCooldowns.clear();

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
    this.sheeps = [];
    this.monoliths = [];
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
        side: 'player',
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
        side: 'targets',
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
    this.crates.push(new NeuroCrate(410, 95, 'weapon'));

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

    this.addKillFeed('🎯 Полигон (∞): все 21 оружие (включая 4 из посылок)! Жмите ✂️ Парашют / K.');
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
    this.sheeps = [];
    this.monoliths = [];
    this.pendingFlames = [];
    this.pendingStrikes = [];
    this.pendingHerd = [];
    this.armageddonFlash = 0;
    this.homingTarget = null;
    this.crates = [];
    this.particles.clear();
    this._pairBumpCooldowns.clear();
    const p = this.neurons.find((n) => !n.isTargetDummy);
    if (p) {
      p.alive = true;
      p.dying = false;
      p.hp = p.maxHp;
      p.x = 260;
      p.y = this.terrain.findSurfaceY(260, 40, this.waterLevel - 20);
      p.vx = 0;
      p.vy = 0;
      p.skidding = false;
      p.rope.active = false;
      this.activeNeuron = p;
    }
    this._spawnTrainingTargets();
    this._spawnTrainingNodes();
    this._spawnPortals({ pAx: 485, pAy: 415, pBx: 1520, pBy: 350 });
    this.crates.push(new NeuroCrate(410, 95, 'weapon'));
    this.teams[0].charge = 100;
    this.phase = 'aiming';
    this.camera.manualPan = false;
    this.focusOn(480, 510);
    this.addKillFeed('🔄 Полигон, мишени, порталы и посылка восстановлены!');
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

  // ==================== STANDARD SOLO / HOTSEAT MATCH ====================
  startNewMatch() {
    this._leaveOnlineIfNeeded();
    this.matchSeed = Math.floor(Math.random() * 2147480000) + 1000;
    const rng = createRng(this.matchSeed);
    setActiveRng(rng);
    this.soloSessionId = null;

    if (this.settings.mode === 'bots' && window.CloudSync?.getUser()) {
      window.CloudSync.startSoloSession({
        mapType: this.settings.mapType,
        mapSeed: this.matchSeed,
        botDifficulty: this.settings.botDifficulty,
      })
        .then((res) => {
          if (res?.sessionId) this.soloSessionId = res.sessionId;
        })
        .catch(() => {});
    }

    this.inLobby = false;
    this.paused = false;
    this.running = true;
    this.isTraining = false;
    this.isOnline = false;
    this.onlineRoom = null;
    this.turnNumber = 0;
    this.matchTime = 0;
    this.suddenDeath = false;
    this.waterLevel = WORLD_HEIGHT - 58;
    this.visualWaterLevel = this.waterLevel;
    this.activeBioEvent = BIO_EVENTS[0];
    this.overdriveArmed = false;
    this.drillTimer = 0;
    this.pendingStrikes = [];
    this.pendingFlames = [];
    this.pendingHerd = [];
    this.armageddonFlash = 0;
    this.homingTarget = null;
    this.killFeed = [];
    this.lastPlayerShot = null;
    this._pairBumpCooldowns.clear();
    this.soloStats = { damage: 0, shots: 0, hits: 0, weaponCounts: {}, turnSummary: [] };

    this.projectiles = [];
    this.mines = [];
    this.sheeps = [];
    this.monoliths = [];
    this.crates = [];
    this.gravestones = [];
    this.particles.clear();

    this.terrain.generate(this.settings.mapType, this.theme, rng);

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
        side: `team_${i}`,
        isBot,
        ammo,
        charge: 0,
        nextNeuronCursor: 0,
        presetNames: preset.names,
      });
    }

    const perTeam = clamp(this.settings.neuronsPerTeam || 4, 2, 6);
    const spawns = this.terrain.findSpawnPoints(totalTeams * perTeam, this.waterLevel, rng);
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
      const nodePts = this.terrain.findSynapseNodePoints(5, this.waterLevel, rng);
      for (const pt of nodePts) this.synapseNodes.push(new SynapseNode(pt.x, pt.y));
    }
    this._spawnInitialMines(3, rng);
    this._spawnPortals();
    if (this.settings.crateFrequency !== 'off') {
      this._spawnCrate(false);
    }

    this.camera.x = WORLD_WIDTH * 0.5;
    this.camera.y = WORLD_HEIGHT * 0.5;
    this.camera.targetZoom = this.renderer.viewW < 700 ? 0.65 : 0.9;
    this.camera.zoom = this.camera.targetZoom;

    this.currentTeamIdx = -1;
    this.addKillFeed('🧠 Ищите посылки с уникальным оружием! Жмите ✂️ Парашют / K для быстрого сброса.');
    this._hideLobbyUI();
    this.nextTurn();
  }

  _spawnInitialMines(count, rngFn = null) {
    const r = typeof rngFn === 'function' ? rngFn : nextRand;
    const spots = this.terrain.findSpawnPoints(count + 8, this.waterLevel, r);
    let placed = 0;
    for (const sp of spots) {
      if (placed >= count) break;
      const tooCloseNeuron = this.neurons.some((n) => Math.hypot(n.x - sp.x, n.y - sp.y) < 115);
      const tooCloseMine = this.mines.some((m) => Math.hypot(m.x - sp.x, m.y - sp.y) < 140);
      if (tooCloseNeuron || tooCloseMine) continue;
      const mine = new BioMine(sp.x, sp.y + 8, null, false);
      mine.armed = true;
      mine.armTimer = 0;
      this.mines.push(mine);
      placed++;
    }
  }

  // ==================== ONLINE MULTIPLAYER (PvP & CO-OP) ====================
  startOnlineMatch(room) {
    if (!room || !room.roomId || !window.CloudSync) return;
    const me = window.CloudSync.getUser();
    this.localUid = me ? me.uid : null;
    this.isOnline = true;
    this.isTraining = false;
    this.onlineRoom = room;
    this.isOnlineHost = room.hostUid === this.localUid;
    this.matchSeed = Number(room.mapSeed) || 1337;
    this.onlineTurnSeq = Number(room.turnSeq) || 0;
    this.appliedTurnSeqs = new Set();
    this.pendingRemoteTurn = null;
    this.onlineSettleSent = false;
    this.onlineConfirmSent = false;
    this._finishingTurn = false;
    this._actionPromise = null;
    this.pendingSecondShotAngle = null;

    const rng = createRng(this.matchSeed);
    setActiveRng(rng);

    const rs = room.settings || this.settings;
    this.inLobby = false;
    this.paused = false;
    this.running = true;
    this.turnNumber = 0;
    this.matchTime = 0;
    this.suddenDeath = false;
    this.waterLevel = WORLD_HEIGHT - 58;
    this.visualWaterLevel = this.waterLevel;
    this.activeBioEvent = BIO_EVENTS[0];
    this.overdriveArmed = false;
    this.drillTimer = 0;
    this.pendingStrikes = [];
    this.pendingFlames = [];
    this.pendingHerd = [];
    this.armageddonFlash = 0;
    this.homingTarget = null;
    this.killFeed = [];
    this.lastPlayerShot = null;
    this._pairBumpCooldowns.clear();

    this.projectiles = [];
    this.mines = [];
    this.sheeps = [];
    this.monoliths = [];
    this.crates = [];
    this.gravestones = [];
    this.particles.clear();

    this.terrain.generate(rs.mapType || 'cortex', this.theme, rng);

    // Map seats deterministically to teams
    this.teams = (room.seats || []).map((seat, idx) => {
      const preset = TEAM_PRESETS[clamp(seat.teamIndex || idx, 0, 3)];
      const ammo = {};
      for (const w of WEAPONS) ammo[w.id] = w.ammo;
      return {
        index: idx,
        seatTeamIndex: seat.teamIndex,
        ownerUid: seat.uid,
        name: seat.teamName || seat.displayName || preset.name,
        color: preset.color,
        glow: preset.glow,
        core: preset.core,
        dark: preset.dark,
        crest: preset.crest,
        side: seat.side || (room.mode === 'coop' ? (seat.isBot ? 'coop_bots' : 'coop_players') : `team_${seat.teamIndex}`),
        isBot: !!seat.isBot,
        ammo,
        charge: 0,
        nextNeuronCursor: 0,
        presetNames: preset.names,
      };
    });

    const perTeam = clamp(rs.neuronsPerTeam || 3, 2, 6);
    const spawns = this.terrain.findSpawnPoints(this.teams.length * perTeam, this.waterLevel, rng);
    this.neurons = [];
    let spIdx = 0;
    for (let nIdx = 0; nIdx < perTeam; nIdx++) {
      for (let tIdx = 0; tIdx < this.teams.length; tIdx++) {
        const team = this.teams[tIdx];
        const sp = spawns[spIdx % spawns.length];
        spIdx++;
        this.neurons.push(
          new Neuron({
            id: `on_${tIdx}_${nIdx}`,
            name: team.presetNames[nIdx % team.presetNames.length],
            teamIndex: tIdx,
            team,
            x: sp.x,
            y: sp.y,
            hp: rs.startingHp || 100,
            role: NEURON_ROLES[nIdx % NEURON_ROLES.length],
          })
        );
      }
    }

    this.synapseNodes = [];
    if (rs.synapseFeatures !== false) {
      const nodePts = this.terrain.findSynapseNodePoints(5, this.waterLevel, rng);
      for (const pt of nodePts) this.synapseNodes.push(new SynapseNode(pt.x, pt.y));
    }
    this._spawnInitialMines(3, rng);
    this._spawnPortals();
    if ((rs.crateFrequency || this.settings.crateFrequency) !== 'off') {
      this._spawnCrate(false);
    }

    this.camera.x = WORLD_WIDTH * 0.5;
    this.camera.y = WORLD_HEIGHT * 0.5;
    this.camera.targetZoom = this.renderer.viewW < 700 ? 0.65 : 0.9;
    this.camera.zoom = this.camera.targetZoom;

    this.currentTeamIdx = -1;
    const modeLabel = room.mode === 'coop' ? 'Кооператив vs Боты' : 'PvP Онлайн';
    this.addKillFeed(`🌐 ${modeLabel} · Комната ${room.code}`);
    this._hideLobbyUI();
    this.nextTurn();
  }

  onOnlineRoomUpdate(room) {
    if (!this.isOnline || !room || room.roomId !== this.onlineRoom?.roomId) return;
    this.onlineRoom = room;
    this.isOnlineHost = room.hostUid === this.localUid;

    if (room.status === 'completed' && this.phase !== 'game_over') {
      if (room.lastSnapshot) this._reconcileSnapshot(room.lastSnapshot);
      const winnerTeam =
        room.winnerTeamIndex >= 0
          ? this.teams.find((t) => t.seatTeamIndex === room.winnerTeamIndex) || null
          : null;
      this.phase = 'game_over';
      this.audio.playVictory();
      if (window.uiHooks) {
        window.uiHooks.showVictory(winnerTeam, this.teams, this.neurons, this.turnNumber, {
          isOnline: true,
          mode: room.mode,
          winnerSide: room.winnerSide,
        });
      }
      return;
    }

    // Two-party outcome confirmation: opponent confirms pendingOutcome so server finalizes match & XP
    if (
      room.pendingOutcome &&
      room.pendingOutcome.proposedByUid !== this.localUid &&
      !this.onlineConfirmSent &&
      window.CloudSync
    ) {
      this.onlineConfirmSent = true;
      window.CloudSync.settleTurn(room.roomId, {
        confirmOutcome: true,
        expectedTurnSeq: room.turnSeq,
        winnerSide: room.pendingOutcome.winnerSide,
      }).catch((err) => {
        this.onlineConfirmSent = false;
        console.warn('[Online confirm error]', err.message);
      });
      return;
    }

    // Only reconcile snapshot when peacefully waiting in aiming phase (never mid-flight!)
    if (room.lastSnapshot && this.phase === 'aiming' && this.waitingRemoteTurn) {
      this._reconcileSnapshot(room.lastSnapshot);
    }
  }

  onOnlineTurnDoc(turnDoc) {
    if (!this.isOnline || !turnDoc || this.appliedTurnSeqs.has(turnDoc.turnSeq)) return;
    this.appliedTurnSeqs.add(turnDoc.turnSeq);
    this.onlineTurnSeq = Math.max(this.onlineTurnSeq, turnDoc.turnSeq);

    // Ignore echoes of our own executed action
    const team = this.teams[this.currentTeamIdx];
    const isMine = team && (team.isBot ? this.isOnlineHost : team.ownerUid === this.localUid);
    if (isMine && this.turnActionSent) return;

    this.applyRemoteTurn(turnDoc);
  }

  applyRemoteTurn(turnDoc) {
    const active = this.activeNeuron;
    if (!active) return;

    if (turnDoc.neuronId) {
      const targetN = this.neurons.find((n) => n.id === turnDoc.neuronId && n.alive);
      if (targetN) this.activeNeuron = targetN;
    }
    const n = this.activeNeuron;
    if (turnDoc.startPos && Math.hypot(turnDoc.startPos.x - n.x, turnDoc.startPos.y - n.y) > 8) {
      n.x = clamp(turnDoc.startPos.x, 24, WORLD_WIDTH - 24);
      n.y = clamp(turnDoc.startPos.y, 24, this.waterLevel - 16);
      n.vx = 0;
      n.vy = 0;
    }

    this.waitingRemoteTurn = false;
    this.turnActionSent = true;

    if (turnDoc.weaponId === 'timeout' || turnDoc.weaponId === 'skip') {
      const msg =
        turnDoc.weaponId === 'skip'
          ? `⏭️ ${n.name} пропустил ход.`
          : `⏱ ${n.name} пропустил ход (время вышло).`;
      this.addKillFeed(msg);
      this.phase = 'resolving';
      this.resolveGrace = 0.5;
      this.resolveElapsed = 0;
      return;
    }

    if (turnDoc.overdrive) {
      this.overdriveArmed = true;
    }
    this.grenadeFuse = clamp(Number(turnDoc.fuse) || 3, 1, 5);
    this.selectWeapon(turnDoc.weaponId, true);

    const w = WEAPON_BY_ID[turnDoc.weaponId];
    if (!w) return;

    // For shotgun with 2 shots, fire shot 1 at extraShotAngle and queue shot 2 at aimAngle
    if (w.id === 'shotgun' && typeof turnDoc.extraShotAngle === 'number' && Number.isFinite(turnDoc.extraShotAngle)) {
      n.aimAngle = turnDoc.extraShotAngle;
      n.facing = Math.cos(n.aimAngle) >= 0 ? 1 : -1;
      this.pendingSecondShotAngle = Number(turnDoc.aimAngle) || turnDoc.extraShotAngle;
      this.fireCurrentWeapon(1.0, true);
      return;
    }

    n.aimAngle = Number(turnDoc.aimAngle) || n.aimAngle;
    n.facing = Math.cos(n.aimAngle) >= 0 ? 1 : -1;

    if (w.category === 'target' || w.category === 'teleport' || w.category === 'girder' || w.category === 'donkey') {
      if (turnDoc.targetPos) {
        this.fireTargetWeapon(turnDoc.targetPos.x, turnDoc.targetPos.y, true);
      }
    } else if (w.category === 'homing') {
      this.homingTarget = turnDoc.targetPos || null;
      this.fireCurrentWeapon(clamp(Number(turnDoc.power) || 0.6, 0.1, 1.0), true);
    } else {
      this.fireCurrentWeapon(clamp(Number(turnDoc.power) || 0.6, 0.1, 1.0), true);
    }
  }

  _reconcileSnapshot(snap) {
    if (!snap || !Array.isArray(snap.neurons)) return;
    for (const sn of snap.neurons) {
      const local = this.neurons.find((n) => n.id === sn.id);
      if (!local) continue;
      local.hp = sn.hp;
      local.alive = sn.alive;
      local.dying = false;
      if (local.alive) {
        local.x = sn.x;
        local.y = sn.y;
        local.vx = 0;
        local.vy = 0;
      }
    }
    if (Number.isFinite(snap.waterLevel)) this.waterLevel = snap.waterLevel;
    if (Number.isFinite(snap.wind)) this.wind = snap.wind;
  }

  _leaveOnlineIfNeeded() {
    if (this.isOnline && this.onlineRoom?.roomId && window.CloudSync) {
      window.CloudSync.unsubscribeRoom();
    }
    this.isOnline = false;
    this.onlineRoom = null;
    this.waitingRemoteTurn = false;
  }

  returnToLobby() {
    if (this.isOnline && this.onlineRoom?.roomId && window.CloudSync) {
      window.CloudSync.unsubscribeRoom();
      if (this.onlineRoom.status === 'waiting') {
        window.CloudSync.leaveRoom(this.onlineRoom.roomId).catch(() => {});
      }
    }
    this.inLobby = true;
    this.isTraining = false;
    this.isOnline = false;
    this.onlineRoom = null;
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
    this.pendingFlames = [];
    this.pendingHerd = [];
    this.pendingSecondShotAngle = null;
    this.lastTickSec = -1;
    this.camera.manualPan = false;
    this.onlineSettleSent = false;
    this._finishingTurn = false;
    this._actionPromise = null;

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
      this.shotsLeftThisTurn = WEAPON_BY_ID[this.selectedWeaponId]?.shotsPerTurn || 1;
      this.phase = 'aiming';
      this.turnTimer = 999;
      this.focusOn(player.x, player.y);
      this.syncHud();
      return;
    }

    // Sudden Death tide rise: immediately drown submerged neurons BEFORE choosing next team/neuron!
    if (this.suddenDeath && this.turnNumber > 0) {
      this.waterLevel = Math.max(260, this.waterLevel - 28);
      this.particles.spawnCallout(this.camera.x, this.waterLevel - 40, '⚠️ ПРИЛИВ ЛИКВОРА!', '#fb7165');
      this.addKillFeed('🌊 Внезапная смерть: уровень ликвора поднялся!');
      for (const n of this.neurons) {
        if (n.alive && !n.dying) n._checkWater(this);
      }
    }

    // Check alliance side win condition (supports Co-op alliances!)
    const aliveSides = new Set(
      this.neurons.filter((n) => n.alive && !n.dying).map((n) => n.side)
    );
    const aliveTeamIndices = new Set(
      this.neurons.filter((n) => n.alive && !n.dying).map((n) => n.teamIndex)
    );
    if (aliveSides.size <= 1) {
      const winSide = [...aliveSides][0] || 'draw';
      const winTeamIdx = [...aliveTeamIndices][0];
      if (this.isOnline && this.isLocalControllerForActive() && this.onlineTurnSeq > 0) {
        this._sendOnlineSettle(winTeamIdx ?? 0, true, winSide);
      }
      this._triggerGameOver(winTeamIdx, winSide);
      return;
    }

    this.turnNumber++;

    if (this._activeSetting('synapseFeatures') && this.turnNumber > 1 && this.turnNumber % 3 === 1) {
      const nextEv = BIO_EVENTS[Math.floor(nextRand() * BIO_EVENTS.length)];
      this.activeBioEvent = nextEv;
      if (nextEv.id !== 'calm') {
        this.addKillFeed(`🧬 Био-событие: ${nextEv.name} — ${nextEv.desc}`);
      }
    }

    this._rollWind();

    const crateFreq = this._activeSetting('crateFrequency');
    const crateChance = crateFreq === 'frequent' ? 0.72 : crateFreq === 'normal' ? 0.45 : 0;
    if (this.turnNumber > 1 && this.crates.length < 4 && nextRand() < crateChance) {
      this._spawnCrate(false);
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
    if (!curW || curW.id === 'skip' || (team.ammo[curW.id] || 0) <= 0) {
      this.selectedWeaponId = 'bazooka';
    }
    this.shotsLeftThisTurn = WEAPON_BY_ID[this.selectedWeaponId].shotsPerTurn || 1;

    const tt = Number(this._activeSetting('turnTime'));
    this.turnTimer = tt === 0 ? 0 : tt || 35;
    this.phase = 'aiming';
    this.homingTarget = null;
    this._resetTurnTelemetry();
    this.focusOn(this.activeNeuron.x, this.activeNeuron.y);

    if (this.isOnline) {
      const isCtrl = this.isLocalControllerForActive();
      this.waitingRemoteTurn = !isCtrl;
      if (team.isBot && this.isOnlineHost) {
        this.botAI.startTurn(this.activeNeuron, this);
      } else {
        this.botAI.reset();
      }
    } else {
      this.waitingRemoteTurn = false;
      if (team.isBot) this.botAI.startTurn(this.activeNeuron, this);
      else this.botAI.reset();
    }

    if (window.uiHooks) window.uiHooks.announceTurn(team, this.activeNeuron);
    this.syncHud();
  }

  _submitOnlineActionNow(weaponId, power, targetPos = null) {
    if (!this.isOnline || this.turnActionSent || !this.onlineRoom || !window.CloudSync) {
      return Promise.resolve();
    }
    const active = this.activeNeuron;
    if (!active) return Promise.resolve();
    this.turnActionSent = true;
    const expected = this.onlineTurnSeq;
    return window.CloudSync.submitTurnAction(this.onlineRoom.roomId, {
      expectedTurnSeq: expected,
      turnNumber: this.turnNumber,
      neuronId: active.id,
      startPos: this.turnStartPos,
      weaponId,
      aimAngle: active.aimAngle,
      extraShotAngle: weaponId === 'shotgun' ? this.turnExtraShotAngle : null,
      power: Number.isFinite(power) ? power : 0.5,
      fuse: this.grenadeFuse,
      targetPos,
      overdrive: this.turnOverdriveUsed,
      portalUsed: this.turnPortalUsed,
    })
      .then((res) => {
        if (res?.turnSeq) {
          this.onlineTurnSeq = Math.max(this.onlineTurnSeq, res.turnSeq);
          this.appliedTurnSeqs.add(res.turnSeq);
        }
      })
      .catch((err) => {
        console.warn('[Online action submit error]', err.message);
      });
  }

  async _finishOnlineTurn() {
    if (this._finishingTurn) return;
    this._finishingTurn = true;
    try {
      if (!this.turnActionSent) {
        this._actionPromise = this._submitOnlineActionNow(
          this.turnWeaponUsed || 'timeout',
          this.turnPowerUsed,
          this.turnTargetUsed
        );
      }
      if (this._actionPromise) {
        await this._actionPromise;
      }
      const aliveTeamSet = new Set(this.neurons.filter((n) => n.alive && !n.dying).map((n) => n.teamIndex));
      let nextIdx = this.currentTeamIdx;
      for (let step = 1; step <= this.teams.length; step++) {
        const cand = (this.currentTeamIdx + step) % this.teams.length;
        if (aliveTeamSet.has(cand)) {
          nextIdx = cand;
          break;
        }
      }
      const aliveSides = new Set(this.neurons.filter((n) => n.alive && !n.dying).map((n) => n.side));
      const ended = aliveSides.size <= 1;
      await this._sendOnlineSettle(nextIdx, ended, ended ? ([...aliveSides][0] || 'draw') : '');
      if (!ended) {
        this.nextTurn();
      } else {
        const winSide = [...aliveSides][0] || 'draw';
        const winTeamIdx = [...aliveTeamSet][0];
        this._triggerGameOver(winTeamIdx, winSide);
      }
    } finally {
      this._finishingTurn = false;
    }
  }

  _sendOnlineSettle(nextTeamIdx, matchEnded = false, winnerSide = '') {
    if (!this.isOnline || this.onlineSettleSent || !this.onlineRoom || !window.CloudSync) {
      return Promise.resolve();
    }
    this.onlineSettleSent = true;
    const nextTeam = this.teams[nextTeamIdx];
    const payload = {
      expectedTurnSeq: this.onlineTurnSeq,
      neurons: this.neurons.map((n) => ({
        id: n.id,
        x: Math.round(n.x),
        y: Math.round(n.y),
        hp: Math.round(n.hp),
        alive: !!n.alive,
      })),
      waterLevel: Math.round(this.waterLevel),
      wind: Math.round(this.wind),
      nextTeamIndex: nextTeam?.seatTeamIndex ?? nextTeamIdx ?? 0,
      turnNumber: this.turnNumber,
      matchEnded,
      winnerSide: matchEnded ? winnerSide : '',
    };
    return window.CloudSync.settleTurn(this.onlineRoom.roomId, payload).catch((err) => {
      console.warn('[Online settle error]', err.message);
    });
  }

  _submitTurnTelemetryIfNeeded(weaponId, power, targetPos = null) {
    if (this.isTraining) return Promise.resolve();
    const active = this.activeNeuron;
    if (!active) return Promise.resolve();
    const team = this.teams[active.teamIndex];

    if (!this.isOnline && !team.isBot) {
      this.soloStats.shots++;
      if (this.turnDamage > 0) this.soloStats.hits++;
      this.soloStats.weaponCounts[weaponId] = (this.soloStats.weaponCounts[weaponId] || 0) + 1;
      this.soloStats.turnSummary.push({
        s: this.turnNumber,
        t: active.teamIndex,
        w: weaponId,
        d: this.turnDamage,
        k: this.turnKills,
        p: this.turnPortalUsed ? 1 : 0,
      });
      return Promise.resolve();
    }

    if (this.isOnline && this.isLocalControllerForActive() && !this.turnActionSent) {
      return this._submitOnlineActionNow(weaponId, power, targetPos);
    }
    return Promise.resolve();
  }

  _rollWind() {
    const mode = this._activeSetting('windMode');
    if (mode === 'none') {
      this.wind = 0;
      return;
    }
    const maxW = mode === 'storm' ? 185 : 95;
    this.wind = randRange(-maxW, maxW) * this.activeBioEvent.windMult;
  }

  _spawnCrate(preferViewport = false, forcedKind = null) {
    let minX = 180;
    let maxX = WORLD_WIDTH - 180;
    if (preferViewport && this.renderer && this.camera) {
      const halfVis = ((this.renderer.viewW || 1280) * 0.5) / Math.max(0.45, this.camera.zoom);
      minX = clamp(this.camera.x - halfVis * 0.72, 160, WORLD_WIDTH - 240);
      maxX = clamp(this.camera.x + halfVis * 0.72, minX + 80, WORLD_WIDTH - 160);
    }
    const spot = this.terrain.findCrateDropSpot(this.waterLevel, minX, maxX);
    const roll = nextRand();
    const kind = forcedKind || (roll < 0.34 ? 'medkit' : roll < 0.8 ? 'weapon' : 'overdrive');
    const crate = new NeuroCrate(spot.x, spot.y, kind);
    this.crates.push(crate);
    const label = kind === 'weapon' ? '★ Оружейная посылка на парашюте!' : '📦 Сброшена Нейро-капсула на парашюте!';
    this.addKillFeed(label);
    return crate;
  }

  hasParachutingCrate() {
    return this.crates.some((c) => c.alive && c.parachuting);
  }

  cutCrateParachutes(targetCrate = null) {
    if (this.inLobby || this.paused || this.phase === 'game_over') return 0;
    let cutCount = 0;
    let lastCrate = null;
    if (targetCrate) {
      if (targetCrate.cutParachute(this)) {
        cutCount = 1;
        lastCrate = targetCrate;
      }
    } else {
      for (const c of this.crates) {
        if (c.alive && c.parachuting && c.cutParachute(this)) {
          cutCount++;
          lastCrate = c;
        }
      }
    }
    if (cutCount > 0 && lastCrate) {
      this.audio.playParachuteCut?.();
      this.particles.spawnCallout(lastCrate.x, lastCrate.y - 26, '✂️ ПАРАШЮТ СБРОШЕН!', '#fef08a');
      this.syncHud();
    } else {
      const cx = this.activeNeuron ? this.activeNeuron.x : this.camera.x;
      const cy = this.activeNeuron ? this.activeNeuron.y - 42 : this.camera.y;
      this.particles.spawnCallout(cx, cy, 'Нет посылок на парашюте', '#93b5be');
    }
    return cutCount;
  }

  spawnTrainingCrate() {
    if (!this.isTraining || this.inLobby || this.paused) return false;
    if (this.crates.length >= 4) {
      this.particles.spawnCallout(this.camera.x, this.camera.y - 40, 'На полигоне уже 4 посылки!', '#fbbf24');
      return false;
    }
    const crate = this._spawnCrate(true, 'weapon');
    this.audio.playPickup();
    this.particles.spawnCallout(crate.x, crate.y + 18, '📦 Посылка (K — сбросить парашют)', '#fef08a');
    this.syncHud();
    return true;
  }

  skipCurrentTurn() {
    if (this.inLobby || this.paused || this.isTraining) return;
    if (this.phase !== 'aiming' || !this.activeNeuron || !this.isLocalHumanTurn()) return;
    this.turnWeaponUsed = 'skip';
    this.addKillFeed(`⏭️ ${this.activeNeuron.name} пропустил ход.`);
    this.particles.spawnCallout(this.activeNeuron.x, this.activeNeuron.y - 36, '⏭️ ПРОПУСК ХОДА', '#94a3b8');
    if (this.isOnline && this.isLocalControllerForActive()) {
      this._actionPromise = this._submitOnlineActionNow('skip', 0, null);
    }
    this.phase = 'resolving';
    this.resolveGrace = 0.45;
    this.resolveElapsed = 0;
    this.syncHud();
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
    if (weaponId !== 'homing') this.homingTarget = null;
    if (!silent) this.audio.playTick(false);
    this.syncHud();
  }

  activateOverdrive() {
    if (!this._activeSetting('synapseFeatures') && !this.isTraining) return;
    if (!this.activeNeuron || this.phase !== 'aiming') return;
    const team = this.teams[this.activeNeuron.teamIndex];
    if (team.charge < 100 || this.overdriveArmed) return;

    team.charge = this.isTraining ? 100 : 0;
    this.overdriveArmed = true;
    this.turnOverdriveUsed = true;
    this.audio.playZap();
    this.particles.spawnBurst(this.activeNeuron.x, this.activeNeuron.y, '#fef08a', 24);
    this.particles.spawnCallout(this.activeNeuron.x, this.activeNeuron.y - 38, '⚡ ОВЕРДРАЙВ АКТИВЕН!', '#fef08a');
    this.addKillFeed(`⚡ ${this.activeNeuron.name} активировал ОВЕРДРАЙВ (+35% урона, без ветра)!`);
    this.syncHud();
  }

  beginCharge() {
    // Allow early detonation of Running Sheep!
    if (this.sheeps.length > 0 && this.isLocalControllerForActive()) {
      for (const sh of [...this.sheeps]) sh.detonate(this);
      return;
    }
    if (this.phase !== 'aiming' || !this.activeNeuron || this.activeNeuron.dying) return;
    if (this.isOnline && !this.isLocalControllerForActive()) return;
    const w = WEAPON_BY_ID[this.selectedWeaponId];
    if (!w) return;

    this.camera.manualPan = false;
    this.focusOn(this.activeNeuron.x, this.activeNeuron.y);

    if (w.category === 'skip') {
      this.skipCurrentTurn();
      return;
    }
    if (w.category === 'utility_rope') {
      this._toggleRope();
      return;
    }
    if (w.category === 'target' || w.category === 'teleport' || w.category === 'girder' || w.category === 'donkey') {
      this.particles.spawnCallout(
        this.activeNeuron.x,
        this.activeNeuron.y - 38,
        w.category === 'girder'
          ? '🧱 Тапните по карте для моста!'
          : w.category === 'donkey'
            ? '🗿 Тапните точку сброса Монолита!'
            : '🎯 Нажмите точку на карте!',
        w.color
      );
      return;
    }
    if (w.category === 'homing' && !this.homingTarget) {
      this.particles.spawnCallout(this.activeNeuron.x, this.activeNeuron.y - 38, '🎯 Сначала тапните цель на карте!', w.color);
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

  fireCurrentWeapon(power, fromRemote = false) {
    const n = this.activeNeuron;
    if (!n || !n.alive || n.dying) return;
    const team = this.teams[n.teamIndex];
    const w = WEAPON_BY_ID[this.selectedWeaponId];
    if (!w || (team.ammo[w.id] || 0) <= 0) return;

    if (!team.isBot && w.chargeable) {
      this.lastPlayerShot = { angle: n.aimAngle, power };
    }

    this.turnWeaponUsed = w.id;
    this.turnAimUsed = n.aimAngle;
    this.turnPowerUsed = power;
    this.turnTargetUsed = this.homingTarget ? { ...this.homingTarget } : null;

    // Classic Worms trick: keep Ninja Rope latched when dropping a Mine or Dynamite!
    if (w.category !== 'mine' && w.category !== 'dynamite') {
      n.rope.active = false;
    }
    const muzzleX = n.x + Math.cos(n.aimAngle) * 19;
    const muzzleY = n.y + Math.sin(n.aimAngle) * 19;

    // --- 1. HITSCAN SHOTGUN (x2) ---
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
        if (this.isOnline && !fromRemote && this.isLocalControllerForActive()) {
          this._actionPromise = this._submitOnlineActionNow(w.id, 1.0, null);
        }
        this._enterRetreat(this.isTraining ? 0 : w.retreatSec);
      } else {
        if (!fromRemote) {
          this.turnExtraShotAngle = n.aimAngle;
        }
        this.phase = 'aiming';
        this.particles.spawnCallout(n.x, n.y - 36, 'ОСТАЛСЯ 1 ВЫСТРЕЛ', '#fde047');
      }
      this.syncHud();
      return;
    }

    // --- 2. MELEE BAT (knock into liquor!) ---
    if (w.category === 'melee') {
      n.batSwingTimer = 0.28;
      this.audio.playBatSwing?.();
      let struck = 0;
      const hitX = n.x + Math.cos(n.aimAngle) * 32;
      const hitY = n.y + Math.sin(n.aimAngle) * 32;
      for (const other of this.neurons) {
        if (!other.alive || other.dying || other === n) continue;
        if (Math.hypot(other.x - hitX, other.y - hitY) < 48 || Math.hypot(other.x - n.x, other.y - n.y) < 52) {
          const dmg = w.damage * (this.overdriveArmed ? 1.35 : 1) * this.activeBioEvent.dmgMult;
          other.damage(dmg, this, n);
          const ang = Math.atan2(other.y - n.y - 12, other.x - n.x || n.facing);
          other.applyImpulse(Math.cos(ang) * w.knockback, Math.sin(ang) * w.knockback - 210, true);
          this.particles.spawnBurst(other.x, other.y, '#fbbf24', 18, this.settings.particlesMult);
          struck++;
        }
      }
      this.particles.spawnCallout(hitX, hitY - 22, struck > 0 ? '💥 ХОУМРАН!' : '💨 Промах!', '#fbbf24');
      this.overdriveArmed = false;
      if (this.isOnline && !fromRemote && this.isLocalControllerForActive()) {
        this._actionPromise = this._submitOnlineActionNow(w.id, 1.0, null);
      }
      this._enterRetreat(this.isTraining ? 0 : w.retreatSec);
      this.syncHud();
      return;
    }

    // --- 3. FLAMETHROWER (12 plasma droplets!) ---
    if (w.category === 'flamethrower') {
      if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;
      this.pendingFlames = [];
      for (let i = 0; i < 12; i++) {
        this.pendingFlames.push({
          delay: i * 0.055,
          owner: n,
          weapon: w,
          angle: n.aimAngle + (nextRand() - 0.5) * 0.14,
          speed: randRange(310, 440),
          overdrive: this.overdriveArmed,
        });
      }
      this.overdriveArmed = false;
      if (this.isOnline && !fromRemote && this.isLocalControllerForActive()) {
        this._actionPromise = this._submitOnlineActionNow(w.id, 1.0, null);
      }
      this.phase = 'firing';
      this.syncHud();
      return;
    }

    // --- 4. MINE / DYNAMITE ---
    if (w.category === 'mine' || w.category === 'dynamite') {
      if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;
      const isDyn = w.category === 'dynamite';
      const mine = new BioMine(n.x + n.facing * 12, n.y + 4, n, isDyn);
      mine.vx = n.facing * (isDyn ? 28 : 45);
      mine.vy = -40;
      this.mines.push(mine);
      this.audio.playBounce(0.6);
      this.particles.spawnCallout(n.x, n.y - 34, isDyn ? '🧨 БЕГИ! (5 сек)' : '🚨 Мина установлена', w.color);
      if (this.isOnline && !fromRemote && this.isLocalControllerForActive()) {
        this._actionPromise = this._submitOnlineActionNow(w.id, 1.0, null);
      }
      this._enterRetreat(this.isTraining ? 0 : w.retreatSec);
      this.syncHud();
      return;
    }

    // --- 5. RUNNING SHEEP ---
    if (w.category === 'sheep') {
      if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;
      const sheep = new RunningSheep(n.x + n.facing * 20, n.y - 4, n.facing, n, w, this.overdriveArmed);
      this.sheeps.push(sheep);
      this.overdriveArmed = false;
      this.audio.playJump(false);
      this.particles.spawnCallout(sheep.x, sheep.y - 28, '🐑 Бежит! (Пробел — бум)', w.color);
      if (this.isOnline && !fromRemote && this.isLocalControllerForActive()) {
        this._actionPromise = this._submitOnlineActionNow(w.id, 1.0, null);
      }
      this.phase = 'firing';
      this.camera.manualPan = false;
      this.syncHud();
      return;
    }

    // --- 6. DRILL ---
    if (w.category === 'drill') {
      if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;
      this.drillTimer = 1.05;
      this.drillAngle = n.aimAngle;
      if (this.isOnline && !fromRemote && this.isLocalControllerForActive()) {
        this._actionPromise = this._submitOnlineActionNow(w.id, 1.0, null);
      }
      this.phase = 'firing';
      this.audio.playLaunch(0.8);
      this.syncHud();
      return;
    }

    // --- 6B. CRATE LEGEND: NEURO-ARMAGEDDON (14 plasma meteors across the entire cortex!) ---
    if (w.category === 'armageddon') {
      if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;
      this.audio.playChoir();
      this.armageddonFlash = 2.8;
      this.particles.spawnCallout(n.x, n.y - 44, '☄️ НЕЙРО-АРМАГЕДДОН!', '#f97316');
      this.addKillFeed(`☄️ ${n.name} вызвал НЕЙРО-АРМАГЕДДОН!`);
      const count = w.strikeCount || 14;
      this.pendingStrikes = [];
      for (let i = 0; i < count; i++) {
        this.pendingStrikes.push({
          delay: 0.2 + i * 0.16,
          x: clamp(140 + nextRand() * (WORLD_WIDTH - 280), 80, WORLD_WIDTH - 80),
          y: 12,
          vx: (this.overdriveArmed ? 0 : this.wind * 0.2) + randRange(-105, 105),
          vy: randRange(255, 350),
          owner: n,
          weapon: w,
          overdrive: this.overdriveArmed,
          projType: 'armageddon',
        });
      }
      this.overdriveArmed = false;
      if (this.isOnline && !fromRemote && this.isLocalControllerForActive()) {
        this._actionPromise = this._submitOnlineActionNow(w.id, 1.0, null);
      }
      this.phase = 'firing';
      this.camera.manualPan = false;
      this.focusOn(WORLD_WIDTH * 0.5, 420);
      this.syncHud();
      return;
    }

    // --- 6C. CRATE LEGEND: MAD HERD x3 (Stampede of 3 rapid electric bio-chargers!) ---
    if (w.category === 'mad_herd') {
      if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;
      this.pendingHerd = [];
      for (let i = 0; i < 3; i++) {
        this.pendingHerd.push({
          delay: i * 0.42,
          x: n.x + n.facing * 20,
          y: n.y - 4,
          dir: n.facing,
          owner: n,
          weapon: w,
          overdrive: this.overdriveArmed,
        });
      }
      this.overdriveArmed = false;
      this.audio.playZap();
      this.particles.spawnCallout(n.x, n.y - 38, '🐃 РОЙ ИМПУЛЬСОВ ×3!', '#38f2d8');
      this.addKillFeed(`🐃 ${n.name} выпустил Рой Импульсов!`);
      if (this.isOnline && !fromRemote && this.isLocalControllerForActive()) {
        this._actionPromise = this._submitOnlineActionNow(w.id, 1.0, null);
      }
      this.phase = 'firing';
      this.camera.manualPan = false;
      this.syncHud();
      return;
    }

    // --- 6D. CRATE LEGEND: VAMPIRE RAY (Piercing crimson beam + 65% lifesteal!) ---
    if (w.category === 'vampire') {
      if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;
      this.audio.playVampireDrain?.();
      const maxRange = 760;
      const ex = muzzleX + Math.cos(n.aimAngle) * maxRange;
      const ey = muzzleY + Math.sin(n.aimAngle) * maxRange;
      let hitX = ex;
      let hitY = ey;
      const struckSet = new Set();
      const steps = 190;
      for (let i = 1; i <= steps; i++) {
        const px = lerp(muzzleX, ex, i / steps);
        const py = lerp(muzzleY, ey, i / steps);
        if (this.terrain.isSolid(px, py)) {
          hitX = px;
          hitY = py;
          break;
        }
        for (const other of this.neurons) {
          if (!other.alive || other.dying || other === n || struckSet.has(other)) continue;
          if (Math.hypot(px - other.x, py - other.y) < other.radius + 5) {
            struckSet.add(other);
          }
        }
      }
      this.particles.spawnLightning(muzzleX, muzzleY, hitX, hitY, '#ec4899');
      this.particles.spawnLightning(muzzleX, muzzleY, hitX, hitY, '#f472b6');
      const sensoryBoost = struckSet.size > 0 && n.role && n.role.id === 'sensory' ? 1.2 : 1.0;
      const dmg = w.damage * (this.overdriveArmed ? 1.35 : 1) * this.activeBioEvent.dmgMult * sensoryBoost;
      let drainedTotal = 0;
      for (const victim of struckSet) {
        const hpBefore = victim.hp;
        victim.damage(dmg, this, n);
        const actualDealt = Math.max(0, hpBefore - victim.hp);
        const ang = Math.atan2(victim.y - n.y - 8, victim.x - n.x || n.facing);
        victim.applyImpulse(Math.cos(ang) * w.knockback, Math.sin(ang) * w.knockback - 140, true);
        if (victim.side !== n.side) {
          drainedTotal += actualDealt;
          for (let k = 0; k < 7; k++) {
            this.particles.spawnDrainOrb(victim.x, victim.y, n, '#ec4899');
          }
        }
      }
      // Carve small scorch mark at beam impact point
      this.explode(hitX, hitY, w.blastRadius, 16, 220, n, { color: '#ec4899', quiet: true });
      if (drainedTotal > 0) {
        const healAmt = Math.max(6, Math.round(drainedTotal * 0.65));
        n.heal(healAmt, this);
        this.particles.spawnCallout(n.x, n.y - 44, `🧛 ВАМПИРИЗМ +${healAmt} HP!`, '#f472b6');
        this.addKillFeed(`🧛 ${n.name} похитил +${healAmt} HP!`);
      } else {
        this.particles.spawnCallout(hitX, hitY - 24, '🧛 Луч рассеялся', '#ec4899');
      }
      this.overdriveArmed = false;
      if (this.isOnline && !fromRemote && this.isLocalControllerForActive()) {
        this._actionPromise = this._submitOnlineActionNow(w.id, 1.0, null);
      }
      this._enterRetreat(this.isTraining ? 0 : w.retreatSec);
      this.syncHud();
      return;
    }

    // --- 7. BALLISTIC PROJECTILES (Bazooka, Homing, Grenade, Cluster, Banana, Supernova) ---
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
      targetPos: w.id === 'homing' ? this.homingTarget : null,
    });
    this.projectiles.push(proj);
    this.overdriveArmed = false;
    this.audio.playLaunch(power);
    this.particles.spawnBurst(muzzleX, muzzleY, w.color, 8, this.settings.particlesMult);
    if (this.isOnline && !fromRemote && this.isLocalControllerForActive()) {
      this._actionPromise = this._submitOnlineActionNow(w.id, power, this.turnTargetUsed);
    }
    this.phase = 'firing';
    this.camera.manualPan = false;
    this.syncHud();
  }

  fireTargetWeapon(wx, wy, fromRemote = false) {
    const n = this.activeNeuron;
    if (!n || this.phase !== 'aiming') return;
    if (this.isOnline && !fromRemote && !this.isLocalControllerForActive()) return;
    const team = this.teams[n.teamIndex];
    const w = WEAPON_BY_ID[this.selectedWeaponId];
    if (!w || (team.ammo[w.id] || 0) <= 0) return;

    // Homing beacon placement (does not fire yet!)
    if (w.category === 'homing') {
      this.homingTarget = { x: clamp(wx, 20, WORLD_WIDTH - 20), y: clamp(wy, 20, WORLD_HEIGHT - 20) };
      this.audio.playTick(false);
      this.particles.spawnCallout(wx, wy - 20, '🎯 Маяк установлен! Огонь!', w.color);
      this.syncHud();
      return;
    }

    // Myelin Bridge construction (free offline/training; consumes turn online for exact replay sync)
    if (w.category === 'girder') {
      const cosA = Math.cos(-n.aimAngle);
      const sinA = Math.sin(-n.aimAngle);
      const halfL = 74 + 14;
      const halfT = 9 + 14;
      const overlapsNeuron = this.neurons.some((unit) => {
        if (!unit.alive || unit.dying) return false;
        const dx = unit.x - wx;
        const dy = unit.y - wy;
        const lx = dx * cosA - dy * sinA;
        const ly = dx * sinA + dy * cosA;
        return Math.abs(lx) <= halfL && Math.abs(ly) <= halfT;
      });
      if (overlapsNeuron) {
        this.particles.spawnCallout(wx, wy - 24, 'НЕЛЬЗЯ НА НЕЙРОН!', '#fb7165');
        return;
      }
      if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;
      this.terrain.buildGirder(wx, wy, n.aimAngle, 148, 18, this.theme);
      this.audio.playBounce(0.75);
      this.particles.spawnBurst(wx, wy, '#99f6e4', 18, this.settings.particlesMult);
      this.particles.spawnCallout(wx, wy - 24, '🧱 Мост построен!', '#99f6e4');
      if (this.isOnline) {
        this.turnWeaponUsed = w.id;
        this.turnTargetUsed = { x: Math.round(wx), y: Math.round(wy) };
        if (!fromRemote && this.isLocalControllerForActive()) {
          this._actionPromise = this._submitOnlineActionNow(w.id, 1.0, this.turnTargetUsed);
        }
        this.phase = 'resolving';
        this.resolveGrace = 0.7;
        this.resolveElapsed = 0;
      }
      this.syncHud();
      return;
    }

    this.turnWeaponUsed = w.id;
    this.turnTargetUsed = { x: Math.round(wx), y: Math.round(wy) };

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
      n.skidding = false;
      this.audio.playZap();
      this.particles.spawnBurst(n.x, n.y, '#67e8f9', 26);
      this.camera.manualPan = false;
      this.focusOn(n.x, n.y);
      if (this.isOnline && !fromRemote && this.isLocalControllerForActive()) {
        this._actionPromise = this._submitOnlineActionNow(w.id, 1.0, this.turnTargetUsed);
      }
      this.phase = this.isTraining ? 'aiming' : 'resolving';
      this.resolveGrace = 0.85;
      this.resolveElapsed = 0;
      this.syncHud();
      return;
    }

    // Crate-Only Legend: Titanium Monolith (Concrete Donkey!)
    if (w.category === 'donkey') {
      if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;
      this.audio.playChoir();
      const mono = new MonolithDrop(wx, n, w, this.overdriveArmed);
      this.monoliths.push(mono);
      this.overdriveArmed = false;
      this.particles.spawnCallout(mono.x, 120, '🗿 ТИТАНОВЫЙ МОНОЛИТ!', '#f59e0b');
      this.addKillFeed(`🗿 ${n.name} обрушил Титановый Монолит!`);
      if (this.isOnline && !fromRemote && this.isLocalControllerForActive()) {
        this._actionPromise = this._submitOnlineActionNow(w.id, 1.0, this.turnTargetUsed);
      }
      this.phase = 'firing';
      this.camera.manualPan = false;
      this.focusOn(mono.x, 260);
      this.syncHud();
      return;
    }

    if (w.category === 'target') {
      if (Number.isFinite(team.ammo[w.id])) team.ammo[w.id]--;
      this.audio.playZap();
      const count = w.strikeCount || 5;
      const dir = n.facing || 1;
      this.pendingStrikes = [];
      for (let i = 0; i < count; i++) {
        this.pendingStrikes.push({
          delay: i * 0.14,
          x: clamp(wx - dir * 75 + (i - (count - 1) * 0.5) * 40, 60, WORLD_WIDTH - 60),
          y: 12,
          vx: (this.overdriveArmed ? 0 : this.wind * 0.25) + dir * 95,
          vy: 280,
          owner: n,
          weapon: w,
          overdrive: this.overdriveArmed,
        });
      }
      this.overdriveArmed = false;
      if (this.isOnline && !fromRemote && this.isLocalControllerForActive()) {
        this._actionPromise = this._submitOnlineActionNow(w.id, 1.0, this.turnTargetUsed);
      }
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
    if (!opts.quiet) this.audio.playExplosion(scale);
    this.particles.spawnExplosion(x, y, radius, color, this.theme, this.settings.particlesMult);

    if (this.settings.shakeAndSlowmo && !opts.quiet) {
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
        n.damage(dmg, this, owner);

        const ang = Math.atan2(n.y - y - 10, n.x - x);
        const kb = knockback * falloff;
        n.applyImpulse(Math.cos(ang) * kb, Math.sin(ang) * kb - kb * 0.35, true);

        hits++;
        if (owner && n.side !== owner.side) totalEnemyDamage += dmg;
      }
    }

    if ((this._activeSetting('synapseFeatures') || this.isTraining) && !opts.isDeathBlast) {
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

    // Classic Worms: crates explode when hit by blasts!
    if (!opts.isCrateBlast) {
      for (const c of [...this.crates]) {
        if (!c.alive) continue;
        if (Math.hypot(c.x - x, c.y - y) < radius + 16) {
          c.alive = false;
          this.particles.spawnCallout(c.x, c.y - 22, '💥 Посылка взорвалась!', '#fbbf24');
          this.explode(c.x, c.y, 34, 20, 260, owner, {
            color: '#fbbf24',
            isCrateBlast: true,
          });
        }
      }
    }

    if (owner && totalEnemyDamage > 0) {
      const team = this.teams[owner.teamIndex];
      const resMult = owner.role && owner.role.id === 'resonator' ? 1.45 : 1.0;
      if (this._activeSetting('synapseFeatures') || this.isTraining) {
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

  _triggerGameOver(winnerTeamIndex, winnerSide = '') {
    this.phase = 'game_over';
    this.audio.playVictory();
    const winner = winnerTeamIndex !== undefined ? this.teams[winnerTeamIndex] : null;
    const isCoopWin = winnerSide === 'coop_players';
    const isDraw = winnerSide === 'draw' || (!winner && !winnerSide);

    // Record solo match XP & turn log when signed in and session token exists!
    if (
      !this.isOnline &&
      !this.isTraining &&
      this.settings.mode === 'bots' &&
      this.soloSessionId &&
      window.CloudSync?.getUser()
    ) {
      const playerWon = !!winner && winner.index === 0;
      const sessId = this.soloSessionId;
      this.soloSessionId = null;
      window.CloudSync.recordSoloMatch({
        sessionId: sessId,
        won: playerWon,
        isDraw,
        mapType: this.settings.mapType,
        mapSeed: this.matchSeed,
        botDifficulty: this.settings.botDifficulty,
        playerTeamName: this.teams[0]?.name || this.settings.playerTeamName,
        turnsPlayed: this.turnNumber,
        damageDealt: this.soloStats.damage,
        shotsFired: this.soloStats.shots,
        shotsHit: this.soloStats.hits,
        weaponCounts: this.soloStats.weaponCounts,
        turnSummary: this.soloStats.turnSummary,
      })
        .then((res) => {
          if (res?.xpGain) {
            this.addKillFeed(`⭐ Сохранено в профиль! +${res.xpGain} XP`);
          }
        })
        .catch(() => {});
    }

    if (window.uiHooks) {
      window.uiHooks.showVictory(winner, this.teams, this.neurons, this.turnNumber, {
        isOnline: this.isOnline,
        mode: this.isOnline ? this.onlineRoom?.mode : this.settings.mode,
        winnerSide: winnerSide || (isCoopWin ? 'coop_players' : ''),
      });
    }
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

    const sdSec = Number(this._activeSetting('suddenDeathSec'));
    if (this.phase !== 'game_over' && !this.isTraining) {
      this.matchTime += simDt;
      if (!this.suddenDeath && sdSec > 0 && this.matchTime >= sdSec) {
        this.suddenDeath = true;
        this.audio.playChoir();
        this.addKillFeed('🚨 ВНЕЗАПНАЯ СМЕРТЬ! Ликвор начинает стремительно подниматься!');
        if (window.uiHooks) window.uiHooks.announceSuddenDeath();
      }
    }

    // Smooth animated water rise during Sudden Death
    this.visualWaterLevel = lerp(this.visualWaterLevel, this.waterLevel, 1 - Math.exp(-dt * 4.5));
    if (this.armageddonFlash > 0) this.armageddonFlash = Math.max(0, this.armageddonFlash - simDt);

    // Staggered Air Strike & Armageddon meteor missiles
    for (let i = this.pendingStrikes.length - 1; i >= 0; i--) {
      const st = this.pendingStrikes[i];
      st.delay -= simDt;
      if (st.delay <= 0) {
        this.projectiles.push(
          new Projectile({
            type: st.projType || 'airstrike',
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

    // Staggered Mad Herd rapid bio-chargers
    for (let i = this.pendingHerd.length - 1; i >= 0; i--) {
      const hd = this.pendingHerd[i];
      hd.delay -= simDt;
      if (hd.delay <= 0) {
        const sx = hd.owner && hd.owner.alive ? hd.owner.x + hd.dir * 20 : hd.x;
        const sy = hd.owner && hd.owner.alive ? hd.owner.y - 4 : hd.y;
        this.sheeps.push(new RunningSheep(sx, sy, hd.dir, hd.owner, hd.weapon, hd.overdrive, 'charger'));
        this.audio.playJump(false);
        this.pendingHerd.splice(i, 1);
      }
    }

    // Staggered Flamethrower plasma droplets
    for (let i = this.pendingFlames.length - 1; i >= 0; i--) {
      const fl = this.pendingFlames[i];
      fl.delay -= simDt;
      if (fl.delay <= 0) {
        const o = fl.owner;
        if (o && o.alive && !o.dying) {
          this.projectiles.push(
            new Projectile({
              type: 'flame',
              x: o.x + Math.cos(fl.angle) * 18,
              y: o.y + Math.sin(fl.angle) * 18,
              vx: Math.cos(fl.angle) * fl.speed,
              vy: Math.sin(fl.angle) * fl.speed - 35,
              owner: o,
              weapon: fl.weapon,
              overdrive: fl.overdrive,
            })
          );
          if (i % 3 === 0) this.audio.playFlame?.();
        }
        this.pendingFlames.splice(i, 1);
      }
    }

    if (this.drillTimer > 0 && this.activeNeuron && this.activeNeuron.alive && !this.activeNeuron.dying) {
      const n = this.activeNeuron;
      if (n.y >= this.waterLevel - 4) {
        this.drillTimer = 0;
        n._checkWater(this);
      } else {
        this.drillTimer -= simDt;
        const dx = Math.cos(this.drillAngle);
        const dy = Math.sin(this.drillAngle);
        n.x = clamp(n.x + dx * 105 * simDt, 28, WORLD_WIDTH - 28);
        n.y = Math.max(28, n.y + dy * 105 * simDt);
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
        if (n.y >= this.waterLevel - 4) {
          this.drillTimer = 0;
          n._checkWater(this);
        } else if (this.drillTimer <= 0) {
          this._enterRetreat(2.5);
        }
      }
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
        if ((!this.isOnline || this.isOnlineHost) && (this.phase === 'aiming' || this.phase === 'charging')) {
          activeInput = this.botAI.update(simDt, active, this);
        }
      } else if (!this.isOnline || team.ownerUid === this.localUid) {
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

    const unlimitedTurn = this.isTraining || Number(this._activeSetting('turnTime')) === 0;
    if (!unlimitedTurn && !this.waitingRemoteTurn) {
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
            if (this.isOnline && this.isLocalControllerForActive() && !this.turnActionSent) {
              this.turnWeaponUsed = this.turnWeaponUsed || 'timeout';
              this._actionPromise = this._submitTurnTelemetryIfNeeded(
                this.turnWeaponUsed,
                this.turnPowerUsed,
                this.turnTargetUsed
              );
            }
            if (this.activeNeuron) this.activeNeuron.rope.active = false;
            this.phase = 'resolving';
            this.resolveGrace = 0.55;
            this.resolveElapsed = 0;
          }
        }
      } else if (this.phase === 'retreat') {
        this.retreatTimer -= simDt;
        if (this.retreatTimer <= 0) {
          if (this.activeNeuron) this.activeNeuron.rope.active = false;
          this.phase = 'resolving';
          this.resolveGrace = 0.6;
          this.resolveElapsed = 0;
        }
      }
    } else if (this.phase === 'retreat') {
      this.retreatTimer -= simDt;
      if (this.retreatTimer <= 0) {
        if (this.activeNeuron) this.activeNeuron.rope.active = false;
        this.phase = 'resolving';
        this.resolveGrace = 0.6;
        this.resolveElapsed = 0;
      }
    }

    // Replay remote shotgun's second shot cleanly after the first shot settles back to aiming
    if (this.pendingSecondShotAngle !== null && this.phase === 'aiming' && this.activeNeuron) {
      this.activeNeuron.aimAngle = this.pendingSecondShotAngle;
      this.activeNeuron.facing = Math.cos(this.pendingSecondShotAngle) >= 0 ? 1 : -1;
      this.pendingSecondShotAngle = null;
      this.fireCurrentWeapon(1.0, true);
    }

    for (const n of this.neurons) n.update(simDt, this, n === active ? activeInput : null);
    this._resolveNeuronCollisions(simDt);

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      this.projectiles[i].update(simDt, this);
      if (!this.projectiles[i].alive) this.projectiles.splice(i, 1);
    }
    for (let i = this.sheeps.length - 1; i >= 0; i--) {
      this.sheeps[i].update(simDt, this);
      if (!this.sheeps[i].alive) this.sheeps.splice(i, 1);
    }
    for (let i = this.monoliths.length - 1; i >= 0; i--) {
      this.monoliths[i].update(simDt, this);
      if (!this.monoliths[i].alive) this.monoliths.splice(i, 1);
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
    this.particles.update(simDt, this.getGravity(), this.wind);

    // Stop drilling immediately if the active neuron dies or drowns
    if (this.drillTimer > 0 && (!this.activeNeuron || !this.activeNeuron.alive || this.activeNeuron.dying)) {
      this.drillTimer = 0;
    }

    // Bug #2 fix: if active neuron drowned/died during aiming/charging/retreat (incl. Sudden Death or ∞ timer),
    // immediately transition to resolving so the turn passes cleanly!
    if (
      (this.phase === 'aiming' || this.phase === 'charging' || this.phase === 'retreat') &&
      (!this.activeNeuron || !this.activeNeuron.alive || this.activeNeuron.dying)
    ) {
      this.audio.stopCharge();
      this.chargePower = 0;
      this.phase = 'resolving';
      this.resolveGrace = this.isTraining ? 0.45 : 0.8;
      this.resolveElapsed = 0;
    }

    if (
      this.phase === 'firing' &&
      this.projectiles.length === 0 &&
      this.sheeps.length === 0 &&
      this.monoliths.length === 0 &&
      this.pendingStrikes.length === 0 &&
      this.pendingFlames.length === 0 &&
      this.pendingHerd.length === 0 &&
      this.drillTimer <= 0
    ) {
      const w = WEAPON_BY_ID[this.selectedWeaponId];
      if (!this.isTraining && active && active.alive && !active.dying && w && w.retreatSec > 0 && !active.tumbling) {
        this._enterRetreat(w.retreatSec);
      } else {
        if (this.activeNeuron) this.activeNeuron.rope.active = false;
        this.phase = 'resolving';
        this.resolveGrace = this.isTraining ? 0.35 : 0.75;
        this.resolveElapsed = 0;
      }
    }

    if (this.phase === 'resolving') {
      this.resolveElapsed = (this.resolveElapsed || 0) + simDt;
      const anyActiveMine = this.mines.some((m) => m.triggered);
      const anyDying = this.neurons.some((n) => n.dying);
      const anyMoving = this.neurons.some((n) => !n.isSettled());
      const anyWeaponsActive =
        this.projectiles.length > 0 ||
        this.sheeps.length > 0 ||
        this.monoliths.length > 0 ||
        this.pendingStrikes.length > 0 ||
        this.pendingHerd.length > 0;
      const maxResolve = anyDying ? 8.0 : this.isTraining ? 1.8 : 4.6;
      if (
        (!anyWeaponsActive && !anyActiveMine && !anyDying && !anyMoving) ||
        (!anyWeaponsActive && !anyActiveMine && this.resolveElapsed >= maxResolve)
      ) {
        this.resolveGrace -= simDt;
        if (this.resolveGrace <= 0 || this.resolveElapsed >= maxResolve) {
          this.resolveElapsed = 0;
          if (this.isOnline && this.isLocalControllerForActive()) {
            this._finishOnlineTurn();
          } else {
            if (this.turnWeaponUsed) {
              this._submitTurnTelemetryIfNeeded(this.turnWeaponUsed, this.turnPowerUsed, this.turnTargetUsed);
            }
            this.nextTurn();
          }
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

  _resolveNeuronCollisions(dt) {
    // Tick pair cooldowns
    for (const [key, t] of this._pairBumpCooldowns) {
      const rem = t - dt;
      if (rem <= 0) this._pairBumpCooldowns.delete(key);
      else this._pairBumpCooldowns.set(key, rem);
    }

    const list = this.neurons;
    const len = list.length;
    for (let i = 0; i < len; i++) {
      const a = list[i];
      if (!a.alive || a.dying) continue;
      for (let j = i + 1; j < len; j++) {
        const b = list[j];
        if (!b.alive || b.dying) continue;

        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        const minD = a.radius + b.radius; // 28px
        if (dist >= minD) continue;

        const aSpd = Math.hypot(a.vx, a.vy);
        const bSpd = Math.hypot(b.vx, b.vy);
        const aDynamic = !a.grounded || a.tumbling || a.skidding || aSpd > 38;
        const bDynamic = !b.grounded || b.tumbling || b.skidding || bSpd > 38;
        if (!aDynamic && !bDynamic) continue;

        const pairKey = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        if (this._pairBumpCooldowns.has(pairKey)) continue;

        let nx = dist > 0.01 ? dx / dist : (a.facing || 1);
        let ny = dist > 0.01 ? dy / dist : 0;
        // If one neuron lands directly on another's head, add clean sideways deflection so both slide/fall apart!
        if (Math.abs(nx) < 0.32) {
          const sign =
            Math.abs(dx) > 1 ? Math.sign(dx) : Math.abs(a.vx - b.vx) > 5 ? Math.sign(a.vx - b.vx) : a.facing || 1;
          nx = sign * 0.68;
          const nLen = Math.hypot(nx, ny) || 1;
          nx /= nLen;
          ny /= nLen;
        }

        // Gently separate overlap
        const push = (minD - dist) * 0.52;
        a.x = clamp(a.x - nx * push, 22, WORLD_WIDTH - 22);
        a.y = clamp(a.y - ny * push, 20, WORLD_HEIGHT + 40);
        b.x = clamp(b.x + nx * push, 22, WORLD_WIDTH - 22);
        b.y = clamp(b.y + ny * push, 20, WORLD_HEIGHT + 40);

        const relVx = a.vx - b.vx;
        const relVy = a.vy - b.vy;
        const relSpd = Math.hypot(relVx, relVy);
        const normalRel = Math.abs(relVx * nx + relVy * ny);
        const imp = clamp(Math.max(130, normalRel * 0.72 + relSpd * 0.34), 130, 340);

        // Knock BOTH off their footing so both fall or slide down the slope (classic Worms!)
        const avgVx = (a.vx + b.vx) * 0.35;
        b.vx = clamp(b.vx + nx * imp + avgVx * 0.45, -360, 360);
        b.vy = clamp(Math.min(b.vy + ny * imp * 0.45 - 92, -82), -340, 340);
        a.vx = clamp(a.vx - nx * imp * 0.62 + avgVx * 0.3, -360, 360);
        a.vy = clamp(Math.min(a.vy * 0.35 - 76, -68), -340, 340);

        a.grounded = false;
        b.grounded = false;
        a.skidding = false;
        b.skidding = false;
        a.idleAction = 'none';
        b.idleAction = 'none';
        a.fallPeakY = Math.min(a.fallPeakY, a.y);
        b.fallPeakY = Math.min(b.fallPeakY, b.y);
        a.squashX = 1.22;
        a.squashY = 0.8;
        b.squashX = 1.22;
        b.squashY = 0.8;

        if (imp > 165) {
          a.tumbling = true;
          b.tumbling = true;
          a.tumbleSpin = (a.vx >= 0 ? 1 : -1) * clamp(imp * 0.035, 5, 13);
          b.tumbleSpin = (b.vx >= 0 ? 1 : -1) * clamp(imp * 0.035, 5, 13);
        }

        a._resolveOverlap(this.terrain);
        b._resolveOverlap(this.terrain);

        this._pairBumpCooldowns.set(pairKey, 0.24);
        this.audio.playBounce(clamp(imp / 320, 0.28, 0.85));
        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5;
        this.particles.spawnBurst(mx, my, '#fef08a', 8, this.settings.particlesMult);
        if (imp > 185) {
          this.particles.spawnCallout(mx, my - 26, '💥 СТОЛКНОВЕНИЕ!', '#fef08a');
        }
      }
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
      if (this.monoliths.length > 0) {
        this.focusOn(this.monoliths[0].x, Math.max(180, this.monoliths[0].y));
      } else if (this.sheeps.length > 0) {
        this.focusOn(this.sheeps[0].x, this.sheeps[0].y);
      } else if (this.projectiles.length > 0) {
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
    if (!this.isLocalHumanTurn()) return;
    if (this.phase !== 'aiming' && this.phase !== 'retreat') return;

    this.camera.manualPan = false;
    if (this.isTraining) {
      this.trainingChecklist.jumped = true;
      this.syncHud();
    }

    if (n.rope.active) {
      n.rope.active = false;
      n.vy = Math.min(n.vy * 0.6 - 220, -295);
      n.vx = clamp(n.vx * 1.08 + n.facing * 65, -360, 360);
      n._resolveOverlap(this.terrain);
      n.squashX = 0.8;
      n.squashY = 1.24;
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
        if (this.isLocalHumanTurn()) this.activateOverdrive();
        return;
      }
      if (e.code === 'KeyK') {
        this.audio.ensureContext();
        this.cutCrateParachutes();
        return;
      }
      if (e.code === 'KeyX') {
        this.skipCurrentTurn();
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
        this.beginCharge();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      if (e.code === 'Space' && this.phase === 'charging') {
        this.releaseCharge();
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

      if (this.activePointers.size === 2) {
        const pts = [...this.activePointers.values()];
        this.pinchStartDist = Math.hypot(pts[1].sx - pts[0].sx, pts[1].sy - pts[0].sy) || 1;
        this.pinchStartZoom = this.camera.targetZoom;
        this.isPanning = false;
        return;
      }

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

      if (wasTap && !this.inLobby && !this.paused && this.mouseWorld) {
        // Direct tap on a parachuting crate (box or canopy) cuts its parachute immediately!
        for (const c of this.crates) {
          if (!c.alive || !c.parachuting) continue;
          const dx = this.mouseWorld.x - c.x;
          const dy = this.mouseWorld.y - (c.y - 14);
          if (Math.hypot(dx, dy) < 38) {
            this.audio.ensureContext();
            this.cutCrateParachutes(c);
            this.panStart = null;
            return;
          }
        }

        if (this.isLocalHumanTurn() && this.phase === 'aiming') {
          const w = WEAPON_BY_ID[this.selectedWeaponId];
          if (
            w &&
            (w.category === 'target' ||
              w.category === 'teleport' ||
              w.category === 'girder' ||
              w.category === 'homing' ||
              w.category === 'donkey')
          ) {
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
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', () => {
        this._tabHidden = !!document.hidden;
        if (!this._tabHidden) {
          this._lastFrame = performance.now();
          this._acc = 0;
        }
      });
    }

    const tick = (now) => {
      if (!this._tabHidden) {
        const rawDt = Math.min(0.05, Math.max(0, (now - this._lastFrame) / 1000));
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
      } else {
        this._lastFrame = now;
      }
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
