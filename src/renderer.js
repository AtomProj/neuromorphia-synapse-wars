// ============================================================================
// NEUROMORPHIA: NEURONS (Нейронс) — Sleek Bioluminescent Neuron & 22-Action Renderer
// ============================================================================

class GameRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.time = 0;
    this.dpr = 1;
    this.viewW = 1280;
    this.viewH = 720;

    // Cached gradients & reusable typed buffers for zero-GC 60 FPS rendering
    this._bgGradCache = { key: '', grad: null };
    this._rayGradCache = { key: '', grad: null };
    this._waterGradCache = { key: '', grad: null };
    this._wavePtsX = new Float32Array(256);
    this._wavePtsY = new Float32Array(256);

    this.bgNodes = Array.from({ length: 36 }, () => ({
      x: Math.random() * WORLD_WIDTH,
      y: 40 + Math.random() * (WORLD_HEIGHT - 160),
      depth: 0.22 + Math.random() * 0.33,
      r: 2.5 + Math.random() * 3.7,
      phase: Math.random() * Math.PI * 2,
    }));
    this.bgEdges = [];
    for (let i = 0; i < this.bgNodes.length; i++) {
      for (let j = i + 1; j < this.bgNodes.length; j++) {
        const a = this.bgNodes[i];
        const b = this.bgNodes[j];
        if (Math.hypot(a.x - b.x, a.y - b.y) < 340) {
          this.bgEdges.push({ a, b, pulseT: Math.random(), speed: 0.18 + Math.random() * 0.37 });
        }
      }
    }

    this.windMotes = Array.from({ length: 64 }, () => ({
      x: Math.random() * WORLD_WIDTH,
      y: 40 + Math.random() * (WORLD_HEIGHT - 100),
      r: 1.2 + Math.random() * 2.0,
      alpha: 0.2 + Math.random() * 0.45,
      phase: Math.random() * Math.PI * 2,
    }));

    this.bubbles = Array.from({ length: 32 }, () => ({
      x: 20 + Math.random() * (WORLD_WIDTH - 40),
      y: Math.random() * 140,
      r: 1.5 + Math.random() * 3.3,
      spd: 14 + Math.random() * 24,
    }));
  }

  resize(highDpi = true) {
    const rect = this.canvas.getBoundingClientRect();
    this.viewW = Math.max(320, rect.width || window.innerWidth);
    this.viewH = Math.max(240, rect.height || window.innerHeight);
    this.dpr = highDpi ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    this.canvas.width = Math.round(this.viewW * this.dpr);
    this.canvas.height = Math.round(this.viewH * this.dpr);
    this._bgGradCache.key = '';
    this._rayGradCache.key = '';
  }

  render(game, dt) {
    this.time += dt;
    const ctx = this.ctx;
    const theme = game.theme;
    const s = game.settings;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // 1. Living Depth Background (cached gradient)
    const bgKey = `${theme.id}:${this.viewW}:${this.viewH}`;
    if (this._bgGradCache.key !== bgKey) {
      const bgGrad = ctx.createLinearGradient(0, 0, 0, this.viewH);
      bgGrad.addColorStop(0, theme.bgTop);
      bgGrad.addColorStop(0.55, theme.bgMid);
      bgGrad.addColorStop(1, theme.bgBot);
      this._bgGradCache.key = bgKey;
      this._bgGradCache.grad = bgGrad;
    }
    ctx.fillStyle = this._bgGradCache.grad;
    ctx.fillRect(0, 0, this.viewW, this.viewH);

    if (s.ambientWeb) {
      this._drawDistantCorticalSilhouettes(ctx, game, theme);
      this._drawAmbientWeb(ctx, game, theme, dt);
    }

    const cam = game.camera;
    const shakeX = s.shakeAndSlowmo ? cam.shakeX : 0;
    const shakeY = s.shakeAndSlowmo ? cam.shakeY : 0;

    // Visible world bounds for viewport-clipped terrain & water blitting
    const halfVisW = (this.viewW * 0.5) / cam.zoom + 64;
    const halfVisH = (this.viewH * 0.5) / cam.zoom + 64;
    const visLeft = cam.x - halfVisW;
    const visRight = cam.x + halfVisW;
    const visTop = cam.y - halfVisH;
    const visBottom = cam.y + halfVisH;

    ctx.save();
    ctx.translate(this.viewW * 0.5 + shakeX, this.viewH * 0.5 + shakeY);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    this._drawWindMotes(ctx, game, theme, dt, visLeft, visRight);

    // Viewport-clipped terrain blit (avoids drawing offscreen pixels when zoomed)
    const sx = Math.max(0, Math.floor(visLeft));
    const sy = Math.max(0, Math.floor(visTop));
    const ex = Math.min(WORLD_WIDTH, Math.ceil(visRight));
    const ey = Math.min(WORLD_HEIGHT, Math.ceil(visBottom));
    if (ex > sx && ey > sy) {
      ctx.drawImage(game.terrain.canvas, sx, sy, ex - sx, ey - sy, sx, sy, ex - sx, ey - sy);
    }

    this._drawCraterEmbers(ctx, game.particles);

    if (s.synapseFeatures || game.isTraining) {
      this._drawSynapseNodes(ctx, game, s.glow);
      this._drawPortals(ctx, game, s.glow);
    }

    this._drawGravestones(ctx, game, s.glow);
    this._drawMines(ctx, game, s.glow);
    this._drawCrates(ctx, game, s.glow);

    // Running Sheep & Mad Herd Chargers!
    this._drawSheeps(ctx, game, s.glow);

    const active = game.getActiveNeuron();
    if (active && active.alive && active.rope.active) {
      this._drawRope(ctx, active, s.glow);
    }

    // Homing Missile Beacon Marker!
    if (game.homingTarget && game.selectedWeaponId === 'homing') {
      this._drawHomingBeacon(ctx, game.homingTarget.x, game.homingTarget.y);
    }

    // Sleek Modern Bioluminescent Neurons
    for (const n of game.neurons) {
      if (!n.alive) continue;
      this._drawNeuron(ctx, n, n === active, game, s.glow);
    }

    // Aiming Reticle, Degree Readout, Girder/Monolith Preview & Portal-Aware Trajectory
    if (active && active.alive && !active.dying && (game.phase === 'aiming' || game.phase === 'charging')) {
      const canShow = game.isLocalHumanTurn();
      if (canShow || game.phase === 'charging') {
        this._drawAimingOverlay(ctx, active, game, canShow);
      }
    }

    this._drawProjectiles(ctx, game, s.glow);
    this._drawMonoliths(ctx, game, s.glow);
    this._drawParticles(ctx, game.particles, s.glow);
    this._drawWater(ctx, game, theme, s.waterDetail, dt, visLeft, visRight);
    this._drawFloatingTexts(ctx, game.particles);

    ctx.restore();

    if (game.armageddonFlash > 0) {
      const intensity = clamp(game.armageddonFlash / 2.8, 0, 1);
      const pulse = (0.18 + Math.sin(this.time * 10) * 0.06) * intensity;
      const armGrad = ctx.createRadialGradient(
        this.viewW * 0.5,
        this.viewH * 0.35,
        this.viewW * 0.16,
        this.viewW * 0.5,
        this.viewH * 0.5,
        this.viewW * 0.7
      );
      armGrad.addColorStop(0, 'rgba(249, 115, 22, 0)');
      armGrad.addColorStop(0.7, `rgba(234, 88, 12, ${pulse * 0.7})`);
      armGrad.addColorStop(1, `rgba(220, 38, 38, ${pulse})`);
      ctx.fillStyle = armGrad;
      ctx.fillRect(0, 0, this.viewW, this.viewH);
    }

    if (game.overdriveArmed) {
      const pulse = 0.14 + Math.sin(this.time * 7) * 0.05;
      const ovGrad = ctx.createRadialGradient(
        this.viewW * 0.5,
        this.viewH * 0.5,
        this.viewW * 0.25,
        this.viewW * 0.5,
        this.viewH * 0.5,
        this.viewW * 0.65
      );
      ovGrad.addColorStop(0, 'rgba(254, 240, 138, 0)');
      ovGrad.addColorStop(1, `rgba(254, 215, 70, ${pulse})`);
      ctx.fillStyle = ovGrad;
      ctx.fillRect(0, 0, this.viewW, this.viewH);
    }

    this._drawMinimap(ctx, game, theme);
    ctx.restore();
  }

  _drawDistantCorticalSilhouettes(ctx, game, theme) {
    const cam = game.camera;
    ctx.save();
    const rayKey = `${theme.id}:${this.viewW}:${this.viewH}`;
    if (this._rayGradCache.key !== rayKey) {
      const rayGrad = ctx.createLinearGradient(this.viewW * 0.25, 0, this.viewW * 0.55, this.viewH);
      rayGrad.addColorStop(0, theme.light ? 'rgba(255,255,255,0.22)' : 'rgba(110, 235, 235, 0.05)');
      rayGrad.addColorStop(1, 'rgba(0,0,0,0)');
      this._rayGradCache.key = rayKey;
      this._rayGradCache.grad = rayGrad;
    }
    ctx.fillStyle = this._rayGradCache.grad;
    ctx.beginPath();
    ctx.moveTo(this.viewW * 0.12, 0);
    ctx.lineTo(this.viewW * 0.42, 0);
    ctx.lineTo(this.viewW * 0.68, this.viewH);
    ctx.lineTo(this.viewW * 0.28, this.viewH);
    ctx.closePath();
    ctx.fill();

    const layers = [
      { depth: 0.18, yBase: this.viewH * 0.66, amp: 52, freq: 0.0055, alpha: theme.light ? 0.14 : 0.22 },
      { depth: 0.32, yBase: this.viewH * 0.76, amp: 42, freq: 0.0082, alpha: theme.light ? 0.18 : 0.28 },
    ];
    ctx.fillStyle = theme.tissueCore;
    for (const L of layers) {
      ctx.globalAlpha = L.alpha;
      ctx.beginPath();
      ctx.moveTo(0, this.viewH);
      for (let x = 0; x <= this.viewW + 40; x += 36) {
        const wx = x + cam.x * L.depth;
        const y =
          L.yBase +
          Math.sin(wx * L.freq) * L.amp +
          Math.cos(wx * L.freq * 2.1 + 1.3) * (L.amp * 0.42);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(this.viewW, this.viewH);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  _drawAmbientWeb(ctx, game, theme, dt) {
    const cam = game.camera;
    const halfW = this.viewW * 0.5;
    const halfH = this.viewH * 0.5;
    ctx.save();

    // Batched edges in a single stroke path (~120x fewer draw calls!)
    ctx.strokeStyle = theme.ambientWeb;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    for (let i = 0; i < this.bgEdges.length; i++) {
      const edge = this.bgEdges[i];
      edge.pulseT = (edge.pulseT + dt * edge.speed) % 1;
      const ax = (edge.a.x - cam.x) * edge.a.depth + halfW;
      const ay = (edge.a.y - cam.y) * edge.a.depth + halfH;
      const bx = (edge.b.x - cam.x) * edge.b.depth + halfW;
      const by = (edge.b.y - cam.y) * edge.b.depth + halfH;
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    }
    ctx.stroke();

    // Batched edge pulses in a single fill path
    ctx.fillStyle = theme.ambientPulse;
    ctx.beginPath();
    for (let i = 0; i < this.bgEdges.length; i++) {
      const edge = this.bgEdges[i];
      const ax = (edge.a.x - cam.x) * edge.a.depth + halfW;
      const ay = (edge.a.y - cam.y) * edge.a.depth + halfH;
      const bx = (edge.b.x - cam.x) * edge.b.depth + halfW;
      const by = (edge.b.y - cam.y) * edge.b.depth + halfH;
      const px = ax + (bx - ax) * edge.pulseT;
      const py = ay + (by - ay) * edge.pulseT;
      ctx.moveTo(px + 2.0, py);
      ctx.arc(px, py, 2.0, 0, Math.PI * 2);
    }
    ctx.fill();

    // Batched outer halos + inner cores for ambient nodes
    ctx.fillStyle = theme.ambientWeb;
    ctx.beginPath();
    for (let i = 0; i < this.bgNodes.length; i++) {
      const node = this.bgNodes[i];
      const nx = (node.x - cam.x) * node.depth + halfW;
      const ny = (node.y - cam.y) * node.depth + halfH;
      const glowR = node.r * (0.9 + Math.sin(this.time * 1.6 + node.phase) * 0.25) * 2.2;
      ctx.moveTo(nx + glowR, ny);
      ctx.arc(nx, ny, glowR, 0, Math.PI * 2);
    }
    ctx.fill();

    ctx.fillStyle = theme.ambientPulse;
    ctx.beginPath();
    for (let i = 0; i < this.bgNodes.length; i++) {
      const node = this.bgNodes[i];
      const nx = (node.x - cam.x) * node.depth + halfW;
      const ny = (node.y - cam.y) * node.depth + halfH;
      const coreR = node.r * (0.9 + Math.sin(this.time * 1.6 + node.phase) * 0.25) * 0.65;
      ctx.moveTo(nx + coreR, ny);
      ctx.arc(nx, ny, coreR, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.restore();
  }

  _drawWindMotes(ctx, game, theme, dt, visLeft = -100, visRight = WORLD_WIDTH + 100) {
    const count = Math.min(
      this.windMotes.length,
      Math.max(12, Math.floor(this.windMotes.length * clamp(game.settings.particlesMult, 0.3, 1.4)))
    );
    const wl = game.visualWaterLevel ?? game.waterLevel;
    for (let i = 0; i < count; i++) {
      const m = this.windMotes[i];
      m.x += (game.wind * 0.48 + Math.sin(this.time + m.phase) * 8) * dt;
      m.y += (Math.cos(this.time * 0.9 + m.phase) * 10 - 3) * dt;
      if (m.x < 0) m.x += WORLD_WIDTH;
      if (m.x > WORLD_WIDTH) m.x -= WORLD_WIDTH;
      if (m.y < 30) m.y = wl - 40;
      if (m.y > wl - 20) m.y = 40;
    }

    // Two batched alpha passes instead of 64 separate fill calls
    ctx.save();
    ctx.fillStyle = theme.windParticle;
    ctx.globalAlpha = 0.28;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const m = this.windMotes[i];
      if (m.alpha >= 0.42 || m.x < visLeft || m.x > visRight) continue;
      ctx.moveTo(m.x + m.r, m.y);
      ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
    }
    ctx.fill();

    ctx.globalAlpha = 0.54;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const m = this.windMotes[i];
      if (m.alpha < 0.42 || m.x < visLeft || m.x > visRight) continue;
      ctx.moveTo(m.x + m.r, m.y);
      ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.restore();
  }

  _drawCraterEmbers(ctx, ps) {
    if (!ps.embers || ps.embers.length === 0) return;
    ctx.save();
    for (const em of ps.embers) {
      const a = clamp(em.life / em.maxLife, 0, 1) * 0.35;
      ctx.strokeStyle = em.color;
      ctx.globalAlpha = a * (0.7 + Math.sin(this.time * 8 + em.x) * 0.3);
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(em.x, em.y, em.r + 1.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawHomingBeacon(ctx, x, y) {
    ctx.save();
    const r = 18 + Math.sin(this.time * 8) * 3;
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.arc(x, y, r, this.time * 2, this.time * 2 + Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.arc(x, y, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '800 10px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('ЦЕЛЬ', x, y - r - 6);
    ctx.restore();
  }

  _drawPortals(ctx, game, glow) {
    if (!game.portals || game.portals.length < 2) return;
    const [pA, pB] = game.portals;
    ctx.save();

    ctx.strokeStyle = 'rgba(140, 240, 240, 0.14)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 10]);
    ctx.beginPath();
    ctx.moveTo(pA.x, pA.y);
    ctx.quadraticCurveTo((pA.x + pB.x) * 0.5, Math.min(pA.y, pB.y) - 90, pB.x, pB.y);
    ctx.stroke();
    ctx.setLineDash([]);

    for (const p of game.portals) {
      const pulse = 1 + Math.sin(p.phase) * 0.08 + p.flash * 0.35;
      const r = p.radius * pulse;

      if (glow) {
        const g = ctx.createRadialGradient(p.x, p.y, 4, p.x, p.y, r * 2.0);
        g.addColorStop(0, `${p.color}77`);
        g.addColorStop(0.55, `${p.color}22`);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 2.0, 0, Math.PI * 2);
        ctx.fill();
      }

      const coreG = ctx.createRadialGradient(p.x, p.y, 2, p.x, p.y, r);
      coreG.addColorStop(0, '#041018');
      coreG.addColorStop(0.68, `${p.color}44`);
      coreG.addColorStop(1, p.color);
      ctx.fillStyle = coreG;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = p.color;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 0.94, p.phase, p.phase + Math.PI * 1.3);
      ctx.stroke();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 0.64, -p.phase * 1.5, -p.phase * 1.5 + Math.PI * 1.15);
      ctx.stroke();

      ctx.font = '800 11px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(p.label, p.x, p.y);
    }
    ctx.restore();
  }

  _drawSynapseNodes(ctx, game, glow) {
    ctx.save();
    for (let i = 0; i < game.synapseNodes.length; i++) {
      const a = game.synapseNodes[i];
      if (!a.active) continue;
      for (let j = i + 1; j < game.synapseNodes.length; j++) {
        const b = game.synapseNodes[j];
        if (!b.active) continue;
        if (Math.hypot(a.x - b.x, a.y - b.y) < 340) {
          ctx.strokeStyle = 'rgba(103, 232, 249, 0.18)';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 7]);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }

    for (const node of game.synapseNodes) {
      if (!node.active) continue;
      const pulse = 1 + Math.sin(node.phase) * 0.16;
      if (glow) {
        const g = ctx.createRadialGradient(node.x, node.y, 2, node.x, node.y, 30 * pulse);
        g.addColorStop(0, 'rgba(126, 252, 233, 0.72)');
        g.addColorStop(0.55, 'rgba(56, 217, 192, 0.2)');
        g.addColorStop(1, 'rgba(56, 217, 192, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(node.x, node.y, 30 * pulse, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = '#67e8f9';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(node.x, node.y, 11.5 * pulse, node.phase, node.phase + Math.PI * 1.35);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(node.x, node.y, 8 * pulse, -node.phase * 1.3, -node.phase * 1.3 + Math.PI);
      ctx.stroke();

      ctx.fillStyle = '#ecfeff';
      ctx.beginPath();
      ctx.arc(node.x, node.y, 5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _drawSheeps(ctx, game, glow) {
    if (!game.sheeps || game.sheeps.length === 0) return;
    ctx.save();
    for (const sh of game.sheeps) {
      if (!sh.alive) continue;
      const isCharger = sh.variant === 'charger';
      ctx.save();
      ctx.translate(sh.x, sh.y);
      ctx.scale(sh.dir, 1);

      if (isCharger) {
        // Mad Herd Electric Bio-Charger (rapid horned synaptic bull!)
        if (glow) {
          ctx.fillStyle = 'rgba(56, 242, 216, 0.34)';
          ctx.beginPath();
          ctx.arc(0, 0, 24, 0, Math.PI * 2);
          ctx.fill();
        }
        const bounce = Math.abs(Math.sin(sh.phase)) * 2.8;
        // Sleek muscular electric capsule body
        const bGrad = ctx.createLinearGradient(-10, -8, 12, 8);
        bGrad.addColorStop(0, '#0f2938');
        bGrad.addColorStop(0.55, '#14b8a6');
        bGrad.addColorStop(1, '#38f2d8');
        ctx.fillStyle = bGrad;
        ctx.strokeStyle = '#fef08a';
        ctx.lineWidth = 1.7;
        ctx.beginPath();
        ctx.ellipse(0, -1 - bounce, 11.5, 7.6, -0.08, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Crackling dorsal surge ridge
        ctx.strokeStyle = '#ecfeff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(-8, -6 - bounce);
        ctx.lineTo(-3, -10 - bounce);
        ctx.lineTo(1, -7 - bounce);
        ctx.lineTo(6, -11 - bounce);
        ctx.stroke();

        // Glowing forward-swept energy horns!
        ctx.strokeStyle = '#fef08a';
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(8, -4 - bounce);
        ctx.quadraticCurveTo(15, -10 - bounce, 17, -4 - bounce);
        ctx.stroke();

        // Fierce glowing eye
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(7.5, -2.5 - bounce, 2.0, 0, Math.PI * 2);
        ctx.fill();

        // Rapid energetic charging strides
        ctx.strokeStyle = '#38f2d8';
        ctx.lineWidth = 2.3;
        const leg = Math.sin(sh.phase) * 5.2;
        ctx.beginPath();
        ctx.moveTo(-5, 5);
        ctx.lineTo(-5 + leg, 11.5);
        ctx.moveTo(5, 5);
        ctx.lineTo(5 - leg, 11.5);
        ctx.stroke();
      } else {
        if (glow) {
          ctx.fillStyle = 'rgba(240, 171, 252, 0.3)';
          ctx.beginPath();
          ctx.arc(0, 0, 22, 0, Math.PI * 2);
          ctx.fill();
        }

        // Cute glowing cloud-like Bio-Sheep body
        ctx.fillStyle = '#fdf4ff';
        ctx.strokeStyle = '#e879f9';
        ctx.lineWidth = 1.8;
        const bounce = Math.abs(Math.sin(sh.phase)) * 2.5;
        ctx.beginPath();
        ctx.arc(-4, -bounce, 7.5, 0, Math.PI * 2);
        ctx.arc(3, -1 - bounce, 7.5, 0, Math.PI * 2);
        ctx.arc(0, -5 - bounce, 6.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Tiny sleek face & ears
        ctx.fillStyle = '#1e1b4b';
        ctx.beginPath();
        ctx.ellipse(9, -2 - bounce, 5.2, 4.5, 0.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(10.5, -3.2 - bounce, 1.4, 0, Math.PI * 2);
        ctx.fill();

        // Little running pads
        ctx.strokeStyle = '#f0abfc';
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'round';
        const leg = Math.sin(sh.phase) * 4;
        ctx.beginPath();
        ctx.moveTo(-4, 6);
        ctx.lineTo(-4 + leg, 11);
        ctx.moveTo(4, 6);
        ctx.lineTo(4 - leg, 11);
        ctx.stroke();
      }

      ctx.restore();

      ctx.font = '800 10.5px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = sh.fuse < 1.5 ? '#ff786e' : isCharger ? '#38f2d8' : '#f0abfc';
      ctx.fillText(Math.ceil(sh.fuse).toString(), sh.x, sh.y - 18);
    }
    ctx.restore();
  }

  _drawGravestones(ctx, game, glow) {
    ctx.save();
    for (const g of game.gravestones) {
      ctx.save();
      ctx.translate(g.x, g.y);

      ctx.fillStyle = 'rgba(0,0,0,0.34)';
      ctx.beginPath();
      ctx.ellipse(0, 9, 10, 3, 0, 0, Math.PI * 2);
      ctx.fill();

      const grad = ctx.createLinearGradient(0, -19, 0, 9);
      grad.addColorStop(0, '#1e3a4c');
      grad.addColorStop(1, '#0b1822');
      ctx.fillStyle = grad;
      ctx.strokeStyle = g.color;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(-8, 9);
      ctx.lineTo(-7, -11);
      ctx.lineTo(0, -20);
      ctx.lineTo(7, -11);
      ctx.lineTo(8, 9);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = g.color;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(0, -13);
      ctx.lineTo(0, -1);
      ctx.moveTo(-4, -8);
      ctx.lineTo(4, -8);
      ctx.stroke();

      const wx = Math.sin(this.time * 2.2 + g.x) * 6;
      const wy = -26 + Math.cos(this.time * 3.1 + g.y) * 2.5;
      if (glow) {
        ctx.fillStyle = `${g.color}55`;
        ctx.beginPath();
        ctx.arc(wx, wy, 5.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(wx, wy, 2.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  _drawMines(ctx, game, glow) {
    ctx.save();
    for (const m of game.mines) {
      if (!m.alive) continue;

      if (m.isDynamite) {
        // High-energy glowing Dynamite bio-cell bundle!
        const blink = Math.sin(m.pulse) > 0;
        if (glow) {
          ctx.fillStyle = blink ? 'rgba(239, 68, 68, 0.34)' : 'rgba(254, 240, 138, 0.16)';
          ctx.beginPath();
          ctx.arc(m.x, m.y, 24, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = '#dc2626';
        ctx.strokeStyle = '#fecaca';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.roundRect(m.x - 8, m.y - 8, 6, 16, 2);
        ctx.roundRect(m.x - 2, m.y - 9, 6, 17, 2);
        ctx.roundRect(m.x + 4, m.y - 8, 6, 16, 2);
        ctx.fill();
        ctx.stroke();

        // Sparking top fuse
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(m.x + Math.sin(this.time * 24) * 2, m.y - 12, 3.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = '800 12px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = m.fuse < 1.8 ? '#ff786e' : '#fef08a';
        ctx.fillText(Math.ceil(m.fuse).toString(), m.x, m.y - 20);
        continue;
      }

      const blink = Math.sin(m.pulse) > 0;
      const lightColor = m.triggered ? (blink ? '#ff4444' : '#fde047') : m.armed ? '#fb7165' : '#94a3b8';

      if (m.armed) {
        const radarT = (this.time * (m.triggered ? 2.4 : 0.7) + m.x * 0.01) % 1;
        ctx.strokeStyle = m.triggered ? '#ff5555' : '#fb7165';
        ctx.globalAlpha = (1 - radarT) * 0.35;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(m.x, m.y, 10 + radarT * 36, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      if (glow && (m.armed || m.triggered)) {
        ctx.fillStyle = m.triggered ? 'rgba(255, 68, 68, 0.28)' : 'rgba(251, 113, 101, 0.16)';
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.triggered ? 24 : 15, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(m.x - 6, m.y + 3);
      ctx.lineTo(m.x - 11, m.y + 8);
      ctx.moveTo(m.x + 6, m.y + 3);
      ctx.lineTo(m.x + 11, m.y + 8);
      ctx.moveTo(m.x, m.y + 4);
      ctx.lineTo(m.x, m.y + 9);
      ctx.stroke();

      ctx.fillStyle = '#1e293b';
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(m.x, m.y + 1, 9.5, 6.2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = lightColor;
      ctx.beginPath();
      ctx.arc(m.x, m.y - 1.5, 3.4, 0, Math.PI * 2);
      ctx.fill();

      if (m.triggered) {
        ctx.font = '800 11px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#fef08a';
        ctx.fillText(Math.ceil(m.fuse).toString(), m.x, m.y - 13);
      }
    }
    ctx.restore();
  }

  _drawCrates(ctx, game, glow) {
    ctx.save();
    for (const c of game.crates) {
      if (!c.alive) continue;
      const sway = c.parachuting ? Math.sin(c.bob) * 0.14 : 0;
      const cx = c.x;
      const cy = c.y + (c.parachuting ? Math.sin(c.bob * 1.4) * 2.5 : 0);
      const isWeapon = c.kind === 'weapon';
      const col = c.kind === 'medkit' ? '#4ade80' : c.kind === 'overdrive' ? '#fef08a' : '#f59e0b';
      const accentCol = isWeapon ? '#fef08a' : col;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(sway);

      if (c.parachuting) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.58)';
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.moveTo(-9, -9);
        ctx.lineTo(-19, -30);
        ctx.moveTo(9, -9);
        ctx.lineTo(19, -30);
        ctx.moveTo(0, -10);
        ctx.lineTo(0, -32);
        ctx.stroke();

        const canopyG = ctx.createRadialGradient(0, -34, 2, 0, -30, 22);
        canopyG.addColorStop(0, '#ffffff');
        canopyG.addColorStop(0.5, col);
        canopyG.addColorStop(1, 'rgba(0,0,0,0.18)');
        ctx.fillStyle = canopyG;
        ctx.globalAlpha = 0.7;
        ctx.beginPath();
        ctx.arc(0, -30, 20, Math.PI, 0);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = accentCol;
        ctx.lineWidth = 1.6;
        ctx.stroke();

        // Subtle animated ✂️ cut-chute hint pill above canopy
        const badgeY = -58 + Math.sin(this.time * 5 + c.bob) * 2.2;
        ctx.fillStyle = 'rgba(6, 16, 24, 0.78)';
        ctx.strokeStyle = 'rgba(254, 240, 138, 0.65)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.roundRect(-17, badgeY - 9, 34, 16, 7);
        ctx.fill();
        ctx.stroke();
        ctx.font = '700 9.5px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#fef08a';
        ctx.fillText('✂️ K', 0, badgeY - 0.5);
      } else {
        const beamG = ctx.createLinearGradient(0, -48, 0, 10);
        beamG.addColorStop(0, 'rgba(0,0,0,0)');
        beamG.addColorStop(1, `${col}38`);
        ctx.fillStyle = beamG;
        ctx.fillRect(-10, -48, 20, 58);

        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.beginPath();
        ctx.ellipse(0, 12, 12, 3.2, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      if (glow) {
        ctx.fillStyle = col;
        ctx.globalAlpha = isWeapon ? 0.28 : 0.22;
        ctx.beginPath();
        ctx.arc(0, 0, isWeapon ? 23 : 20, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      const podG = ctx.createLinearGradient(-12, -12, 12, 12);
      podG.addColorStop(0, isWeapon ? '#2b2214' : '#1e3444');
      podG.addColorStop(1, '#09151e');
      ctx.fillStyle = podG;
      ctx.strokeStyle = col;
      ctx.lineWidth = isWeapon ? 2.2 : 2;
      ctx.beginPath();
      ctx.roundRect(-12, -12, 24, 24, 6);
      ctx.fill();
      ctx.stroke();

      if (isWeapon) {
        ctx.strokeStyle = 'rgba(254, 240, 138, 0.55)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(-9, -9, 18, 18, 4);
        ctx.stroke();
      }

      ctx.fillStyle = accentCol;
      ctx.fillRect(-11, -11, 4, 2);
      ctx.fillRect(7, -11, 4, 2);
      ctx.fillRect(-11, 9, 4, 2);
      ctx.fillRect(7, 9, 4, 2);

      ctx.fillStyle = accentCol;
      ctx.font = '800 13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(c.kind === 'medkit' ? '+' : c.kind === 'overdrive' ? '⚡' : '★', 0, 0.5);

      ctx.restore();
    }
    ctx.restore();
  }

  _drawRope(ctx, neuron, glow) {
    ctx.save();
    const { ax, ay } = neuron.rope;
    if (glow) {
      ctx.strokeStyle = 'rgba(167, 243, 208, 0.35)';
      ctx.lineWidth = 6.5;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(neuron.x, neuron.y);
      ctx.stroke();
    }
    ctx.strokeStyle = '#a7f3d0';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(neuron.x, neuron.y);
    ctx.stroke();

    const dx = ax - neuron.x;
    const dy = ay - neuron.y;
    const d = Math.hypot(dx, dy);
    const beads = Math.min(12, Math.floor(d / 28));
    ctx.fillStyle = '#ecfeff';
    for (let i = 1; i <= beads; i++) {
      const t = i / (beads + 1);
      ctx.beginPath();
      ctx.arc(lerp(neuron.x, ax, t), lerp(neuron.y, ay, t), 2.1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#ecfeff';
    ctx.beginPath();
    ctx.arc(ax, ay, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ============================================================================
  // REDESIGNED SLEEK MODERN BIOLUMINESCENT NEURON (No weird spidery stick legs!)
  // ============================================================================
  _drawNeuron(ctx, n, isActive, game, glow) {
    // 0. Soft contact shadow when grounded
    if (n.grounded && !n.dying) {
      ctx.save();
      ctx.fillStyle = 'rgba(0, 0, 0, 0.30)';
      ctx.beginPath();
      ctx.ellipse(n.x, n.y + n.radius - 0.5, 13, 3.4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 1. Fluid Tapered Energy-Axon Ribbon Tail behind soma
    if (!n.dying && n.tail && n.tail.length > 1) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // Soft outer glow stroke
      if (glow) {
        ctx.strokeStyle = `${n.team.color}44`;
        ctx.lineWidth = 7.5;
        ctx.beginPath();
        ctx.moveTo(n.x - n.facing * 7, n.y + 4);
        for (const seg of n.tail) ctx.lineTo(seg.x, seg.y);
        ctx.stroke();
      }
      // Crisp tapered core ribbon
      let px = n.x - n.facing * 7;
      let py = n.y + 4;
      for (let i = 0; i < n.tail.length; i++) {
        const seg = n.tail[i];
        const t = 1 - i / n.tail.length;
        ctx.strokeStyle = i < 2 ? n.team.glow : n.team.color;
        ctx.globalAlpha = 0.85 * t;
        ctx.lineWidth = Math.max(1.2, 4.2 * t);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(seg.x, seg.y);
        ctx.stroke();
        px = seg.x;
        py = seg.y;
      }
      ctx.globalAlpha = 1;
      // Delicate terminal glow bead
      const tip = n.tail[n.tail.length - 1];
      ctx.fillStyle = n.team.core;
      ctx.beginPath();
      ctx.arc(tip.x, tip.y, 2.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    ctx.translate(n.x, n.y);

    const breathe = 1 + Math.sin(n.breathPhase) * 0.036;
    const swell = n.dying ? 1 + (1.05 - n.deathTimer) * 0.45 : 1;
    const teamColor = n.hurtFlash > 0.1 ? '#ffffff' : n.team.color;

    let idleTilt = 0;
    let idleBobY = Math.sin(n.breathPhase * 0.8) * 1.1;
    if (n.skidding && !n.dying) {
      idleTilt = -Math.sign(n.vx || n.facing) * 0.28;
      idleBobY = 1.6;
    } else if (n.idleAction === 'nibbling') {
      idleTilt = n.facing * (0.34 + Math.sin(n.idlePhase * 12) * 0.1);
      idleBobY = 2.6 + Math.abs(Math.sin(n.idlePhase * 12)) * 1.6;
    } else if (n.idleAction === 'thinking') {
      idleTilt = -n.facing * 0.13;
    } else if (n.idleAction === 'dozing') {
      idleBobY = Math.sin(n.idlePhase * 1.8) * 1.8;
    }

    // Soft layered bioluminescent aura
    if (glow) {
      const auraR = isActive ? 36 : 24;
      const ag = ctx.createRadialGradient(0, 0, 5, 0, 0, auraR);
      ag.addColorStop(0, isActive && game.overdriveArmed ? 'rgba(254, 240, 138, 0.7)' : `${n.team.color}55`);
      ag.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = ag;
      ctx.beginPath();
      ctx.arc(0, 0, auraR, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.save();
    ctx.translate(0, idleBobY);
    ctx.rotate(n.tumbleAngle + idleTilt);
    ctx.scale(breathe * swell * n.squashX, breathe * swell * n.squashY);

    // 2. Graceful Flowing Neural Ribbon Filaments sweeping off crown/back (NO spiky legs!)
    const fList = n.filaments || [];
    for (const f of fList) {
      const flow = Math.sin(this.time * f.speed + f.phase) * 0.25;
      const baseA = f.angle - n.facing * 0.25;
      const sx = Math.cos(baseA) * (n.radius * 0.72);
      const sy = Math.sin(baseA) * (n.radius * 0.72);
      const c1x = sx - n.facing * 6 + Math.cos(baseA + flow) * (f.len * 0.55);
      const c1y = sy + Math.sin(baseA + flow) * (f.len * 0.55);
      const ex = sx - n.facing * (8 + clamp(Math.abs(n.vx) * 0.04, 0, 6)) + Math.cos(baseA - flow * 0.7) * f.len;
      const ey = sy + Math.sin(baseA - flow * 0.7) * f.len;

      const fGrad = ctx.createLinearGradient(sx, sy, ex, ey);
      fGrad.addColorStop(0, teamColor);
      fGrad.addColorStop(0.6, n.team.glow);
      fGrad.addColorStop(1, 'rgba(255,255,255,0.08)');
      ctx.strokeStyle = fGrad;
      ctx.lineWidth = f.width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo(c1x, c1y, ex, ey);
      ctx.stroke();

      // Delicate glowing synaptic pearl tip
      ctx.fillStyle = n.team.core;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.arc(ex, ey, 1.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // 3. Clean Undulating Hover/Glide Energy-Cilia Pads neatly underneath (replaces stick legs!)
    const stepShift = n.isWalking ? Math.sin(n.walkPhase) * 3.8 : 0;
    const stepLift = n.isWalking ? Math.abs(Math.sin(n.walkPhase)) * 2.2 : 0;
    ctx.fillStyle = n.team.glow;
    ctx.globalAlpha = 0.88;
    ctx.beginPath();
    ctx.ellipse(-5 + stepShift, n.radius - 1.5 - stepLift * 0.6, 5.2, 2.7, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(5 - stepShift, n.radius - 1.5 + (n.isWalking ? -2.2 + stepLift * 0.6 : 0), 5.2, 2.7, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;

    // 4. Sleek Modern Translucent Glass-Capsule Soma
    const somaGrad = ctx.createRadialGradient(-4, -5.5, 1.5, 0, 0, n.radius + 1.5);
    somaGrad.addColorStop(0, '#ffffff');
    somaGrad.addColorStop(0.28, n.team.core);
    somaGrad.addColorStop(0.58, teamColor);
    somaGrad.addColorStop(0.92, n.team.dark);
    somaGrad.addColorStop(1, '#07121b');
    ctx.fillStyle = somaGrad;
    ctx.beginPath();
    // Smooth organic teardrop/orb silhouette (slightly fuller bottom, graceful rounded dome)
    ctx.ellipse(0, 0.5, n.radius, n.radius * 0.96, 0, 0, Math.PI * 2);
    ctx.fill();

    // Subtle crisp outer Fresnel rim
    ctx.strokeStyle = isActive ? '#ffffff' : n.team.glow;
    ctx.lineWidth = isActive ? 2.1 : 1.45;
    ctx.stroke();

    // Inner glowing nucleus core + delicate orbiting synapse sparks
    ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.beginPath();
    ctx.arc(-2.5 * n.facing, 3.2, 5.0, 0, Math.PI * 2);
    ctx.fill();
    for (const org of n.organelles) {
      const oa = org.ang + this.time * org.spd;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.beginPath();
      ctx.arc(Math.cos(oa) * org.dist, Math.sin(oa) * org.dist + 1, org.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Crisp glossy upper glass reflection
    ctx.fillStyle = 'rgba(255, 255, 255, 0.46)';
    ctx.beginPath();
    ctx.ellipse(-4.6, -6.2, 5.0, 2.2, -0.45, 0, Math.PI * 2);
    ctx.fill();

    // Sleek minimal Team Bio-Crest floating gracefully on crown
    this._drawTeamCrest(ctx, n);

    if (n.isTargetDummy) {
      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(0, 0, n.radius + 6, this.time * 1.6, this.time * 1.6 + Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 5. Large Expressive Glossy Modern Eyes & Dynamic Mouth
    const eyeOffX = n.facing * 3.6;
    let lookX = Math.cos(n.aimAngle) * 1.6;
    let lookY = Math.sin(n.aimAngle) * 1.4;
    if (n.idleAction === 'thinking') {
      lookX = n.facing * 1.0;
      lookY = -1.9;
    } else if (n.idleAction === 'looking') {
      lookX = Math.sin(n.idlePhase * 3.2) * 2.1;
      lookY = -0.3;
    } else if (n.idleAction === 'nibbling') {
      lookX = n.facing * 1.2;
      lookY = 1.8;
    }

    const eyePositions = [
      { x: eyeOffX - 3.6, y: -2.0 },
      { x: eyeOffX + 3.6, y: -2.0 },
    ];

    if (n.dying) {
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.9;
      for (const ep of eyePositions) {
        ctx.beginPath();
        ctx.moveTo(ep.x - 2.4, ep.y - 2.4);
        ctx.lineTo(ep.x + 2.4, ep.y + 2.4);
        ctx.moveTo(ep.x + 2.4, ep.y - 2.4);
        ctx.lineTo(ep.x - 2.4, ep.y + 2.4);
        ctx.stroke();
      }
    } else if (n.idleAction === 'dozing') {
      ctx.strokeStyle = '#0c1622';
      ctx.lineWidth = 1.8;
      for (const ep of eyePositions) {
        ctx.beginPath();
        ctx.arc(ep.x, ep.y - 0.5, 2.7, 0.15, Math.PI - 0.15);
        ctx.stroke();
      }
    } else if (n.blinkDur > 0 && n.emotion === 'normal') {
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.7;
      for (const ep of eyePositions) {
        ctx.beginPath();
        ctx.moveTo(ep.x - 2.7, ep.y);
        ctx.lineTo(ep.x + 2.7, ep.y);
        ctx.stroke();
      }
    } else {
      const eyeR = n.emotion === 'panic' ? 4.4 : 3.8;
      for (const ep of eyePositions) {
        ctx.fillStyle = '#0a141f';
        ctx.beginPath();
        ctx.arc(ep.x, ep.y, eyeR + 0.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(ep.x, ep.y, eyeR, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = n.team.dark;
        ctx.beginPath();
        ctx.arc(ep.x + lookX, ep.y + lookY, n.emotion === 'panic' ? 1.9 : 2.35, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#050b12';
        ctx.beginPath();
        ctx.arc(ep.x + lookX, ep.y + lookY, n.emotion === 'panic' ? 1.15 : 1.45, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(ep.x + lookX - 0.8, ep.y + lookY - 0.9, 0.85, 0, Math.PI * 2);
        ctx.fill();
      }

      if (n.emotion === 'aiming' || isActive) {
        ctx.strokeStyle = '#0a141e';
        ctx.lineWidth = 1.7;
        ctx.beginPath();
        ctx.moveTo(eyeOffX - 6.5, -6.5);
        ctx.lineTo(eyeOffX, -4.6);
        ctx.lineTo(eyeOffX + 6.5, -6.5);
        ctx.stroke();
      } else if (n.idleAction === 'thinking' || n.idleAction === 'looking') {
        ctx.strokeStyle = '#0a141e';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(eyeOffX + 3.2, -6.0, 2.8, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
      }
    }

    if (!n.dying) {
      ctx.strokeStyle = '#0a141e';
      ctx.lineWidth = 1.4;
      ctx.lineCap = 'round';
      if (n.emotion === 'panic') {
        ctx.fillStyle = '#0a141e';
        ctx.beginPath();
        ctx.ellipse(eyeOffX, 4.9, 2.3, 3.0, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (n.idleAction === 'nibbling') {
        const chomp = 1.2 + Math.abs(Math.sin(n.idlePhase * 12)) * 2.4;
        ctx.fillStyle = '#2b0d14';
        ctx.beginPath();
        ctx.ellipse(eyeOffX + n.facing * 1.4, 4.8, 2.7, chomp, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (n.emotion === 'hurt') {
        ctx.beginPath();
        ctx.arc(eyeOffX, 6.2, 2.8, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
      } else if (n.idleAction === 'dozing') {
        ctx.beginPath();
        ctx.arc(eyeOffX, 4.8, 1.4, 0, Math.PI * 2);
        ctx.stroke();
      } else if (n.emotion === 'aiming') {
        ctx.beginPath();
        ctx.moveTo(eyeOffX - 2.6, 4.7);
        ctx.lineTo(eyeOffX + 2.6, 4.2);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(eyeOffX, 3.6, 2.6, 0.2, Math.PI - 0.2);
        ctx.stroke();
      }
    }

    // Bat Swing Energy Arc!
    if (n.batSwingTimer > 0) {
      const p = 1 - n.batSwingTimer / 0.28;
      ctx.strokeStyle = '#fbbf24';
      ctx.globalAlpha = 1 - p;
      ctx.lineWidth = 7 * (1 - p) + 2;
      ctx.beginPath();
      ctx.arc(0, 0, 30, n.aimAngle - 1.1, n.aimAngle + 1.1);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Held Weapon
    if (isActive && !n.dying && !n.tumbling && game.phase !== 'resolving' && n.idleAction !== 'nibbling') {
      this._drawHeldWeapon(ctx, n, game.selectedWeaponId);
    }

    ctx.restore();

    // Floating Idle Icons ('?', '💡', 'zZ', sweat drop)
    if (!n.dying) {
      if (n.dangerPanic) {
        const dropY = -16 + ((this.time * 24) % 10);
        ctx.fillStyle = '#7dd3fc';
        ctx.beginPath();
        ctx.arc(-n.facing * 12, dropY, 2.3, 0, Math.PI * 2);
        ctx.fill();
      } else if (n.idleAction === 'thinking') {
        const bob = Math.sin(n.idlePhase * 4) * 2.5;
        ctx.font = '800 12px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#fef08a';
        ctx.fillText(n.idlePhase > 1.8 ? '💡' : '?', n.facing * 16, -18 + bob);
      } else if (n.idleAction === 'dozing') {
        const z1 = (n.idlePhase * 16) % 22;
        ctx.font = '700 10px system-ui, sans-serif';
        ctx.fillStyle = 'rgba(200, 240, 255, 0.78)';
        ctx.textAlign = 'center';
        ctx.fillText('z', n.facing * 12 + Math.sin(z1 * 0.25) * 3, -12 - z1);
        ctx.font = '700 12px system-ui, sans-serif';
        ctx.fillText('Z', n.facing * 16 + Math.cos(z1 * 0.2) * 3, -20 - ((z1 + 10) % 22));
      }
    }

    // Floating Nameplate
    if (!n.dying) {
      const barY = -36;
      ctx.font = '700 10.5px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const roleIcon = !n.isTargetDummy && n.role ? `${n.role.icon} ` : '';
      const label = n.isTargetDummy ? `🎯 ${n.name} · ${n.hp}` : `${roleIcon}${n.name} · ${n.hp}`;
      const padW = ctx.measureText(label).width + 13;

      ctx.fillStyle = 'rgba(6, 15, 22, 0.84)';
      ctx.strokeStyle = isActive ? n.team.glow : 'rgba(255,255,255,0.2)';
      ctx.lineWidth = isActive ? 1.5 : 1;
      ctx.beginPath();
      ctx.roundRect(-padW * 0.5, barY - 9.5, padW, 19, 6);
      ctx.fill();
      ctx.stroke();

      const hpRatio = clamp(n.hp / n.maxHp, 0, 1);
      ctx.fillStyle = n.team.color;
      ctx.fillRect(-padW * 0.5 + 3, barY + 6.2, (padW - 6) * hpRatio, 2.4);

      ctx.fillStyle = '#f8fafc';
      ctx.fillText(label, 0, barY - 0.5);

      if (isActive && (game.phase === 'aiming' || game.phase === 'charging' || game.phase === 'retreat')) {
        const bounce = Math.sin(this.time * 6.5) * 4;
        ctx.fillStyle = game.overdriveArmed ? '#fef08a' : n.team.glow;
        ctx.beginPath();
        ctx.moveTo(0, -50 + bounce);
        ctx.lineTo(-6, -59 + bounce);
        ctx.lineTo(6, -59 + bounce);
        ctx.closePath();
        ctx.fill();
      }
    }

    if (n.speech) {
      const alpha = clamp(n.speech.timer * 1.5, 0, 1);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = '600 11px system-ui, sans-serif';
      const tw = ctx.measureText(n.speech.text).width + 16;
      const by = -68;
      ctx.fillStyle = 'rgba(10, 22, 32, 0.92)';
      ctx.strokeStyle = n.team.color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.roundRect(-tw * 0.5, by - 12, tw, 22, 9);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f1f5f9';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(n.speech.text, 0, by - 1);
      ctx.restore();
    }

    ctx.restore();
  }

  _drawTeamCrest(ctx, n) {
    const crest = n.team.crest || 'crystal';
    const floatY = Math.sin(this.time * 3.5 + n.breathPhase) * 1.4;
    ctx.save();
    ctx.translate(0, -17 + floatY);
    ctx.fillStyle = n.team.glow;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 0.9;
    if (crest === 'crystal') {
      // Sleek floating diamond halo
      ctx.beginPath();
      ctx.moveTo(0, -5);
      ctx.lineTo(4, 0);
      ctx.lineTo(0, 4);
      ctx.lineTo(-4, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (crest === 'spikes') {
      // Glowing crown energy arc
      ctx.strokeStyle = n.team.glow;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.ellipse(0, 1.5, 8.5, 2.5, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (crest === 'leaf') {
      ctx.beginPath();
      ctx.ellipse(-3, 0, 4.2, 2.0, -0.45, 0, Math.PI * 2);
      ctx.ellipse(3, 0, 4.2, 2.0, 0.45, 0, Math.PI * 2);
      ctx.fill();
    } else if (crest === 'horns') {
      ctx.strokeStyle = n.team.glow;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(0, 2, 7, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawHeldWeapon(ctx, n, weaponId) {
    const w = WEAPON_BY_ID[weaponId];
    if (!w) return;
    ctx.save();
    ctx.rotate(n.aimAngle);

    if (weaponId === 'bazooka' || weaponId === 'homing' || weaponId === 'flamethrower') {
      ctx.fillStyle = '#132431';
      ctx.strokeStyle = w.color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(4, -4.5, 22, 9, 3.5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = w.color;
      ctx.beginPath();
      ctx.arc(25, 0, 3.2, 0, Math.PI * 2);
      ctx.fill();
    } else if (weaponId === 'vampire_ray') {
      // Sleek crimson-violet bio-siphon emitter
      ctx.fillStyle = '#1c0c1b';
      ctx.strokeStyle = '#ec4899';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(5, -4, 19, 8, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f472b6';
      ctx.beginPath();
      ctx.moveTo(23, -5.5);
      ctx.lineTo(29, 0);
      ctx.lineTo(23, 5.5);
      ctx.closePath();
      ctx.fill();
    } else if (weaponId === 'shotgun') {
      ctx.fillStyle = '#1c2b36';
      ctx.strokeStyle = w.color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(4, -3.5, 14, 7, 2.5);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = w.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(17, -2.5);
      ctx.lineTo(24, -3.5);
      ctx.moveTo(17, 2.5);
      ctx.lineTo(24, 3.5);
      ctx.stroke();
    } else if (weaponId === 'bat') {
      ctx.fillStyle = '#fbbf24';
      ctx.strokeStyle = '#78350f';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(10, -2.8, 17, 5.6, 2.8);
      ctx.fill();
      ctx.stroke();
    } else if (weaponId === 'drill') {
      ctx.fillStyle = w.color;
      ctx.beginPath();
      ctx.moveTo(10, -5);
      ctx.lineTo(26, 0);
      ctx.lineTo(10, 5);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    } else if (
      weaponId === 'grenade' ||
      weaponId === 'cluster' ||
      weaponId === 'banana' ||
      weaponId === 'supernova' ||
      weaponId === 'armageddon'
    ) {
      const r = weaponId === 'supernova' || weaponId === 'armageddon' ? 6.2 : 5.0;
      ctx.fillStyle = w.color;
      ctx.beginPath();
      ctx.arc(15, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    } else if (weaponId === 'rope') {
      ctx.strokeStyle = '#a7f3d0';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(8, 0);
      ctx.lineTo(21, 0);
      ctx.moveTo(16, -4.5);
      ctx.lineTo(22, 0);
      ctx.lineTo(16, 4.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawAimingOverlay(ctx, n, game, showReticle) {
    const w = WEAPON_BY_ID[game.selectedWeaponId];
    if (!w) return;

    // Skip Go & Armageddon need no directional crosshair
    if (w.category === 'skip' || w.category === 'armageddon') {
      return;
    }

    // Map-tap placement preview for Air Strike, Teleport, Girder, or Titanium Monolith!
    if (
      w.category === 'target' ||
      w.category === 'teleport' ||
      w.category === 'girder' ||
      w.category === 'donkey'
    ) {
      if (showReticle && game.mouseWorld) {
        const mx = game.mouseWorld.x;
        const my = game.mouseWorld.y;
        ctx.save();
        if (w.category === 'girder') {
          ctx.translate(mx, my);
          ctx.rotate(n.aimAngle);
          ctx.fillStyle = 'rgba(45, 212, 191, 0.35)';
          ctx.strokeStyle = '#99f6e4';
          ctx.lineWidth = 2;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.roundRect(-74, -9, 148, 18, 6);
          ctx.fill();
          ctx.stroke();
          ctx.setLineDash([]);
        } else if (w.category === 'donkey') {
          // Vertical golden monolith drop corridor
          const colGrad = ctx.createLinearGradient(mx, 0, mx, Math.max(my, 120));
          colGrad.addColorStop(0, 'rgba(245, 158, 11, 0.06)');
          colGrad.addColorStop(1, 'rgba(245, 158, 11, 0.28)');
          ctx.fillStyle = colGrad;
          ctx.fillRect(mx - 24, 0, 48, my + 24);

          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 2;
          ctx.setLineDash([7, 5]);
          ctx.beginPath();
          ctx.moveTo(mx - 24, 0);
          ctx.lineTo(mx - 24, my + 20);
          ctx.moveTo(mx + 24, 0);
          ctx.lineTo(mx + 24, my + 20);
          ctx.stroke();
          ctx.setLineDash([]);

          // Descending chevron pulse
          const cy = ((this.time * 130) % Math.max(80, my));
          ctx.strokeStyle = '#fef08a';
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.moveTo(mx - 12, cy - 8);
          ctx.lineTo(mx, cy + 4);
          ctx.lineTo(mx + 12, cy - 8);
          ctx.stroke();

          ctx.font = '800 11px ui-monospace, monospace';
          ctx.textAlign = 'center';
          ctx.fillStyle = '#fef08a';
          ctx.fillText('🗿 СБРОС МОНОЛИТА', mx, Math.max(24, my - 26));
        } else {
          ctx.strokeStyle = w.color;
          ctx.lineWidth = 2.2;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.arc(mx, my, 24 + Math.sin(this.time * 6) * 3, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          if (w.category === 'target') {
            ctx.strokeStyle = `${w.color}66`;
            ctx.beginPath();
            ctx.moveTo(mx, 0);
            ctx.lineTo(mx, my);
            ctx.stroke();
            // Directional Air Strike sweep indicator matching neuron facing!
            const dir = n.facing >= 0 ? 1 : -1;
            ctx.strokeStyle = w.color;
            ctx.lineWidth = 2.2;
            ctx.beginPath();
            ctx.moveTo(mx - dir * 32, my - 34);
            ctx.lineTo(mx + dir * 32, my - 34);
            ctx.lineTo(mx + dir * 22, my - 41);
            ctx.moveTo(mx + dir * 32, my - 34);
            ctx.lineTo(mx + dir * 22, my - 27);
            ctx.stroke();
          }
        }
        ctx.restore();
      }
      return;
    }

    // Mad Herd / Sheep directional indicator
    if (w.category === 'sheep' || w.category === 'mad_herd') {
      if (showReticle) {
        ctx.save();
        const dir = n.facing >= 0 ? 1 : -1;
        const ax = n.x + dir * 34;
        const ay = n.y - 2;
        ctx.strokeStyle = w.color;
        ctx.lineWidth = 2.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax + dir * 26, ay);
        ctx.lineTo(ax + dir * 18, ay - 7);
        ctx.moveTo(ax + dir * 26, ay);
        ctx.lineTo(ax + dir * 18, ay + 7);
        ctx.stroke();
        ctx.restore();
      }
      return;
    }

    ctx.save();

    if (showReticle && game.lastPlayerShot && w.chargeable) {
      const ghost = game.lastPlayerShot;
      const gx = n.x + Math.cos(ghost.angle) * 90;
      const gy = n.y + Math.sin(ghost.angle) * 90;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.arc(gx, gy, 5.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '600 9.5px ui-monospace, monospace';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.58)';
      ctx.textAlign = 'center';
      ctx.fillText(`Прошл: ${Math.round(ghost.power * 100)}%`, gx, gy - 10);
    }

    const rx = n.x + Math.cos(n.aimAngle) * 66;
    const ry = n.y + Math.sin(n.aimAngle) * 66;
    if (showReticle) {
      const col = game.overdriveArmed ? '#fef08a' : w.color;
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(rx, ry, 9, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(rx - 14, ry);
      ctx.lineTo(rx - 5, ry);
      ctx.moveTo(rx + 5, ry);
      ctx.lineTo(rx + 14, ry);
      ctx.moveTo(rx, ry - 14);
      ctx.lineTo(rx, ry - 5);
      ctx.moveTo(rx, ry + 5);
      ctx.lineTo(rx, ry + 14);
      ctx.stroke();

      const deg = Math.round((-Math.asin(clamp(Math.sin(n.aimAngle), -1, 1)) * 180) / Math.PI);
      ctx.font = '700 10.5px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(6, 15, 22, 0.82)';
      ctx.beginPath();
      ctx.roundRect(rx - 20, ry + 14, 40, 15, 5);
      ctx.fill();
      ctx.fillStyle = col;
      ctx.fillText(`${deg >= 0 ? '+' : ''}${deg}°`, rx, ry + 24.5);
    }

    const aid = game.settings.trajectoryAid;
    if (showReticle && aid !== 'off' && (w.chargeable || w.category === 'hitscan' || w.category === 'vampire')) {
      if (w.category === 'hitscan' || w.category === 'vampire') {
        const rayRange = w.category === 'vampire' ? 760 : 280;
        const endX = n.x + Math.cos(n.aimAngle) * rayRange;
        const endY = n.y + Math.sin(n.aimAngle) * rayRange;
        const hit = game.terrain.raycast(
          n.x + Math.cos(n.aimAngle) * 18,
          n.y + Math.sin(n.aimAngle) * 18,
          endX,
          endY,
          3
        );
        ctx.strokeStyle = `${w.color}99`;
        ctx.lineWidth = w.category === 'vampire' ? 2.1 : 1.5;
        ctx.setLineDash([4, 6]);
        ctx.beginPath();
        ctx.moveTo(n.x + Math.cos(n.aimAngle) * 18, n.y + Math.sin(n.aimAngle) * 18);
        ctx.lineTo(hit.x, hit.y);
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        const steps = game.isTraining ? 40 : aid === 'medium' ? 30 : 15;
        const previewPower =
          game.phase === 'charging'
            ? game.chargePower
            : game.lastPlayerShot
              ? game.lastPlayerShot.power
              : 0.62;
        const spd = lerp(w.minSpeed, w.maxSpeed, previewPower);
        let px = n.x + Math.cos(n.aimAngle) * 18;
        let py = n.y + Math.sin(n.aimAngle) * 18;
        let pvx = Math.cos(n.aimAngle) * spd;
        let pvy = Math.sin(n.aimAngle) * spd;
        const grav = game.getGravity();
        const wind = w.windAffected && !game.overdriveArmed ? game.wind : 0;
        let portalUsed = false;

        for (let i = 1; i <= steps; i++) {
          pvx += wind * 0.04;
          pvy += grav * 0.04;
          px += pvx * 0.04;
          py += pvy * 0.04;

          if (!portalUsed && game.portals && game.portals.length >= 2) {
            for (const p of game.portals) {
              if (p.partner && Math.hypot(px - p.x, py - p.y) < p.radius + 4) {
                const dir = Math.atan2(pvy, pvx);
                px = p.partner.x + Math.cos(dir) * (p.partner.radius + 8);
                py = p.partner.y + Math.sin(dir) * (p.partner.radius + 8);
                portalUsed = true;
                break;
              }
            }
          }

          if (game.terrain.isSolid(px, py) || py >= game.waterLevel) {
            if (game.phase === 'charging' || game.isTraining) {
              ctx.strokeStyle = portalUsed ? '#fde047' : game.overdriveArmed ? '#fef08a' : w.color;
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.arc(px, py, 6, 0, Math.PI * 2);
              ctx.stroke();
            }
            break;
          }
          const alpha = (1 - i / (steps + 2)) * (game.phase === 'charging' ? 0.92 : 0.68);
          ctx.fillStyle = portalUsed ? '#fde047' : game.overdriveArmed ? '#fef08a' : w.color;
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          ctx.arc(px, py, game.phase === 'charging' ? 2.8 : 2.3, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }

    if (game.phase === 'charging') {
      const p = clamp(game.chargePower, 0, 1);
      const startA = n.aimAngle - 0.62;
      const endA = startA + 1.24 * p;
      ctx.strokeStyle = 'rgba(10, 20, 30, 0.78)';
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(n.x, n.y, 37, n.aimAngle - 0.62, n.aimAngle + 0.62);
      ctx.stroke();

      const pColor = p > 0.82 ? '#fb7165' : p > 0.45 ? '#fbbf24' : '#38d9c0';
      ctx.strokeStyle = pColor;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(n.x, n.y, 37, startA, endA);
      ctx.stroke();

      const pct = `${Math.round(p * 100)}%`;
      ctx.font = '800 12px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(6, 15, 22, 0.88)';
      ctx.beginPath();
      ctx.roundRect(n.x - 24, n.y - 76, 48, 20, 6);
      ctx.fill();
      ctx.fillStyle = pColor;
      ctx.fillText(pct, n.x, n.y - 62);
    }

    ctx.restore();
  }

  _drawProjectiles(ctx, game, glow) {
    ctx.save();
    for (const p of game.projectiles) {
      if (!p.alive) continue;
      const col = p.portalBoosted ? '#fde047' : p.overdrive ? '#fef08a' : p.weapon.color;

      if (p.trail.length > 1) {
        for (let i = 1; i < p.trail.length; i++) {
          const a = p.trail[i - 1];
          const b = p.trail[i];
          const t = i / p.trail.length;
          ctx.strokeStyle = col;
          ctx.globalAlpha = t * 0.65;
          ctx.lineWidth = Math.max(1.2, p.radius * 1.25 * t);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);

      if (glow) {
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.28;
        ctx.beginPath();
        ctx.arc(0, 0, p.radius * 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      if (p.type === 'bazooka' || p.type === 'airstrike' || p.type === 'homing') {
        const flameLen = 7 + Math.sin(this.time * 42) * 3.5;
        ctx.fillStyle = p.type === 'homing' ? '#38bdf8' : '#fde047';
        ctx.beginPath();
        ctx.moveTo(-7, -3);
        ctx.lineTo(-7 - flameLen, 0);
        ctx.lineTo(-7, 3);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(-6, -3.5);
        ctx.lineTo(-10, -7.5);
        ctx.lineTo(-3, -3.5);
        ctx.moveTo(-6, 3.5);
        ctx.lineTo(-10, 7.5);
        ctx.lineTo(-3, 3.5);
        ctx.fill();

        ctx.fillStyle = '#f8fafc';
        ctx.beginPath();
        ctx.ellipse(0, 0, 9.5, 4.2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.8;
        ctx.stroke();

        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(5.5, 0, 2.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.type === 'armageddon') {
        // Blazing Neuro-Armageddon plasma meteor!
        const tailLen = 18 + Math.sin(this.time * 40 + p.x) * 6;
        const mGrad = ctx.createLinearGradient(8, 0, -tailLen, 0);
        mGrad.addColorStop(0, '#ffffff');
        mGrad.addColorStop(0.35, '#fef08a');
        mGrad.addColorStop(0.7, '#f97316');
        mGrad.addColorStop(1, 'rgba(220, 38, 38, 0)');
        ctx.fillStyle = mGrad;
        ctx.beginPath();
        ctx.moveTo(6, -p.radius * 0.9);
        ctx.lineTo(-tailLen, 0);
        ctx.lineTo(6, p.radius * 0.9);
        ctx.closePath();
        ctx.fill();

        const coreG = ctx.createRadialGradient(1, -1, 1, 0, 0, p.radius + 2);
        coreG.addColorStop(0, '#ffffff');
        coreG.addColorStop(0.45, '#fef08a');
        coreG.addColorStop(0.85, '#f97316');
        coreG.addColorStop(1, '#b91c1c');
        ctx.fillStyle = coreG;
        ctx.beginPath();
        ctx.arc(0, 0, p.radius + 1.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.type === 'banana' || p.type === 'subbanana') {
        // Golden Banana Bomb Crescent!
        ctx.fillStyle = '#facc15';
        ctx.strokeStyle = '#713f12';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.arc(0, 0, p.radius, 0.3, Math.PI * 1.45);
        ctx.quadraticCurveTo(-2, -1, Math.cos(0.3) * p.radius, Math.sin(0.3) * p.radius);
        ctx.fill();
        ctx.stroke();
      } else if (p.type === 'flame') {
        const fg = ctx.createRadialGradient(0, 0, 0.5, 0, 0, p.radius * 1.4);
        fg.addColorStop(0, '#fef08a');
        fg.addColorStop(0.55, '#fb7165');
        fg.addColorStop(1, 'rgba(239, 68, 68, 0)');
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.arc(0, 0, p.radius * 1.4, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.type === 'supernova') {
        ctx.strokeStyle = '#fef08a';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.ellipse(0, 0, p.radius + 5, p.radius * 0.48, this.time * 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(0, 0, p.radius + 5, p.radius * 0.48, -this.time * 3 + 1.2, 0, Math.PI * 2);
        ctx.stroke();

        const sg = ctx.createRadialGradient(-2, -2, 1, 0, 0, p.radius);
        sg.addColorStop(0, '#ffffff');
        sg.addColorStop(0.55, '#fef08a');
        sg.addColorStop(1, '#d97706');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(0, 0, p.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8;
        ctx.stroke();
      } else {
        ctx.fillStyle = '#0f222d';
        ctx.beginPath();
        ctx.arc(0, 0, p.radius + 0.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = 2.0;
        ctx.stroke();

        const blinkRate = p.fuse < 1.1 ? 26 : 8;
        const ledOn = Math.sin(this.time * blinkRate) > -0.2;
        ctx.fillStyle = ledOn ? (p.fuse < 1.1 ? '#ff5555' : col) : '#1e293b';
        ctx.beginPath();
        ctx.arc(0, 0, p.radius * 0.48, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#e2e8f0';
        ctx.fillRect(-2, -p.radius - 2.5, 4, 2.5);
      }
      ctx.restore();

      if (p.type === 'grenade' || p.type === 'cluster' || p.type === 'banana') {
        ctx.font = '800 11px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = p.fuse < 1.1 ? '#ff786e' : '#ffffff';
        ctx.fillText(Math.max(1, Math.ceil(p.fuse)).toString(), p.x, p.y - 14);
      }
    }
    ctx.restore();
  }

  _drawMonoliths(ctx, game, glow) {
    if (!game.monoliths || game.monoliths.length === 0) return;
    ctx.save();
    for (const m of game.monoliths) {
      if (!m.alive) continue;
      ctx.save();
      ctx.translate(m.x, m.y);

      // Vertical golden speed streaks when plummeting fast
      if (m.vy > 140) {
        const streakLen = clamp(m.vy * 0.12, 24, 96);
        const sGrad = ctx.createLinearGradient(0, -28, 0, -28 - streakLen);
        sGrad.addColorStop(0, 'rgba(254, 240, 138, 0.7)');
        sGrad.addColorStop(1, 'rgba(245, 158, 11, 0)');
        ctx.strokeStyle = sGrad;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(-18, -24);
        ctx.lineTo(-18, -24 - streakLen * 0.85);
        ctx.moveTo(0, -30);
        ctx.lineTo(0, -30 - streakLen);
        ctx.moveTo(18, -24);
        ctx.lineTo(18, -24 - streakLen * 0.85);
        ctx.stroke();
      }

      if (glow) {
        const mg = ctx.createRadialGradient(0, 0, 8, 0, 0, 52);
        mg.addColorStop(0, 'rgba(251, 191, 36, 0.55)');
        mg.addColorStop(1, 'rgba(245, 158, 11, 0)');
        ctx.fillStyle = mg;
        ctx.beginPath();
        ctx.arc(0, 0, 52, 0, Math.PI * 2);
        ctx.fill();
      }

      // Sculpted Titanium-Obsidian Crystalline Obelisk
      const bodyGrad = ctx.createLinearGradient(-24, -28, 24, 28);
      bodyGrad.addColorStop(0, '#334155');
      bodyGrad.addColorStop(0.45, '#1e293b');
      bodyGrad.addColorStop(1, '#0b1120');
      ctx.fillStyle = bodyGrad;
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(-17, -28);
      ctx.lineTo(17, -28);
      ctx.lineTo(24, -14);
      ctx.lineTo(22, 24);
      ctx.lineTo(13, 28);
      ctx.lineTo(-13, 28);
      ctx.lineTo(-22, 24);
      ctx.lineTo(-24, -14);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Inner chamfer bevel highlight
      ctx.strokeStyle = 'rgba(254, 240, 138, 0.45)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-13, -23);
      ctx.lineTo(13, -23);
      ctx.lineTo(18, -12);
      ctx.lineTo(16, 20);
      ctx.lineTo(-16, 20);
      ctx.lineTo(-18, -12);
      ctx.closePath();
      ctx.stroke();

      // Glowing neural monolith rune sigil
      const runePulse = 0.72 + Math.sin(this.time * 12) * 0.28;
      ctx.strokeStyle = '#fef08a';
      ctx.globalAlpha = runePulse;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(0, -16);
      ctx.lineTo(10, -2);
      ctx.lineTo(0, 12);
      ctx.lineTo(-10, -2);
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(0, -2, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      // Remaining slam pips across bottom rim
      const pips = Math.max(0, m.bouncesLeft);
      for (let i = 0; i < 5; i++) {
        ctx.fillStyle = i < pips ? '#fef08a' : 'rgba(255,255,255,0.2)';
        ctx.fillRect(-12 + i * 5.2, 21, 3.6, 3.2);
      }

      ctx.restore();
    }
    ctx.restore();
  }

  _drawParticles(ctx, ps, glow) {
    ctx.save();

    for (const sm of ps.smoke) {
      const a = clamp(sm.life / sm.maxLife, 0, 1) * 0.28;
      ctx.fillStyle = `rgba(220, 235, 240, ${a})`;
      ctx.beginPath();
      ctx.arc(sm.x, sm.y, sm.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Detached floating parachute canopies after parachute cut!
    if (ps.canopies && ps.canopies.length > 0) {
      for (const c of ps.canopies) {
        const a = clamp(c.life / c.maxLife, 0, 1);
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(c.rot);
        ctx.globalAlpha = a * 0.85;
        ctx.fillStyle = c.color;
        ctx.beginPath();
        ctx.arc(0, 0, 18, Math.PI, 0);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.3;
        ctx.stroke();
        // Dangling cut cords
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(-14, 0);
        ctx.lineTo(-10, 11);
        ctx.moveTo(0, 0);
        ctx.lineTo(2, 12);
        ctx.moveTo(14, 0);
        ctx.lineTo(9, 11);
        ctx.stroke();
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }

    for (const r of ps.rings) {
      const alpha = clamp(r.life / r.maxLife, 0, 1);
      ctx.strokeStyle = r.color;
      ctx.globalAlpha = alpha * 0.85;
      ctx.lineWidth = 3.5 * alpha + 1;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.globalAlpha = 1;
    for (const d of ps.debris) {
      ctx.save();
      ctx.translate(d.x, d.y);
      ctx.rotate(d.rot);
      ctx.globalAlpha = clamp(d.life / 0.5, 0, 1);
      ctx.fillStyle = d.color;
      ctx.fillRect(-d.size * 0.5, -d.size * 0.5, d.size, d.size * 0.8);
      ctx.restore();
    }

    for (const p of ps.sparks) {
      const a = clamp(p.life / p.maxLife, 0, 1);
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (0.45 + a * 0.55), 0, Math.PI * 2);
      ctx.fill();
    }

    // Glowing Vampire Ray life-drain siphon orbs!
    if (ps.drainOrbs && ps.drainOrbs.length > 0) {
      for (const o of ps.drainOrbs) {
        const a = clamp(o.life / o.maxLife, 0, 1);
        ctx.globalAlpha = a;
        if (glow) {
          ctx.fillStyle = 'rgba(236, 72, 153, 0.36)';
          ctx.beginPath();
          ctx.arc(o.x, o.y, 10, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = o.color;
        ctx.beginPath();
        ctx.arc(o.x, o.y, 4.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(o.x - 1, o.y - 1, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    for (const l of ps.lightnings) {
      const a = clamp(l.life / l.maxLife, 0, 1);
      ctx.globalAlpha = a;
      if (glow) {
        ctx.strokeStyle = l.color;
        ctx.lineWidth = 7 * a;
        ctx.beginPath();
        l.pts.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
        ctx.stroke();
      }
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.2 * a;
      ctx.beginPath();
      l.pts.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
      ctx.stroke();
    }

    ctx.restore();
  }

  _drawWater(ctx, game, theme, detailed, dt, visLeft = -200, visRight = WORLD_WIDTH + 200) {
    const wl = Number.isFinite(game.visualWaterLevel) ? game.visualWaterLevel : game.waterLevel;
    const minX = Math.max(-220, Math.floor(visLeft / 26) * 26 - 52);
    const maxX = Math.min(WORLD_WIDTH + 220, Math.ceil(visRight / 26) * 26 + 52);
    ctx.save();

    if (detailed) {
      ctx.beginPath();
      ctx.moveTo(minX, WORLD_HEIGHT + 300);
      for (let x = minX; x <= maxX; x += 38) {
        const y = wl - 3.5 + Math.sin(x * 0.014 - this.time * 2.1) * 5.5;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(maxX, WORLD_HEIGHT + 300);
      ctx.closePath();
      ctx.fillStyle = theme.waterTop;
      ctx.fill();
    }

    // Single-pass visible-viewport wave height table (reused for body fill & foam crest!)
    let count = 0;
    const step = 26;
    for (let x = minX; x <= maxX && count < 255; x += step) {
      const wave =
        Math.sin(x * 0.019 + this.time * 2.8) * 5 +
        Math.cos(x * 0.008 - this.time * 1.4) * 3;
      this._wavePtsX[count] = x;
      this._wavePtsY[count] = wl + wave;
      count++;
    }
    if (count < 2) {
      ctx.restore();
      return;
    }

    ctx.beginPath();
    ctx.moveTo(this._wavePtsX[0], WORLD_HEIGHT + 300);
    for (let i = 0; i < count; i++) {
      ctx.lineTo(this._wavePtsX[i], this._wavePtsY[i]);
    }
    ctx.lineTo(this._wavePtsX[count - 1], WORLD_HEIGHT + 300);
    ctx.closePath();

    const wKey = `${theme.id}:${Math.round(wl)}`;
    if (this._waterGradCache.key !== wKey) {
      const wGrad = ctx.createLinearGradient(0, wl, 0, WORLD_HEIGHT + 160);
      wGrad.addColorStop(0, theme.waterTop);
      wGrad.addColorStop(0.28, theme.waterMid);
      wGrad.addColorStop(1, theme.waterDeep);
      this._waterGradCache.key = wKey;
      this._waterGradCache.grad = wGrad;
    }
    ctx.fillStyle = this._waterGradCache.grad;
    ctx.fill();

    if (detailed) {
      // Sub-surface caustic shimmer bands
      ctx.strokeStyle = theme.waterFoam;
      ctx.globalAlpha = 0.24;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const x = this._wavePtsX[i];
        const y = wl + 15 + Math.sin(x * 0.025 + this.time * 3.4) * 4;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      ctx.globalAlpha = 0.13;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const x = this._wavePtsX[i];
        const y = wl + 34 + Math.cos(x * 0.017 - this.time * 2.3) * 5;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Reused surface foam line (zero redundant Math.sin/cos!)
    ctx.strokeStyle = game.suddenDeath ? '#fb7165' : theme.waterFoam;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(this._wavePtsX[0], this._wavePtsY[0]);
    for (let i = 1; i < count; i++) {
      ctx.lineTo(this._wavePtsX[i], this._wavePtsY[i]);
    }
    ctx.stroke();

    if (detailed) {
      ctx.fillStyle = theme.waterFoam;
      ctx.globalAlpha = 0.34;
      ctx.beginPath();
      for (let i = 0; i < this.bubbles.length; i++) {
        const b = this.bubbles[i];
        b.y -= b.spd * dt;
        if (b.y < 0) b.y = 140;
        if (b.x < minX || b.x > maxX) continue;
        const by = wl + 12 + b.y;
        ctx.moveTo(b.x + b.r, by);
        ctx.arc(b.x, by, b.r, 0, Math.PI * 2);
      }
      ctx.fill();
    }
    ctx.restore();
  }

  _drawFloatingTexts(ctx, ps) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of ps.texts) {
      const a = clamp(t.life / (t.maxLife * 0.45), 0, 1);
      ctx.globalAlpha = a;
      ctx.font = t.big
        ? '800 16px system-ui, -apple-system, sans-serif'
        : '800 14px ui-monospace, monospace';
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(4, 12, 18, 0.85)';
      ctx.strokeText(t.text, t.x, t.y);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, t.y);
    }
    ctx.restore();
  }

  _drawMinimap(ctx, game, theme) {
    if (this.viewW < 640) return;
    const mw = 176;
    const mh = 88;
    const mx = this.viewW - mw - 14;
    const my = this.viewH - mh - 14;
    game.minimapRect = { x: mx, y: my, w: mw, h: mh };

    ctx.save();
    ctx.fillStyle = 'rgba(6, 16, 24, 0.78)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(mx, my, mw, mh, 10);
    ctx.fill();
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(mx + 2, my + 2, mw - 4, mh - 4, 8);
    ctx.clip();

    // Cached 176x88 minimap terrain (avoids downscaling 2000x1000 canvas 60x/sec!)
    ctx.globalAlpha = 0.86;
    ctx.drawImage(game.terrain.minimapCanvas || game.terrain.canvas, mx, my, mw, mh);
    ctx.globalAlpha = 1;

    const wl = Number.isFinite(game.visualWaterLevel) ? game.visualWaterLevel : game.waterLevel;
    const wy = my + (wl / WORLD_HEIGHT) * mh;
    ctx.fillStyle = theme.waterMid;
    ctx.fillRect(mx, wy, mw, mh - (wy - my));

    for (const p of game.portals || []) {
      const px = mx + (p.x / WORLD_WIDTH) * mw;
      const py = my + (p.y / WORLD_HEIGHT) * mh;
      ctx.strokeStyle = p.color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(px, py, 3.2, 0, Math.PI * 2);
      ctx.stroke();
    }

    const active = game.getActiveNeuron();
    for (const n of game.neurons) {
      if (!n.alive) continue;
      const nx = mx + (n.x / WORLD_WIDTH) * mw;
      const ny = my + (n.y / WORLD_HEIGHT) * mh;
      ctx.fillStyle = n.isTargetDummy ? '#fef08a' : n.team.color;
      ctx.beginPath();
      ctx.arc(nx, ny, n === active ? 3.5 : 2.5, 0, Math.PI * 2);
      ctx.fill();
      if (n === active) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }

    for (const c of game.crates) {
      if (!c.alive) continue;
      ctx.fillStyle = c.kind === 'weapon' ? '#f59e0b' : '#fef08a';
      ctx.fillRect(mx + (c.x / WORLD_WIDTH) * mw - 1.5, my + (c.y / WORLD_HEIGHT) * mh - 1.5, 3, 3);
    }

    for (const m of game.monoliths || []) {
      if (!m.alive) continue;
      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(mx + (m.x / WORLD_WIDTH) * mw - 2, my + (m.y / WORLD_HEIGHT) * mh - 3, 4, 6);
    }

    const cam = game.camera;
    const vw = (this.viewW / cam.zoom / WORLD_WIDTH) * mw;
    const vh = (this.viewH / cam.zoom / WORLD_HEIGHT) * mh;
    const vx = mx + (cam.x / WORLD_WIDTH) * mw - vw * 0.5;
    const vy = my + (cam.y / WORLD_HEIGHT) * mh - vh * 0.5;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(vx, vy, vw, vh);

    ctx.restore();
    ctx.restore();
  }
}
