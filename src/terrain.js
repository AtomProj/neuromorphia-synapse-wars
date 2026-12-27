// ============================================================================
// NEUROMORPHIA: SYNAPSE WARS — Deterministic Destructible Cortical Terrain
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
    this.mapType = 'cortex';
    this.isCavern = false;
    this.seed = 1337;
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
      const types = ['cortex', 'bridges', 'cavern', 'islands'];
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
      const drawBridge = (x1, x2, yMid, sag, thickness) => {
        for (let x = x1; x <= x2; x++) {
          const t = (x - x1) / (x2 - x1);
          const arch = Math.sin(t * Math.PI) * sag;
          const wobble = (this._fbm1D(x * 0.008, 3) - 0.5) * 28;
          const cy = yMid - arch + wobble;
          const halfT = thickness * (0.72 + 0.35 * Math.abs(t - 0.5) * 2) * 0.5;
          for (let y = Math.floor(cy - halfT); y <= Math.ceil(cy + halfT); y++) {
            if (y > 125 && y < H - 50 && x > 40 && x < W - 40) {
              this.mask[y * W + x] = 1;
            }
          }
        }
      };
      drawBridge(240, 1760, 430, 110, 74);
      drawBridge(280, 1720, 680, -42, 74);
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
        for (let y = Math.floor(isl.cy - isl.ry - 35); y <= Math.ceil(isl.cy + isl.ry + 35); y++) {
          if (y < 140 || y >= H - 40) continue;
          for (let x = Math.floor(isl.cx - isl.rx - 35); x <= Math.ceil(isl.cx + isl.rx + 35); x++) {
            if (x < 40 || x >= W - 40) continue;
            const dx = (x - isl.cx) / isl.rx;
            const dy = (y - isl.cy) / isl.ry;
            const d = dx * dx + dy * dy;
            const n = (this._fbm1D(x * 0.008 + y * 0.004, 3) - 0.5) * 0.34;
            const topMod = dy < 0 ? dy * 0.25 : 0;
            if (d + n + topMod < 1.0) this.mask[y * W + x] = 1;
          }
        }
      }
    }

    this.renderVisual(theme, r);
  }

  _carveEllipseMask(cx, cy, rx, ry, fillVal) {
    const W = this.width;
    const H = this.height;
    const x0 = clamp(Math.floor(cx - rx - 15), 1, W - 2);
    const x1 = clamp(Math.ceil(cx + rx + 15), 1, W - 2);
    const y0 = clamp(Math.floor(cy - ry - 15), 1, H - 2);
    const y1 = clamp(Math.ceil(cy + ry + 15), 1, H - 2);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        const jitter = (this._fbm1D(x * 0.015 + y * 0.01, 2) - 0.5) * 0.22;
        if (dx * dx + dy * dy + jitter < 1.0) {
          this.mask[y * W + x] = fillVal;
        }
      }
    }
  }

  // Construct a solid destructible ribbed bioluminescent myelin bridge (Girder weapon!)
  buildGirder(cx, cy, angle, length = 148, thickness = 18, theme = VISUAL_THEMES.biolum) {
    const W = this.width;
    const H = this.height;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const halfL = length * 0.5;
    const halfT = thickness * 0.5;
    const bound = Math.ceil(halfL + halfT + 4);
    const x0 = clamp(Math.floor(cx - bound), 1, W - 2);
    const x1 = clamp(Math.ceil(cx + bound), 1, W - 2);
    const y0 = clamp(Math.floor(cy - bound), 1, H - 2);
    const y1 = clamp(Math.ceil(cy + bound), 1, H - 2);

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const lx = dx * cos + dy * sin;
        const ly = -dx * sin + dy * cos;
        if (Math.abs(lx) <= halfL && Math.abs(ly) <= halfT) {
          this.mask[y * W + x] = 1;
        }
      }
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    const grad = ctx.createLinearGradient(0, -halfT, 0, halfT);
    grad.addColorStop(0, '#99f6e4');
    grad.addColorStop(0.28, '#2dd4bf');
    grad.addColorStop(0.75, '#0f5c57');
    grad.addColorStop(1, theme.tissueCore);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(-halfL, -halfT, length, thickness, 6);
    ctx.fill();
    ctx.strokeStyle = '#ecfeff';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Ribbed myelin segments
    ctx.strokeStyle = 'rgba(236, 254, 255, 0.45)';
    ctx.lineWidth = 1.4;
    for (let sx = -halfL + 16; sx < halfL - 10; sx += 18) {
      ctx.beginPath();
      ctx.moveTo(sx, -halfT + 2);
      ctx.lineTo(sx, halfT - 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  renderVisual(theme, rngFn = null) {
    const r = typeof rngFn === 'function' ? rngFn : createRng(Math.floor(this.seed * 100) + 17);
    const W = this.width;
    const H = this.height;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, W, H);

    const img = ctx.createImageData(W, H);
    const data = img.data;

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

    const distMap = new Uint16Array(W * H);
    const INF = 2500;
    for (let i = 0; i < W * H; i++) distMap[i] = this.mask[i] ? INF : 0;

    for (let y = 1; y < H - 1; y++) {
      const row = y * W;
      const up = row - W;
      for (let x = 1; x < W - 1; x++) {
        const idx = row + x;
        if (distMap[idx] === 0) continue;
        let d = distMap[idx];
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
        if (distMap[idx] === 0) continue;
        let d = distMap[idx];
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

    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        const idx = row + x;
        if (this.mask[idx] === 0) continue;

        const isTop1 = y > 0 && this.mask[idx - W] === 0;
        const isTop2 = y > 1 && this.mask[idx - W * 2] === 0;
        const depth = distMap[idx] / 3;
        const p = idx * 4;

        if (isTop1) {
          if (x % 14 === 0) topEdgePoints.push({ x, y });
          data[p] = cEdge[0];
          data[p + 1] = cEdge[1];
          data[p + 2] = cEdge[2];
          data[p + 3] = 255;
          continue;
        }
        if (isTop2) {
          data[p] = cGlow[0];
          data[p + 1] = cGlow[1];
          data[p + 2] = cGlow[2];
          data[p + 3] = 255;
          continue;
        }

        const tractWave =
          Math.sin((x * 0.022 + Math.sin(y * 0.018) * 3.1) * 1.5) * 0.55 +
          Math.cos(y * 0.045 - Math.sin(x * 0.014) * 2.2) * 0.45;
        const fineCell = Math.sin(x * 0.14 + y * 0.09) * Math.cos(y * 0.13 - x * 0.07);
        const grain = (((x * 374761 + y * 668265) ^ (x * y)) & 255) / 255 - 0.5;

        let cr, cg, cb;
        if (depth <= 19) {
          const t = depth / 19;
          cr = lerp(cOuter[0], cMid[0], t);
          cg = lerp(cOuter[1], cMid[1], t);
          cb = lerp(cOuter[2], cMid[2], t);
        } else if (depth <= 25) {
          const t = Math.sin(((depth - 19) / 6) * Math.PI);
          cr = lerp(cMid[0], cOuter[0], t * 0.25);
          cg = lerp(cMid[1], cOuter[1], t * 0.25);
          cb = lerp(cMid[2], cOuter[2], t * 0.25);
        } else if (depth <= 82) {
          const t = (depth - 25) / 57;
          cr = lerp(cMid[0], cDeep[0], t);
          cg = lerp(cMid[1], cDeep[1], t);
          cb = lerp(cMid[2], cDeep[2], t);
        } else {
          const t = clamp((depth - 82) / 130, 0, 1);
          cr = lerp(cDeep[0], cCore[0], t);
          cg = lerp(cDeep[1], cCore[1], t);
          cb = lerp(cDeep[2], cCore[2], t);
        }

        const lightBias = y > 8 && this.mask[(y - 8) * W + x] === 0 ? 15 : 0;
        const mod = tractWave * 13 + fineCell * 5 + grain * 8 + lightBias;
        data[p] = clamp(cr + mod, 0, 255);
        data[p + 1] = clamp(cg + mod * 0.82, 0, 255);
        data[p + 2] = clamp(cb + mod * 0.78, 0, 255);
        data[p + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';

    ctx.lineCap = 'round';
    for (let i = 0; i < 36; i++) {
      let tx = 40 + r() * (W - 80);
      let ty = 220 + r() * (H - 260);
      let ang = r() - 0.5;
      ctx.strokeStyle = i % 2 === 0 ? 'rgba(255, 225, 205, 0.07)' : 'rgba(10, 4, 10, 0.12)';
      ctx.lineWidth = 5 + r() * 9;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      for (let s = 0; s < 12; s++) {
        ang += (r() - 0.5) * 0.56;
        tx += Math.cos(ang) * 28;
        ty += Math.sin(ang) * 22;
        ctx.lineTo(tx, ty);
      }
      ctx.stroke();
    }

    for (let i = 0; i < 54; i++) {
      let vx = 60 + r() * (W - 120);
      let vy = 150 + r() * (H - 205);
      let ang = (r() - 0.5) * Math.PI * 2;
      const baseW = 1.6 + r() * 1.4;
      ctx.strokeStyle = theme.veinColor;
      ctx.lineWidth = baseW;
      ctx.beginPath();
      ctx.moveTo(vx, vy);
      const steps = 8 + Math.floor(r() * 10);
      for (let s = 0; s < steps; s++) {
        ang += (r() - 0.5) * 0.9;
        const nx = vx + Math.cos(ang) * (15 + r() * 11);
        const ny = vy + Math.sin(ang) * (15 + r() * 11);
        ctx.lineTo(nx, ny);
        if (s > 2 && s % 3 === 0) {
          ctx.stroke();
          ctx.beginPath();
          ctx.lineWidth = baseW * 0.52;
          const bAng = ang + (r() < 0.5 ? 0.65 : -0.65);
          ctx.moveTo(nx, ny);
          ctx.lineTo(nx + Math.cos(bAng) * 16, ny + Math.sin(bAng) * 16);
          ctx.lineTo(nx + Math.cos(bAng + 0.3) * 28, ny + Math.sin(bAng + 0.3) * 28);
          ctx.stroke();
          ctx.lineWidth = baseW;
          ctx.beginPath();
          ctx.moveTo(nx, ny);
        }
        vx = nx;
        vy = ny;
      }
      ctx.stroke();
    }

    for (let i = 0; i < 190; i++) {
      const cx = 60 + r() * (W - 120);
      const cy = 130 + r() * (H - 180);
      const rad = 2.2 + r() * 6.3;
      ctx.fillStyle = i % 3 === 0 ? 'rgba(255, 228, 210, 0.11)' : 'rgba(12, 4, 8, 0.18)';
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fill();
      if (i % 5 === 0 && rad > 4.5) {
        ctx.strokeStyle = 'rgba(255, 218, 195, 0.14)';
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }
    }

    ctx.strokeStyle = theme.membraneEdge;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 2.2;
    for (const pt of topEdgePoints) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y + 1, 3.5, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
    }
    ctx.restore();
  }

  isSolid(x, y) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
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

    let pixelsRemoved = 0;
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      const dy2 = dy * dy;
      const row = y * W;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        if (dx * dx + dy2 <= r2) {
          if (this.mask[row + x] === 1) {
            this.mask[row + x] = 0;
            pixelsRemoved++;
          }
        }
      }
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';
    const scorchGrad = ctx.createRadialGradient(cx, cy, radius * 0.74, cx, cy, radius + 13);
    scorchGrad.addColorStop(0, theme.scorchInner);
    scorchGrad.addColorStop(0.35, theme.scorchOuter);
    scorchGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = scorchGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 13, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    return pixelsRemoved;
  }

  buildGirder(cx, cy, angle, length, thickness, theme) {
    const W = this.width;
    const H = this.height;
    const halfL = length * 0.5;
    const halfT = thickness * 0.5;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const bound = Math.ceil(Math.hypot(halfL, halfT) + 4);
    const x0 = clamp(Math.floor(cx - bound), 0, W - 1);
    const x1 = clamp(Math.ceil(cx + bound), 0, W - 1);
    const y0 = clamp(Math.floor(cy - bound), 0, H - 1);
    const y1 = clamp(Math.ceil(cy + bound), 0, H - 1);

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
    grad.addColorStop(0, '#99f6e4');
    grad.addColorStop(0.25, '#2dd4bf');
    grad.addColorStop(0.65, '#0f766e');
    grad.addColorStop(1, '#115e59');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(-halfL, -halfT, length, thickness, 6);
    ctx.fill();
    ctx.strokeStyle = theme?.membraneEdge || '#ecfeff';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Organic myelin sheath rings along the bridge
    ctx.strokeStyle = 'rgba(236, 254, 255, 0.42)';
    ctx.lineWidth = 1.6;
    for (let rx = -halfL + 22; rx < halfL - 12; rx += 26) {
      ctx.beginPath();
      ctx.moveTo(rx, -halfT + 2);
      ctx.lineTo(rx, halfT - 2);
      ctx.stroke();
    }
    ctx.restore();
    return added;
  }

  getSurfaceNormal(x, y) {
    let nx = 0;
    let ny = 0;
    const rad = 5;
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
    if (len < 0.001) return { x: 0, y: -1 };
    return { x: nx / len, y: ny / len };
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
