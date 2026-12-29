// ============================================================================
// NEUROMORPHIA: SYNAPSE WARS — 8 Cortical Maps, Fast Organic 3D Textures & Minimap Cache
// ============================================================================

class CorticalTerrain {
  constructor(width = WORLD_WIDTH, height = WORLD_HEIGHT) {
    this.width = width;
    this.height = height;
    this.mask = new Uint8Array(width * height);
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: false });

    // Cached 176x88 minimap terrain snapshot (avoids 2000x1000 downscaling every frame!)
    this.minimapCanvas = document.createElement('canvas');
    this.minimapCanvas.width = 176;
    this.minimapCanvas.height = 88;
    this.minimapCtx = this.minimapCanvas.getContext('2d');

    this.mapType = 'cortex';
    this.isCavern = false;
    this.seed = 1337;

    // Reusable 256x256 organic noise & ridge lookup tables (built lazily in ~2ms)
    this._noiseFbm = null;
    this._noiseRidge = null;
    this._noiseCell = null;
    this._distMap = new Uint16Array(width * height);
    this._ensureNoiseTables();
  }

  _ensureNoiseTables() {
    if (this._noiseFbm) return;
    const S = 256;
    const grid = new Float32Array(S * S);
    const rng = createRng(90210);
    for (let i = 0; i < S * S; i++) grid[i] = rng();

    const sample = (fx, fy) => {
      const x0 = Math.floor(fx) & 255;
      const y0 = Math.floor(fy) & 255;
      const x1 = (x0 + 1) & 255;
      const y1 = (y0 + 1) & 255;
      const sx = fx - Math.floor(fx);
      const sy = fy - Math.floor(fy);
      const u = sx * sx * (3 - 2 * sx);
      const v = sy * sy * (3 - 2 * sy);
      const a = grid[(y0 << 8) | x0];
      const b = grid[(y0 << 8) | x1];
      const c = grid[(y1 << 8) | x0];
      const d = grid[(y1 << 8) | x1];
      return a + (b - a) * u + (c - a + (a - b - c + d) * u) * v;
    };

    const fbm = new Float32Array(S * S);
    const ridge = new Float32Array(S * S);
    const cell = new Float32Array(S * S);

    for (let y = 0; y < S; y++) {
      const row = y << 8;
      for (let x = 0; x < S; x++) {
        // Multi-octave tileable fBm (powers of 2 freqs tile seamlessly at 256!)
        const n1 = sample(x * 0.03125, y * 0.03125); // 8 periods
        const n2 = sample(x * 0.0625, y * 0.0625);   // 16 periods
        const n3 = sample(x * 0.125, y * 0.125);     // 32 periods
        const n4 = sample(x * 0.25, y * 0.25);       // 64 periods
        const val = n1 * 0.46 + n2 * 0.28 + n3 * 0.16 + n4 * 0.10;
        fbm[row | x] = val * 2 - 1; // [-1, 1]

        // Domain-warped organic ridge/gyri folds
        const wx = x + (n1 - 0.5) * 44;
        const wy = y + (n2 - 0.5) * 44;
        const rw = sample(wx * 0.0625, wy * 0.0625);
        ridge[row | x] = 1 - Math.abs(rw * 2 - 1) * 2; // [-1, 1] crisp ridge creases

        // Fine histological cellular stipple
        const c1 = sample(x * 0.1875, y * 0.1875);
        const c2 = sample(x * 0.375, y * 0.375);
        cell[row | x] = (c1 * 0.6 + c2 * 0.4) * 2 - 1;
      }
    }
    this._noiseFbm = fbm;
    this._noiseRidge = ridge;
    this._noiseCell = cell;
  }

  refreshMinimap() {
    if (!this.minimapCtx) return;
    this.minimapCtx.clearRect(0, 0, this.minimapCanvas.width, this.minimapCanvas.height);
    this.minimapCtx.drawImage(
      this.canvas,
      0,
      0,
      this.width,
      this.height,
      0,
      0,
      this.minimapCanvas.width,
      this.minimapCanvas.height
    );
  }

  _hash(n) {
    const x = Math.sin(n * 127.1 + this.seed) * 43758.5453123;
    return x - Math.floor(x);
  }

  _noise1D(x) {
    const i = Math.floor(x);
    const f = x - i;
    const u = f * f * (3 - 2 * f);
    return lerp(this._hash(i), this._hash(i + 1), u);
  }

  _fbm1D(x, octaves = 4) {
    let val = 0;
    let amp = 0.5;
    let freq = 1;
    for (let i = 0; i < octaves; i++) {
      val += this._noise1D(x * freq) * amp;
      freq *= 2.05;
      amp *= 0.48;
    }
    return val;
  }

  generate(mapType, theme, rngFn = null) {
    const r = typeof rngFn === 'function' ? rngFn : nextRand;
    if (mapType === 'random') {
      const types = ['cortex', 'bridges', 'cavern', 'islands', 'canyon', 'hippocampus', 'towers', 'fortress'];
      mapType = types[Math.floor(r() * types.length)];
    }
    this.mapType = mapType;
    this.isCavern = mapType === 'cavern';
    this.seed = r() * 99999;
    this.mask.fill(0);

    const W = this.width;
    const H = this.height;
    const marginX = 90;

    if (mapType === 'training') {
      for (let x = 80; x < W - 80; x++) {
        if (x >= 1220 && x < 1450) continue;
        let topY = 620;
        if (x < 440) {
          topY = 620 + Math.sin((x - 80) * 0.014) * 10;
        } else if (x < 840) {
          const t = (x - 440) / 400;
          const bell = 0.5 - 0.5 * Math.cos(t * Math.PI * 2);
          topY = 620 - bell * 130;
        } else if (x < 1220) {
          const t = (x - 840) / 380;
          const bell = 0.5 - 0.5 * Math.cos(t * Math.PI * 2);
          topY = 620 - bell * 175;
        } else {
          const t = (x - 1450) / (W - 80 - 1450);
          const bell = Math.sin(t * Math.PI);
          topY = 615 - bell * 115;
        }
        const botY = H - 45 + Math.sin(x * 0.012) * 12;
        for (let y = Math.floor(topY); y < Math.floor(botY); y++) {
          this.mask[y * W + x] = 1;
        }
      }
      this._carveEllipseMask(1030, 335, 155, 34, 1);
      this._carveEllipseMask(1030, 595, 62, 42, 0);
    } else if (mapType === 'cortex') {
      for (let x = marginX; x < W - marginX; x++) {
        const nx = (x - marginX) / (W - marginX * 2);
        const edgeFade = Math.sin(nx * Math.PI);
        const edgeMask = Math.pow(clamp(edgeFade * 2.2, 0, 1), 0.72);
        const ridge =
          this._fbm1D(x * 0.0026, 4) * 340 +
          Math.sin(nx * Math.PI * 3.5 + this.seed) * 62 +
          Math.cos(nx * Math.PI * 7.0 + this.seed * 0.5) * 24;
        const topY = Math.floor(H - 145 - ridge * edgeMask);
        const bottomY = Math.floor(H - 52 + Math.sin(nx * Math.PI * 5) * 18);
        for (let y = clamp(topY, 185, H - 70); y < clamp(bottomY, 210, H - 35); y++) {
          this.mask[y * W + x] = 1;
        }
      }
      const cavities = 2 + Math.floor(r() * 2);
      for (let i = 0; i < cavities; i++) {
        const cx = 370 + i * ((W - 740) / Math.max(1, cavities - 1)) + (r() * 160 - 80);
        const cy = 590 + r() * 150;
        this._carveEllipseMask(cx, cy, 78 + r() * 50, 46 + r() * 26, 0);
      }
    } else if (mapType === 'bridges') {
      const pillars = [310, 740, 1260, 1690];
      for (const px of pillars) {
        const topY = 340 + r() * 100;
        const baseW = 125 + r() * 40;
        for (let y = Math.floor(topY); y < H - 35; y++) {
          const t = (y - topY) / (H - topY);
          const halfW = baseW * (0.68 + t * 0.45) + Math.sin(y * 0.03 + px) * 16;
          for (let x = Math.floor(px - halfW); x <= Math.ceil(px + halfW); x++) {
            if (x > 40 && x < W - 40) this.mask[y * W + x] = 1;
          }
        }
      }
      this._drawBridgeMask(240, 1760, 430, 110, 74);
      this._drawBridgeMask(280, 1720, 680, -42, 74);
      this._carveEllipseMask(W * 0.5, 290, 210, 52, 1);
    } else if (mapType === 'cavern') {
      for (let x = 55; x < W - 55; x++) {
        const nx = (x - 55) / (W - 110);
        const ceilBot = Math.floor(
          145 + this._fbm1D(x * 0.0045, 4) * 140 + (1 - Math.sin(nx * Math.PI)) * 85
        );
        for (let y = 18; y < ceilBot; y++) this.mask[y * W + x] = 1;
        const floorTop = Math.floor(
          H - 130 - this._fbm1D(x * 0.0038 + 40, 4) * 255 - Math.sin(nx * Math.PI * 3) * 38
        );
        for (let y = floorTop; y < H - 30; y++) this.mask[y * W + x] = 1;
      }
      this._carveEllipseMask(540, 505, 175, 42, 1);
      this._carveEllipseMask(1000, 445, 210, 45, 1);
      this._carveEllipseMask(1460, 510, 175, 42, 1);
      for (let y = 18; y < H - 150; y++) {
        const lw = 85 + Math.sin(y * 0.025) * 24;
        const rw = 85 + Math.cos(y * 0.025) * 24;
        for (let x = 30; x < lw; x++) this.mask[y * W + x] = 1;
        for (let x = W - rw; x < W - 30; x++) this.mask[y * W + x] = 1;
      }
    } else if (mapType === 'islands') {
      const islands = [
        { cx: 310, cy: 640, rx: 195, ry: 170 },
        { cx: 775, cy: 525, rx: 180, ry: 120 },
        { cx: 1235, cy: 560, rx: 185, ry: 132 },
        { cx: 1685, cy: 630, rx: 195, ry: 168 },
        { cx: 1005, cy: 335, rx: 145, ry: 48 },
      ];
      for (const isl of islands) {
        this._fillOrganicEllipse(isl.cx, isl.cy, isl.rx, isl.ry);
      }
    } else if (mapType === 'canyon') {
      const leftEdge = 700 + Math.floor((r() - 0.5) * 40);
      const rightEdge = 1300 + Math.floor((r() - 0.5) * 40);
      for (let x = 70; x < W - 70; x++) {
        let topY = -1;
        if (x <= leftEdge) {
          const t = (x - 70) / (leftEdge - 70);
          const step = t < 0.34 ? 0 : t < 0.66 ? 130 : 265;
          const ramp = Math.pow(t, 4) * 140;
          topY = 300 + step + ramp + (this._fbm1D(x * 0.009, 3) - 0.5) * 48;
        } else if (x >= rightEdge) {
          const t = (W - 70 - x) / (W - 70 - rightEdge);
          const step = t < 0.34 ? 0 : t < 0.66 ? 130 : 265;
          const ramp = Math.pow(t, 4) * 140;
          topY = 300 + step + ramp + (this._fbm1D(x * 0.009 + 50, 3) - 0.5) * 48;
        }
        if (topY > 0) {
          const botY = H - 38 + Math.sin(x * 0.015) * 10;
          for (let y = clamp(Math.floor(topY), 190, H - 70); y < botY; y++) {
            this.mask[y * W + x] = 1;
          }
        }
      }
      this._drawBridgeMask(leftEdge - 90, rightEdge + 90, 395 + (r() - 0.5) * 35, 36, 46);
      this._fillOrganicEllipse(1000, 610 + (r() - 0.5) * 25, 145, 52);
      this._carveEllipseMask(310, 560, 72, 42, 0);
      this._carveEllipseMask(1690, 560, 72, 42, 0);
    } else if (mapType === 'hippocampus') {
      // Sweeping spiral cortical shell using fast disk stamps (~20x faster than before!)
      const cx = W * 0.5;
      const cy = 535;
      for (let aDeg = -20; aDeg <= 212; aDeg += 2.2) {
        const a = (aDeg * Math.PI) / 180;
        const radX = 760 - (aDeg / 230) * 120;
        const radY = 365 - (aDeg / 230) * 45;
        const px = cx + Math.cos(a) * radX;
        const py = cy + Math.sin(a) * radY * 0.92;
        const thick = 48 + Math.sin(a * 4 + this.seed) * 10;
        this._stampDiskMask(px, py, thick, thick * 0.85, 1);
      }
      for (let aDeg = 185; aDeg <= 300; aDeg += 2.5) {
        const a = (aDeg * Math.PI) / 180;
        const px = cx - 40 + Math.cos(a) * 620;
        const py = cy + Math.sin(a) * 320;
        this._stampDiskMask(px, py, 44, 34, 1);
      }
      this._fillOrganicEllipse(560, 560 + (r() - 0.5) * 30, 165, 42);
      this._fillOrganicEllipse(1020, 445 + (r() - 0.5) * 30, 185, 44);
      this._fillOrganicEllipse(1430, 595 + (r() - 0.5) * 30, 175, 44);
      this._fillOrganicEllipse(1000, 775, 290, 95);
    } else if (mapType === 'towers') {
      const count = 5 + Math.floor(r() * 2);
      const spacing = (W - 380) / (count - 1);
      const cols = [];
      for (let i = 0; i < count; i++) {
        const tx = Math.round(190 + i * spacing + (r() - 0.5) * 55);
        const topY = Math.round(285 + (i % 2 === 0 ? 115 : 0) + r() * 85);
        cols.push({ x: tx, topY });
        const baseW = 46 + r() * 14;
        for (let y = topY + 22; y < H - 35; y++) {
          const t = (y - topY) / (H - topY);
          const halfW = baseW * (0.72 + t * 0.55) + Math.sin(y * 0.032 + tx) * 11;
          for (let x = Math.floor(tx - halfW); x <= Math.ceil(tx + halfW); x++) {
            if (x > 35 && x < W - 35) this.mask[y * W + x] = 1;
          }
        }
        this._fillOrganicEllipse(tx, topY + 22, 102 + r() * 24, 34);
      }
      if (cols.length >= 2) {
        this._drawBridgeMask(cols[0].x, cols[1].x, Math.max(cols[0].topY, cols[1].topY) + 95, 24, 36);
        this._drawBridgeMask(
          cols[cols.length - 2].x,
          cols[cols.length - 1].x,
          Math.max(cols[cols.length - 2].topY, cols[cols.length - 1].topY) + 95,
          24,
          36
        );
      }
    } else if (mapType === 'fortress') {
      const buildCitadel = (cx, facingRight) => {
        for (let y = 300; y < H - 35; y++) {
          const taper = (y - 300) / (H - 300);
          const hw = 245 + taper * 45 + Math.sin(y * 0.04) * 8;
          for (let x = Math.floor(cx - hw); x <= Math.ceil(cx + hw); x++) {
            if (x > 35 && x < W - 35) this.mask[y * W + x] = 1;
          }
        }
        for (let b = -2; b <= 2; b++) {
          const bx = cx + b * 86;
          this._fillOrganicEllipse(bx, 286, 26, 28);
        }
        this._carveEllipseMask(cx, 300, 120, 32, 0);
        this._carveEllipseMask(cx, 465, 165, 68, 0);
        this._carveEllipseMask(cx, 665, 155, 64, 0);
        const dir = facingRight ? 1 : -1;
        this._carveEllipseMask(cx + dir * 210, 468, 88, 38, 0);
        this._carveEllipseMask(cx + dir * 215, 668, 92, 40, 0);
        this._carveEllipseMask(cx - dir * 210, 470, 56, 30, 0);
        this._carveEllipseMask(cx - dir * 45, 365, 42, 46, 0);
      };
      buildCitadel(385, true);
      buildCitadel(1615, false);

      this._fillOrganicEllipse(1000, 560, 165, 95);
      this._fillOrganicEllipse(1000, 745, 195, 115);
      this._drawBridgeMask(610, 860, 610, 18, 36);
      this._drawBridgeMask(1140, 1390, 610, 18, 36);
    }

    // Smooth single-pixel spikes/potholes so walking never snags on 1px artifacts
    this._smoothMaskArtifacts();
    this.renderVisual(theme, r);
  }

  _smoothMaskArtifacts() {
    const W = this.width;
    const H = this.height;
    const m = this.mask;
    // Remove isolated 1-2px jagged spikes protruding into air (fast single pass)
    for (let y = 2; y < H - 2; y++) {
      const row = y * W;
      for (let x = 2; x < W - 2; x++) {
        const idx = row + x;
        if (m[idx] === 1) {
          const n = m[idx - 1] + m[idx + 1] + m[idx - W] + m[idx + W];
          if (n <= 1) m[idx] = 0;
        }
      }
    }
  }

  _stampDiskMask(cx, cy, rx, ry, fillVal) {
    const W = this.width;
    const H = this.height;
    const x0 = clamp(Math.floor(cx - rx - 4), 1, W - 2);
    const x1 = clamp(Math.ceil(cx + rx + 4), 1, W - 2);
    const y0 = clamp(Math.floor(cy - ry - 4), 1, H - 2);
    const y1 = clamp(Math.ceil(cy + ry + 4), 1, H - 2);
    const invRx = 1 / rx;
    const invRy = 1 / ry;
    const fbm = this._noiseFbm;
    const sOff = (Math.floor(this.seed) & 255);
    for (let y = y0; y <= y1; y++) {
      const dy = (y - cy) * invRy;
      const dy2 = dy * dy;
      const row = y * W;
      const ny = ((y >> 1) + sOff) & 255;
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) * invRx;
        const jit = fbm[(ny << 8) | (((x >> 1) + sOff) & 255)] * 0.14;
        if (dx * dx + dy2 + jit < 1.0) {
          this.mask[row + x] = fillVal;
        }
      }
    }
  }

  _drawBridgeMask(x1, x2, yMid, sag, thickness) {
    const W = this.width;
    const H = this.height;
    const span = Math.max(1, x2 - x1);
    for (let x = Math.floor(x1); x <= Math.ceil(x2); x++) {
      const t = (x - x1) / span;
      const arch = Math.sin(t * Math.PI) * sag;
      const wobble = (this._fbm1D(x * 0.008, 3) - 0.5) * 24;
      const cy = yMid - arch + wobble;
      const halfT = thickness * (0.72 + 0.35 * Math.abs(t - 0.5) * 2) * 0.5;
      for (let y = Math.floor(cy - halfT); y <= Math.ceil(cy + halfT); y++) {
        if (y > 90 && y < H - 45 && x > 32 && x < W - 32) {
          this.mask[y * W + x] = 1;
        }
      }
    }
  }

  _fillOrganicEllipse(cx, cy, rx, ry) {
    const W = this.width;
    const H = this.height;
    const invRx = 1 / rx;
    const invRy = 1 / ry;
    const fbm = this._noiseFbm;
    const sOff = Math.floor(this.seed) & 255;
    const y0 = Math.max(60, Math.floor(cy - ry - 32));
    const y1 = Math.min(H - 36, Math.ceil(cy + ry + 32));
    const x0 = Math.max(32, Math.floor(cx - rx - 32));
    const x1 = Math.min(W - 33, Math.ceil(cx + rx + 32));
    for (let y = y0; y <= y1; y++) {
      const dy = (y - cy) * invRy;
      const dy2 = dy * dy;
      const topMod = dy < 0 ? dy * 0.24 : 0;
      const row = y * W;
      const ny = ((y >> 1) + sOff) & 255;
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) * invRx;
        const n = fbm[(ny << 8) | (((x >> 1) + sOff) & 255)] * 0.19;
        if (dx * dx + dy2 + n + topMod < 1.0) this.mask[row + x] = 1;
      }
    }
  }

  _carveEllipseMask(cx, cy, rx, ry, fillVal) {
    const W = this.width;
    const H = this.height;
    const x0 = clamp(Math.floor(cx - rx - 15), 1, W - 2);
    const x1 = clamp(Math.ceil(cx + rx + 15), 1, W - 2);
    const y0 = clamp(Math.floor(cy - ry - 15), 1, H - 2);
    const y1 = clamp(Math.ceil(cy + ry + 15), 1, H - 2);
    const invRx = 1 / rx;
    const invRy = 1 / ry;
    const fbm = this._noiseFbm;
    const sOff = Math.floor(this.seed) & 255;
    for (let y = y0; y <= y1; y++) {
      const dy = (y - cy) * invRy;
      const dy2 = dy * dy;
      const row = y * W;
      const ny = ((y >> 1) + sOff) & 255;
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) * invRx;
        const jitter = fbm[(ny << 8) | (((x >> 1) + sOff) & 255)] * 0.14;
        if (dx * dx + dy2 + jitter < 1.0) {
          this.mask[row + x] = fillVal;
        }
      }
    }
  }

  // Construct a solid destructible ribbed bioluminescent myelin bridge (Girder weapon!)
  buildGirder(cx, cy, angle, length = 148, thickness = 18, theme = VISUAL_THEMES.biolum) {
    const W = this.width;
    const H = this.height;
    const halfL = length * 0.5;
    const halfT = thickness * 0.5;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const bound = Math.ceil(Math.hypot(halfL, halfT) + 4);
    const x0 = clamp(Math.floor(cx - bound), 1, W - 2);
    const x1 = clamp(Math.ceil(cx + bound), 1, W - 2);
    const y0 = clamp(Math.floor(cy - bound), 1, H - 2);
    const y1 = clamp(Math.ceil(cy + bound), 1, H - 2);

    let added = 0;
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      const row = y * W;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const lx = dx * cos + dy * sin;
        const ly = -dx * sin + dy * cos;
        if (Math.abs(lx) <= halfL && Math.abs(ly) <= halfT) {
          if (this.mask[row + x] === 0) {
            this.mask[row + x] = 1;
            added++;
          }
        }
      }
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    const grad = ctx.createLinearGradient(0, -halfT, 0, halfT);
    grad.addColorStop(0, '#ccf7f1');
    grad.addColorStop(0.22, '#2dd4bf');
    grad.addColorStop(0.68, '#0f766e');
    grad.addColorStop(1, '#0b3c3c');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(-halfL, -halfT, length, thickness, 6);
    ctx.fill();
    ctx.strokeStyle = theme?.membraneEdge || '#ecfeff';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(-halfL + 8, -halfT + 2.5);
    ctx.lineTo(halfL - 8, -halfT + 2.5);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(236, 254, 255, 0.42)';
    ctx.lineWidth = 1.5;
    for (let rx = -halfL + 20; rx < halfL - 12; rx += 22) {
      ctx.beginPath();
      ctx.moveTo(rx, -halfT + 2);
      ctx.lineTo(rx, halfT - 2);
      ctx.stroke();
    }
    ctx.restore();
    this.refreshMinimap();
    return added;
  }

  renderVisual(theme, rngFn = null) {
    const r = typeof rngFn === 'function' ? rngFn : createRng(Math.floor(this.seed * 100) + 17);
    const W = this.width;
    const H = this.height;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, W, H);

    const img = ctx.createImageData(W, H);
    const data = img.data;
    const mask = this.mask;
    const fbm = this._noiseFbm;
    const ridge = this._noiseRidge;
    const cell = this._noiseCell;
    const seedOffX = (Math.floor(this.seed * 3.1) & 255);
    const seedOffY = (Math.floor(this.seed * 7.7) & 255);

    const hexToRgb = (hex) => {
      const h = hex.replace('#', '');
      return [
        parseInt(h.slice(0, 2), 16),
        parseInt(h.slice(2, 4), 16),
        parseInt(h.slice(4, 6), 16),
      ];
    };

    const cOuter = hexToRgb(theme.tissueOuter);
    const cMid = hexToRgb(theme.tissueMid);
    const cDeep = hexToRgb(theme.tissueDeep);
    const cCore = hexToRgb(theme.tissueCore);
    const cEdge = hexToRgb(theme.membraneEdge);
    const cGlow = hexToRgb(theme.membraneGlow);

    const cOuterR = cOuter[0], cOuterG = cOuter[1], cOuterB = cOuter[2];
    const cMidR = cMid[0], cMidG = cMid[1], cMidB = cMid[2];
    const cDeepR = cDeep[0], cDeepG = cDeep[1], cDeepB = cDeep[2];
    const cCoreR = cCore[0], cCoreG = cCore[1], cCoreB = cCore[2];
    const cEdgeR = cEdge[0], cEdgeG = cEdge[1], cEdgeB = cEdge[2];
    const cGlowR = cGlow[0], cGlowG = cGlow[1], cGlowB = cGlow[2];

    // Fast 2-pass Chamfer distance transform (reused Uint16Array, zero GC!)
    const distMap = this._distMap;
    const total = W * H;
    const INF = 2500;
    for (let i = 0; i < total; i++) distMap[i] = mask[i] ? INF : 0;

    for (let y = 1; y < H - 1; y++) {
      const row = y * W;
      const up = row - W;
      for (let x = 1; x < W - 1; x++) {
        const idx = row + x;
        let d = distMap[idx];
        if (d === 0) continue;
        const dUp = distMap[up + x] + 3;
        const dLeft = distMap[idx - 1] + 3;
        const dUL = distMap[up + x - 1] + 4;
        const dUR = distMap[up + x + 1] + 4;
        if (dUp < d) d = dUp;
        if (dLeft < d) d = dLeft;
        if (dUL < d) d = dUL;
        if (dUR < d) d = dUR;
        distMap[idx] = d;
      }
    }
    for (let y = H - 2; y >= 1; y--) {
      const row = y * W;
      const dn = row + W;
      for (let x = W - 2; x >= 1; x--) {
        const idx = row + x;
        let d = distMap[idx];
        if (d === 0) continue;
        const dDn = distMap[dn + x] + 3;
        const dRight = distMap[idx + 1] + 3;
        const dDL = distMap[dn + x - 1] + 4;
        const dDR = distMap[dn + x + 1] + 4;
        if (dDn < d) d = dDn;
        if (dRight < d) d = dRight;
        if (dDL < d) d = dDL;
        if (dDR < d) d = dDR;
        distMap[idx] = d;
      }
    }

    const topEdgePoints = [];

    // Zero trig calls inside 2M-pixel loop: pure LUT organic fBm + ridge bump + 3D directional lighting!
    for (let y = 0; y < H; y++) {
      const row = y * W;
      const nyLarge = ((y >> 1) + seedOffY) & 255;
      const nyFine = (y + seedOffY) & 255;
      const nyLargeRow = nyLarge << 8;
      const nyFineRow = nyFine << 8;
      const canUp1 = y > 0;
      const canUp2 = y > 1;
      const canUp3 = y > 2;
      const canDn1 = y < H - 1;
      const canDn2 = y < H - 2;
      const canDn10 = y < H - 10;
      const inY = y > 1 && y < H - 2;

      for (let x = 0; x < W; x++) {
        const idx = row + x;
        if (mask[idx] === 0) continue;

        const p = idx << 2;
        if (canUp1 && mask[idx - W] === 0) {
          if ((x & 15) === 0) topEdgePoints.push({ x, y });
          const r1 = cEdgeR + 20;
          const g1 = cEdgeG + 16;
          const b1 = cEdgeB + 14;
          data[p] = r1 > 255 ? 255 : r1;
          data[p + 1] = g1 > 255 ? 255 : g1;
          data[p + 2] = b1 > 255 ? 255 : b1;
          data[p + 3] = 255;
          continue;
        }
        if (canUp2 && mask[idx - W * 2] === 0) {
          data[p] = (cEdgeR + cGlowR) >> 1;
          data[p + 1] = (cEdgeG + cGlowG) >> 1;
          data[p + 2] = (cEdgeB + cGlowB) >> 1;
          data[p + 3] = 255;
          continue;
        }
        if (canUp3 && mask[idx - W * 3] === 0) {
          data[p] = cGlowR;
          data[p + 1] = cGlowG;
          data[p + 2] = cGlowB;
          data[p + 3] = 255;
          continue;
        }
        if (canDn1 && mask[idx + W] === 0) {
          const r1 = (cCoreR * 0.65 + 6) | 0;
          const g1 = (cCoreG * 0.82 + 20) | 0;
          const b1 = (cCoreB * 0.94 + 30) | 0;
          data[p] = r1 > 255 ? 255 : r1;
          data[p + 1] = g1 > 255 ? 255 : g1;
          data[p + 2] = b1 > 255 ? 255 : b1;
          data[p + 3] = 255;
          continue;
        }

        const depth = distMap[idx] * 0.3333333;
        const nIdxLarge = nyLargeRow | (((x >> 1) + seedOffX) & 255);
        const nIdxFine = nyFineRow | ((x + seedOffX) & 255);
        const fVal = fbm[nIdxLarge];
        const rVal = ridge[nIdxLarge];
        const cVal = cell[nIdxFine];

        // 3D sculpted directional lighting (Chamfer macro normal + fBm micro bump)
        let shade = 0;
        if (inY && x > 1 && x < W - 2 && depth < 38) {
          const gx = distMap[idx + 1] - distMap[idx - 1];
          const gy = distMap[idx + W] - distMap[idx - W];
          const gLenSq = gx * gx + gy * gy;
          if (gLenSq > 0) {
            const invLen = 1 / Math.sqrt(gLenSq);
            let nl = (gx * 0.44 + gy * 0.898) * invLen;
            if (nl > 1) nl = 1;
            else if (nl < -1) nl = -1;
            shade = nl * 34 * (1 - depth * 0.0263);
          }
        }
        // Subtle organic interior bump-mapping from ridge gradient
        const rRight = ridge[nyLargeRow | ((((x >> 1) + seedOffX) + 1) & 255)];
        const bumpShade = (rVal - rRight) * 26;

        // Organic histological strata with slight noisy depth warp (removes rigid contour lines!)
        const effDepth = depth + fVal * 4.5;
        let cr, cg, cb;
        if (effDepth <= 16) {
          const t = effDepth < 0 ? 0 : effDepth * 0.0625;
          cr = cOuterR + (cMidR - cOuterR) * t;
          cg = cOuterG + (cMidG - cOuterG) * t;
          cb = cOuterB + (cMidB - cOuterB) * t;
        } else if (effDepth <= 26) {
          // Luminous pale myelinated subcortical boundary band
          const u = (effDepth - 16) * 0.1;
          const bell = 4 * u * (1 - u);
          cr = cMidR + (cGlowR - cMidR) * (bell * 0.28);
          cg = cMidG + (cGlowG - cMidG) * (bell * 0.25);
          cb = cMidB + (cGlowB - cMidB) * (bell * 0.24);
        } else if (effDepth <= 88) {
          const t = (effDepth - 26) * 0.01613;
          cr = cMidR + (cDeepR - cMidR) * t;
          cg = cMidG + (cDeepG - cMidG) * t;
          cb = cMidB + (cDeepB - cMidB) * t;
        } else {
          let t = (effDepth - 88) * 0.008;
          if (t > 1) t = 1;
          cr = cDeepR + (cCoreR - cDeepR) * t;
          cg = cDeepG + (cCoreG - cDeepG) * t;
          cb = cDeepB + (cCoreB - cDeepB) * t;
        }

        const underAO =
          canDn2 && mask[idx + W * 2] === 0 ? -20 : canDn10 && mask[idx + W * 10] === 0 ? -11 : 0;
        const mod = shade + bumpShade + fVal * 16 + rVal * 13 + cVal * 7 + underAO;

        let rr = (cr + mod) | 0;
        let gg = (cg + mod * 0.86) | 0;
        let bb = (cb + mod * 0.82) | 0;
        data[p] = rr < 0 ? 0 : rr > 255 ? 255 : rr;
        data[p + 1] = gg < 0 ? 0 : gg > 255 ? 255 : gg;
        data[p + 2] = bb < 0 ? 0 : bb > 255 ? 255 : bb;
        data[p + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';

    // 1. Folded Cortical Sulci Grooves (paired deep crease + wet specular highlight)
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 0; i < 48; i++) {
      let tx = 40 + r() * (W - 80);
      let ty = 155 + r() * (H - 205);
      let ang = (r() - 0.5) * 1.1;
      const pts = [{ x: tx, y: ty }];
      for (let s = 0; s < 11; s++) {
        ang += (r() - 0.5) * 0.62;
        tx += Math.cos(ang) * 25;
        ty += Math.sin(ang) * 20;
        pts.push({ x: tx, y: ty });
      }
      ctx.strokeStyle = 'rgba(6, 2, 10, 0.22)';
      ctx.lineWidth = 6 + r() * 8;
      ctx.beginPath();
      pts.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 232, 218, 0.12)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      pts.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x - 2, pt.y - 2.6) : ctx.lineTo(pt.x - 2, pt.y - 2.6)));
      ctx.stroke();
    }

    // 2. Branching Luminous Capillary / Axon Vessels + Synaptic Pearl Nodes
    for (let i = 0; i < 64; i++) {
      let vx = 55 + r() * (W - 110);
      let vy = 115 + r() * (H - 165);
      let ang = (r() - 0.5) * Math.PI * 2;
      const baseW = 1.5 + r() * 1.6;
      ctx.strokeStyle = theme.veinColor;
      ctx.lineWidth = baseW;
      ctx.beginPath();
      ctx.moveTo(vx, vy);
      const steps = 8 + Math.floor(r() * 9);
      for (let s = 0; s < steps; s++) {
        ang += (r() - 0.5) * 0.85;
        const nx = vx + Math.cos(ang) * (15 + r() * 11);
        const ny = vy + Math.sin(ang) * (15 + r() * 11);
        ctx.lineTo(nx, ny);
        if (s > 1 && s % 3 === 0) {
          ctx.stroke();
          ctx.beginPath();
          ctx.lineWidth = baseW * 0.52;
          const bAng = ang + (r() < 0.5 ? 0.68 : -0.68);
          const bx = nx + Math.cos(bAng) * 16;
          const by = ny + Math.sin(bAng) * 16;
          const ex = bx + Math.cos(bAng + 0.3) * 14;
          const ey = by + Math.sin(bAng + 0.3) * 14;
          ctx.moveTo(nx, ny);
          ctx.lineTo(bx, by);
          ctx.lineTo(ex, ey);
          ctx.stroke();
          ctx.fillStyle = theme.membraneEdge;
          ctx.globalAlpha = 0.34;
          ctx.beginPath();
          ctx.arc(ex, ey, 2.0, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
          ctx.lineWidth = baseW;
          ctx.beginPath();
          ctx.moveTo(nx, ny);
        }
        vx = nx;
        vy = ny;
      }
      ctx.stroke();
    }

    // 3. Glial Micro-Vacuoles, Bioluminescent Pores & Depth Specks
    for (let i = 0; i < 220; i++) {
      const cx = 55 + r() * (W - 110);
      const cy = 110 + r() * (H - 160);
      const rad = 1.8 + r() * 6.2;
      if (i % 9 === 0) {
        ctx.fillStyle = theme.uiAccent;
        ctx.globalAlpha = 0.14;
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 0.85, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      } else {
        ctx.fillStyle = i % 3 === 0 ? 'rgba(255, 232, 215, 0.14)' : 'rgba(8, 2, 8, 0.22)';
        ctx.beginPath();
        ctx.arc(cx, cy, rad, 0, Math.PI * 2);
        ctx.fill();
        if (i % 4 === 0 && rad > 4.0) {
          ctx.strokeStyle = 'rgba(255, 230, 210, 0.20)';
          ctx.lineWidth = 0.9;
          ctx.stroke();
        }
      }
    }

    // 4. Wet Specular Pia Membrane Beads along walkable top edges
    ctx.strokeStyle = theme.membraneEdge;
    ctx.globalAlpha = 0.48;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    for (const pt of topEdgePoints) {
      ctx.moveTo(pt.x - 3.2, pt.y + 0.5);
      ctx.arc(pt.x, pt.y + 1.2, 3.6, Math.PI * 1.1, Math.PI * 1.9);
    }
    ctx.stroke();
    ctx.restore();

    // 5. Delicate Surface Receptor Micro-Tufts above walkable edges (batched single stroke!)
    ctx.save();
    ctx.strokeStyle = theme.membraneGlow;
    ctx.globalAlpha = 0.38;
    ctx.lineWidth = 1.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < topEdgePoints.length; i += 2) {
      const pt = topEdgePoints[i];
      if (pt.y < 140 || pt.y > H - 90) continue;
      const h = 3.5 + (i % 3) * 1.8;
      const sway = Math.sin(pt.x * 0.05) * 2.2;
      ctx.moveTo(pt.x, pt.y);
      ctx.quadraticCurveTo(pt.x + sway * 0.5, pt.y - h * 0.6, pt.x + sway, pt.y - h);
    }
    ctx.stroke();
    ctx.restore();

    this.refreshMinimap();
  }

  isSolid(x, y) {
    const ix = x | 0;
    const iy = y | 0;
    if (ix < 0 || ix >= this.width || iy < 0 || iy >= this.height) return false;
    return this.mask[iy * this.width + ix] === 1;
  }

  carveCrater(cx, cy, radius, theme) {
    const W = this.width;
    const H = this.height;
    const rInt = Math.ceil(radius + 3);
    const x0 = clamp(Math.floor(cx - rInt), 0, W - 1);
    const x1 = clamp(Math.ceil(cx + rInt), 0, W - 1);
    const y0 = clamp(Math.floor(cy - rInt), 0, H - 1);
    const y1 = clamp(Math.ceil(cy + rInt), 0, H - 1);
    const r2 = radius * radius;
    const mask = this.mask;

    let pixelsRemoved = 0;
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      const dy2 = dy * dy;
      const row = y * W;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        if (dx * dx + dy2 <= r2) {
          if (mask[row + x] === 1) {
            mask[row + x] = 0;
            pixelsRemoved++;
          }
        }
      }
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';

    // Scorched gradient rim with glowing hot bio-char
    const scorchGrad = ctx.createRadialGradient(cx, cy, radius * 0.7, cx, cy, radius + 16);
    scorchGrad.addColorStop(0, theme.scorchInner);
    scorchGrad.addColorStop(0.32, theme.scorchOuter);
    scorchGrad.addColorStop(0.75, 'rgba(18, 6, 10, 0.58)');
    scorchGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = scorchGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 16, 0, Math.PI * 2);
    ctx.fill();

    // Radiating micro-fracture cracks around impact
    if (radius >= 24) {
      ctx.strokeStyle = theme.scorchOuter;
      ctx.globalAlpha = 0.68;
      ctx.lineWidth = 1.4;
      const cracks = Math.min(9, Math.floor(radius / 8));
      ctx.beginPath();
      for (let i = 0; i < cracks; i++) {
        const a = (i / cracks) * Math.PI * 2 + Math.sin(cx + i * 2.1) * 0.4;
        const r1 = radius - 1;
        const r2c = radius + 9 + ((i * 7) % 11);
        ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
        ctx.lineTo(
          cx + Math.cos(a + 0.1) * ((r1 + r2c) * 0.5),
          cy + Math.sin(a + 0.1) * ((r1 + r2c) * 0.5)
        );
        ctx.lineTo(cx + Math.cos(a) * r2c, cy + Math.sin(a) * r2c);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (pixelsRemoved > 0) this.refreshMinimap();
    return pixelsRemoved;
  }

  getSurfaceNormal(x, y) {
    for (const rad of [5, 11]) {
      let nx = 0;
      let ny = 0;
      for (let dy = -rad; dy <= rad; dy++) {
        for (let dx = -rad; dx <= rad; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (this.isSolid(x + dx, y + dy)) {
            nx -= dx;
            ny -= dy;
          }
        }
      }
      const len = Math.hypot(nx, ny);
      if (len >= 0.001) return { x: nx / len, y: ny / len };
    }
    return { x: 0, y: -1 };
  }

  raycast(x1, y1, x2, y2, step = 2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const d = Math.hypot(dx, dy);
    if (d < 0.001) return { hit: false, x: x2, y: y2, dist: 0 };
    const steps = Math.ceil(d / step);
    const sx = dx / steps;
    const sy = dy / steps;
    let x = x1;
    let y = y1;
    for (let i = 1; i <= steps; i++) {
      x += sx;
      y += sy;
      if (x < 0 || x >= this.width || y < 0 || y >= this.height) {
        return { hit: false, x, y, dist: i * step };
      }
      if (this.isSolid(x, y)) {
        return { hit: true, x, y, dist: i * step };
      }
    }
    return { hit: false, x: x2, y: y2, dist: d };
  }

  isAreaClear(cx, cy, radius) {
    if (this.isSolid(cx, cy)) return false;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      if (this.isSolid(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius)) {
        return false;
      }
    }
    return true;
  }

  findOpenAirPoint(minX, maxX, waterLevel, clearRadius = 28, rngFn = null) {
    const r = typeof rngFn === 'function' ? rngFn : nextRand;
    const minY = this.isCavern ? 210 : 120;
    const maxY = Math.max(minY + 40, waterLevel - 95);
    let fallback = null;
    for (let i = 0; i < 120; i++) {
      const x = Math.round(minX + r() * (maxX - minX));
      const y = Math.round(minY + r() * (maxY - minY));
      if (!this.isAreaClear(x, y, clearRadius)) continue;
      let hasGroundBelow = false;
      for (let py = y + clearRadius; py < waterLevel - 20; py += 12) {
        if (this.isSolid(x, py)) {
          hasGroundBelow = true;
          break;
        }
      }
      if (hasGroundBelow) return { x, y };
      if (!fallback) fallback = { x, y };
    }
    return fallback || { x: Math.round((minX + maxX) * 0.5), y: Math.round((minY + maxY) * 0.5) };
  }

  findCrateDropSpot(waterLevel, preferredMinX = 180, preferredMaxX = WORLD_WIDTH - 180, rngFn = null) {
    const r = typeof rngFn === 'function' ? rngFn : nextRand;
    const search = (loX, hiX, tries) => {
      const cLo = clamp(Math.floor(loX), 140, this.width - 140);
      const cHi = clamp(Math.floor(hiX), cLo + 20, this.width - 140);
      for (let i = 0; i < tries; i++) {
        const x = Math.round(cLo + r() * (cHi - cLo));
        let airAbove = 0;
        for (let y = 36; y < waterLevel - 35; y++) {
          if (!this.isSolid(x, y)) {
            airAbove++;
          } else {
            if (airAbove >= 68 && !this.isSolid(x - 10, y - 16) && !this.isSolid(x + 10, y - 16)) {
              const shaftTop = y - airAbove;
              const underRoof = shaftTop > 38;
              const minSafeY = underRoof ? shaftTop + 22 : 48;
              const maxSafeY = y - 36;
              if (maxSafeY < minSafeY) {
                airAbove = 0;
                continue;
              }
              const spawnY = underRoof
                ? clamp(shaftTop + 24, minSafeY, maxSafeY)
                : clamp(Math.min(y - 140, 92), minSafeY, maxSafeY);
              if (!this.isAreaClear(x, spawnY, 14)) {
                airAbove = 0;
                continue;
              }
              return { x, y: spawnY, groundY: y };
            }
            airAbove = 0;
          }
        }
      }
      return null;
    };

    const preferred = search(preferredMinX, preferredMaxX, 45);
    if (preferred) return preferred;
    const full = search(150, this.width - 150, 90);
    if (full) return full;
    const airPt = this.findOpenAirPoint(180, this.width - 180, waterLevel, 16, r);
    return { x: airPt.x, y: airPt.y, groundY: waterLevel - 60 };
  }

  findSurfaceY(x, startY = 40, maxY = WORLD_HEIGHT - 60) {
    const ix = clamp(Math.floor(x), 20, this.width - 20);
    let airRun = 0;
    for (let y = startY; y < maxY; y++) {
      if (!this.isSolid(ix, y)) {
        airRun++;
      } else if (airRun >= 34) {
        return y - 15;
      } else {
        airRun = 0;
      }
    }
    return 300;
  }

  findSpawnPoints(count, waterLevel, rngFn = null) {
    const r = typeof rngFn === 'function' ? rngFn : nextRand;
    const candidates = [];
    const stepX = 24;
    for (let x = 130; x < this.width - 130; x += stepX) {
      let airRun = 0;
      const startY = this.isCavern ? 130 : 40;
      for (let y = startY; y < waterLevel - 40; y++) {
        if (!this.isSolid(x, y)) {
          airRun++;
        } else {
          if (airRun >= 42) {
            if (
              this.isSolid(x - 8, y + 6) &&
              this.isSolid(x + 8, y + 6) &&
              !this.isSolid(x - 10, y - 16) &&
              !this.isSolid(x + 10, y - 16)
            ) {
              candidates.push({ x, y: y - 16 });
            }
          }
          airRun = 0;
          y += 55;
        }
      }
    }

    if (candidates.length === 0) {
      return Array.from({ length: count }, (_, i) => ({
        x: 240 + i * 120,
        y: 260,
      }));
    }

    const chosen = [];
    const first = candidates[Math.floor(r() * candidates.length)];
    chosen.push(first);
    while (chosen.length < count) {
      let best = null;
      let bestMinDist = -1;
      for (const c of candidates) {
        let minD = Infinity;
        for (const ch of chosen) {
          const d = Math.hypot(c.x - ch.x, c.y - ch.y);
          if (d < minD) minD = d;
        }
        const score = minD + r() * 45;
        if (score > bestMinDist) {
          bestMinDist = score;
          best = c;
        }
      }
      if (!best) break;
      chosen.push(best);
    }
    return chosen;
  }

  findSynapseNodePoints(count, waterLevel, rngFn = null) {
    const r = typeof rngFn === 'function' ? rngFn : nextRand;
    const spots = [];
    const margin = 220;
    const tries = 240;
    for (let t = 0; t < tries && spots.length < count; t++) {
      const x = Math.floor(margin + r() * (this.width - margin * 2));
      let foundY = -1;
      for (let y = this.isCavern ? 180 : 90; y < waterLevel - 65; y++) {
        if (this.isSolid(x, y) && !this.isSolid(x, y - 10)) {
          foundY = y + 8;
          break;
        }
      }
      if (foundY < 0) continue;
      let ok = true;
      for (const s of spots) {
        if (Math.hypot(s.x - x, s.y - foundY) < 250) {
          ok = false;
          break;
        }
      }
      if (ok) spots.push({ x, y: foundY });
    }
    return spots;
  }
}
