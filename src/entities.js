// ============================================================================
// NEUROMORPHIA: SYNAPSE WARS — Sleek Neurons, Running Sheep, New Weapons & FX
// ============================================================================

class Neuron {
  constructor({ id, name, teamIndex, team, x, y, hp, isTargetDummy = false, role = null }) {
    this.id = id;
    this.name = name;
    this.teamIndex = teamIndex;
    this.team = team;
    this.side = team.side || `team_${teamIndex}`;
    this.x = x;
    this.y = y;
    this.vx = 0;
    this.vy = 0;
    this.radius = 14;
    this.hp = hp;
    this.maxHp = hp;
    this.alive = true;
    this.dying = false;
    this.deathTimer = 0;
    this.isTargetDummy = isTargetDummy;
    this.role = role || NEURON_ROLES[Math.floor(nextRand() * NEURON_ROLES.length)];
    this.facing = isTargetDummy ? -1 : 1;
    this.aimAngle = this.facing === 1 ? -0.42 : Math.PI + 0.42;
    this.grounded = false;
    this.skidding = false;
    this.skidDustAcc = 0;
    this.tumbling = false;
    this.tumbleAngle = 0;
    this.tumbleSpin = 0;
    this.fallPeakY = y;
    this.inWater = false;
    this.portalCooldown = 0;

    // Squash & stretch spring physics
    this.squashX = 1;
    this.squashY = 1;
    this.isWalking = false;
    this.stepSoundAcc = 0;
    this.batSwingTimer = 0;

    // Worms-style Living Idle Behavior Machine
    this.idleAction = 'none'; // none | thinking | nibbling | looking | stretch | dozing
    this.idleTimer = randRange(2.2, 5.5);
    this.idleDuration = 0;
    this.idlePhase = 0;
    this.nibbleCrumbAcc = 0;
    this.dangerPanic = false;

    // Smooth modern animation state
    this.walkPhase = nextRand() * Math.PI * 2;
    this.breathPhase = nextRand() * Math.PI * 2;
    this.blinkTimer = randRange(1.5, 4.5);
    this.blinkDur = 0;
    this.hurtFlash = 0;
    this.emotion = 'normal';
    this.speech = null;

    // 3 sleek flowing crown/back ribbon filaments (replaces spidery legs!)
    this.filaments = [
      { angle: -Math.PI * 0.56, len: 21, phase: randRange(0, Math.PI * 2), speed: 2.3, width: 3.6 },
      { angle: -Math.PI * 0.78, len: 18, phase: randRange(0, Math.PI * 2), speed: 2.7, width: 3.0 },
      { angle: -Math.PI * 0.34, len: 15, phase: randRange(0, Math.PI * 2), speed: 3.1, width: 2.6 },
    ];

    // Orbiting micro-synapse sparks inside the glass soma
    this.organelles = Array.from({ length: 4 }, () => ({
      ang: randRange(0, Math.PI * 2),
      dist: randRange(4, 8.2),
      r: randRange(1.1, 2.0),
      spd: randRange(0.8, 1.8),
    }));

    // Fluid tapered myelinated energy-axon tail
    this.tail = Array.from({ length: 6 }, (_, i) => ({
      x: x - this.facing * (i + 1) * 4.5,
      y: y + i * 1.5,
    }));

    this.rope = {
      active: false,
      ax: 0,
      ay: 0,
      length: 0,
      maxLength: 420,
    };
  }

  say(text, duration = 2.4) {
    this.speech = { text, timer: duration, maxTimer: duration };
  }

  setAimDirection(dx, dy) {
    if (Math.abs(dx) > 0.01) {
      this.facing = dx >= 0 ? 1 : -1;
    }
    this.aimAngle = Math.atan2(dy, dx);
  }

  isSettled() {
    if (!this.alive) return true;
    if (this.dying) return false;
    if (this.rope.active) return false;
    if (this.skidding) return false;
    return this.grounded && !this.tumbling && Math.hypot(this.vx, this.vy) < 18;
  }

  applyImpulse(ix, iy, triggerTumble = true) {
    this.vx += ix;
    this.vy += iy;
    this.grounded = false;
    this.skidding = false;
    this.idleAction = 'none';
    this.squashX = 0.82;
    this.squashY = 1.24;
    if (triggerTumble && Math.hypot(ix, iy) > 85) {
      this.tumbling = true;
      this.tumbleSpin = (ix >= 0 ? 1 : -1) * clamp(Math.hypot(ix, iy) * 0.025, 4, 15);
      this.fallPeakY = this.y;
    }
  }

  damage(amount, game, attacker = null) {
    if (!this.alive || this.dying) return;
    const armorMult = !this.isTargetDummy && this.role && this.role.id === 'glial' ? 0.82 : 1.0;
    const dmg = Math.max(1, Math.round(amount * armorMult));
    this.hp = Math.max(0, this.hp - dmg);
    this.hurtFlash = 0.45;
    this.emotion = 'hurt';
    this.idleAction = 'none';
    this.squashX = 1.28;
    this.squashY = 0.76;
    const tag = armorMult < 1 ? `-${dmg} 🛡️` : `-${dmg}`;
    game.particles.spawnDamageText(this.x, this.y - 30, tag, '#ff786e');

    if (attacker && this.side !== attacker.side) {
      game.recordTurnDamage(dmg, attacker);
    }

    if (this.isTargetDummy) {
      game.onTrainingTargetHit(this, dmg);
    }

    if (this.hp <= 0) {
      this.hp = 0;
      this.dying = true;
      this.deathTimer = this.isTargetDummy ? 0.45 : 1.05;
      this.rope.active = false;
      if (attacker && this.side !== attacker.side) {
        game.recordTurnKill(attacker);
      }
      this.say(
        this.isTargetDummy
          ? '🎯 Мишень поражена!'
          : LAST_WORDS[Math.floor(Math.random() * LAST_WORDS.length)],
        2.0
      );
    }
  }

  heal(amount, game) {
    if (!this.alive || this.dying) return;
    const healed = Math.min(this.maxHp - this.hp, Math.round(amount));
    if (healed <= 0) return;
    this.hp += healed;
    this.emotion = 'happy';
    game.particles.spawnDamageText(this.x, this.y - 30, `+${healed} HP`, '#4ade80');
  }

  update(dt, game, input = null) {
    this.breathPhase += dt * 3.0;
    if (this.hurtFlash > 0) this.hurtFlash = Math.max(0, this.hurtFlash - dt);
    if (this.portalCooldown > 0) this.portalCooldown = Math.max(0, this.portalCooldown - dt);
    if (this.batSwingTimer > 0) this.batSwingTimer = Math.max(0, this.batSwingTimer - dt);

    this.squashX = lerp(this.squashX, 1, 1 - Math.exp(-dt * 14));
    this.squashY = lerp(this.squashY, 1, 1 - Math.exp(-dt * 14));

    if (this.speech) {
      this.speech.timer -= dt;
      if (this.speech.timer <= 0) this.speech = null;
    }

    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0) {
      this.blinkDur = 0.13;
      this.blinkTimer = randRange(2.2, 5.2);
    }
    if (this.blinkDur > 0) this.blinkDur = Math.max(0, this.blinkDur - dt);

    if (this.dying) {
      this.deathTimer -= dt;
      this.vx *= 0.92;
      if (this.deathTimer <= 0) {
        this.alive = false;
        this.dying = false;
        if (this.isTargetDummy) game.onTrainingTargetDestroyed(this);
        else game.spawnGravestone(this);
        game.explode(this.x, this.y, 34, 18, 260, null, {
          isDeathBlast: true,
          color: this.team.color,
        });
      }
      return;
    }

    if (!this.alive) return;

    const terrain = game.terrain;
    const gravity = game.getGravity();

    this._updateTail(dt);

    // Reactive danger panic (incoming projectile, sheep, or ticking mine nearby!)
    this.dangerPanic = false;
    for (const p of game.projectiles) {
      if (p.alive && p.type !== 'flame' && Math.hypot(p.x - this.x, p.y - this.y) < 165) {
        this.dangerPanic = true;
        break;
      }
    }
    if (!this.dangerPanic && game.sheeps) {
      for (const sh of game.sheeps) {
        if (sh.alive && Math.hypot(sh.x - this.x, sh.y - this.y) < 150) {
          this.dangerPanic = true;
          break;
        }
      }
    }
    if (!this.dangerPanic) {
      for (const m of game.mines) {
        if (m.alive && m.triggered && Math.hypot(m.x - this.x, m.y - this.y) < 110) {
          this.dangerPanic = true;
          break;
        }
      }
    }

    if (this.hurtFlash > 0.05) this.emotion = 'hurt';
    else if (this.vy > 240 || this.tumbling || this.dangerPanic) this.emotion = 'panic';
    else if (input && input.charging) this.emotion = 'aiming';
    else this.emotion = 'normal';

    // --- WORMS-STYLE IDLE BEHAVIORS ---
    const isBusy =
      !this.grounded ||
      this.tumbling ||
      this.rope.active ||
      this.dangerPanic ||
      (input && (input.left || input.right || input.up || input.down || input.charging));

    if (isBusy) {
      this.idleAction = 'none';
      this.idleTimer = randRange(2.5, 5.2);
    } else {
      this.idleTimer -= dt;
      this.idlePhase += dt;
      if (this.idleAction === 'none' && this.idleTimer <= 0) {
        const isCurrent = game.getActiveNeuron() === this;
        const pool = isCurrent
          ? ['thinking', 'looking', 'stretch', 'nibbling']
          : ['thinking', 'nibbling', 'looking', 'stretch', 'dozing'];
        this.idleAction = pool[Math.floor(nextRand() * pool.length)];
        this.idleDuration = randRange(2.4, 4.4);
        this.idlePhase = 0;
        this.nibbleCrumbAcc = 0;
        if (this.idleAction === 'stretch') {
          this.squashX = 0.86;
          this.squashY = 1.2;
          game.particles.spawnBurst(this.x, this.y, this.team.glow, 6, game.settings.particlesMult);
        }
      } else if (this.idleAction !== 'none') {
        this.idleDuration -= dt;
        if (this.idleAction === 'nibbling') {
          this.nibbleCrumbAcc += dt;
          if (this.nibbleCrumbAcc >= 0.28) {
            this.nibbleCrumbAcc = 0;
            game.particles.spawnSpark(
              this.x + this.facing * 10,
              this.y + 9,
              this.facing * randRange(12, 34),
              -randRange(28, 56),
              game.theme.tissueOuter,
              2.2,
              0.42
            );
          }
        }
        if (this.idleDuration <= 0) {
          this.idleAction = 'none';
          this.idleTimer = randRange(3.2, 6.8);
        }
      }
    }

    // --- AXON GRAPPLE ROPE (Sub-stepped pendulum + zero ceiling sticking!) ---
    if (this.rope.active) {
      this.grounded = false;
      this.tumbling = false;
      this.isWalking = false;

      if (!terrain.isSolid(this.rope.ax, this.rope.ay)) {
        this.rope.active = false;
      } else {
        const dx0 = this.x - this.rope.ax;
        const dy0 = this.y - this.rope.ay;
        const d0 = Math.hypot(dx0, dy0) || 1;
        const ux0 = dx0 / d0;
        const uy0 = dy0 / d0;
        // Tangent vector perpendicular to the rope for responsive Worms swinging
        const tx0 = -uy0;
        const ty0 = ux0;

        if (input) {
          if (input.left) {
            // Apply both horizontal and tangential swing force (whichever swings smoother)
            this.vx -= 280 * dt;
            const sign = tx0 < 0 ? 1 : -1;
            this.vx += tx0 * sign * 240 * dt;
            this.vy += ty0 * sign * 180 * dt;
            this.facing = -1;
          }
          if (input.right) {
            this.vx += 280 * dt;
            const sign = tx0 > 0 ? 1 : -1;
            this.vx += tx0 * sign * 240 * dt;
            this.vy += ty0 * sign * 180 * dt;
            this.facing = 1;
          }
          if (input.up) {
            // Only reel shorter if moving slightly toward the anchor won't jam into ceiling/wall
            const probeX = this.x - ux0 * 4;
            const probeY = this.y - uy0 * 4;
            if (!this._collidesTerrain(terrain, probeX, probeY)) {
              this.rope.length = Math.max(30, this.rope.length - 205 * dt);
            }
          }
          if (input.down) {
            this.rope.length = Math.min(this.rope.maxLength, this.rope.length + 205 * dt);
          }
        }

        this.vy += gravity * dt;
        const drag = Math.pow(0.86, dt);
        this.vx *= drag;
        this.vy *= drag;
        const spdCap = 520;
        const curSpd = Math.hypot(this.vx, this.vy);
        if (curSpd > spdCap) {
          this.vx = (this.vx / curSpd) * spdCap;
          this.vy = (this.vy / curSpd) * spdCap;
        }

        const substeps = Math.max(1, Math.ceil((Math.hypot(this.vx, this.vy) * dt) / 3));
        const sdt = dt / substeps;

        for (let s = 0; s < substeps; s++) {
          let nx = this.x + this.vx * sdt;
          let ny = this.y + this.vy * sdt;

          // Taut rope constraint
          const dx = nx - this.rope.ax;
          const dy = ny - this.rope.ay;
          const d = Math.hypot(dx, dy);
          if (d > this.rope.length && d > 0.001) {
            const ux = dx / d;
            const uy = dy / d;
            nx = this.rope.ax + ux * this.rope.length;
            ny = this.rope.ay + uy * this.rope.length;
            const radial = this.vx * ux + this.vy * uy;
            if (radial > 0) {
              this.vx -= radial * ux;
              this.vy -= radial * uy;
            }
          }

          if (this._collidesTerrain(terrain, nx, ny)) {
            const n = this._getCollisionNormal(terrain, nx, ny, this.vx, this.vy);
            const dot = this.vx * n.x + this.vy * n.y;
            if (dot < 0) {
              // Slide cleanly along ceiling/wall tangent instead of sticking!
              this.vx -= 1.2 * dot * n.x;
              this.vy -= 1.2 * dot * n.y;
              this.vx *= 0.88;
              this.vy *= 0.88;
            }
            // Gently step out along outward empty-air normal
            const pushX = this.x + n.x * 1.5;
            const pushY = this.y + n.y * 1.5;
            if (!this._collidesTerrain(terrain, pushX, pushY)) {
              this.x = clamp(pushX, 22, WORLD_WIDTH - 22);
              this.y = clamp(pushY, 20, WORLD_HEIGHT + 60);
            } else {
              this._resolveOverlap(terrain);
            }
            // Ensure rope length doesn't force the neuron back inside the ceiling
            const postD = Math.hypot(this.x - this.rope.ax, this.y - this.rope.ay);
            if (postD > this.rope.length) {
              this.rope.length = Math.min(this.rope.maxLength, postD + 1);
            }
          } else {
            this.x = clamp(nx, 22, WORLD_WIDTH - 22);
            this.y = clamp(ny, 20, WORLD_HEIGHT + 60);
          }
        }

        if (this._collidesTerrain(terrain, this.x, this.y)) {
          this._resolveOverlap(terrain);
        }
        this._checkPortals(game);
        this._checkWater(game);
        return;
      }
    }

    // Grounded standing/walking neurons only resolve overlap if their narrow torso core is actually embedded
    // (prevents wide air-circle corners from shoving neurons backwards off gentle slopes!)
    if (this.grounded && !this.tumbling && !this.skidding) {
      if (this._collidesWalkCapsule(terrain, this.x, this.y, this.facing)) {
        this._resolveOverlap(terrain);
      }
    } else if (this._collidesTerrain(terrain, this.x, this.y)) {
      this._resolveOverlap(terrain);
    }

    // --- SMOOTH WORMS-STYLE WALKING & OBSTACLE/SLOPE CLIMBING ---
    this.isWalking = false;
    if (input && this.grounded && !this.tumbling && !this.skidding) {
      const moveDir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      if (moveDir !== 0) {
        if (this.facing !== moveDir) {
          this.facing = moveDir;
          const relY = Math.sin(this.aimAngle);
          const relX = Math.abs(Math.cos(this.aimAngle)) * this.facing;
          this.aimAngle = Math.atan2(relY, relX);
        }

        const roleSpeedMult = !this.isTargetDummy && this.role && this.role.id === 'motor' ? 1.2 : 1.0;
        const walkSpeed = 136 * roleSpeedMult;
        const totalMove = moveDir * walkSpeed * dt;
        const microSteps = Math.max(1, Math.ceil(Math.abs(totalMove) / 1.5));
        const dxStep = totalMove / microSteps;

        let movedAny = false;
        let climbSum = 0;
        for (let m = 0; m < microSteps; m++) {
          const targetX = clamp(this.x + dxStep, 22, WORLD_WIDTH - 22);
          let climbed = false;
          // Smoothly climb obstacles, crater rims and steep cortical ridges up to 18px!
          for (let climb = 0; climb <= 18; climb++) {
            const testY = this.y - climb;
            if (
              !this._collidesWalkCapsule(terrain, targetX, testY, moveDir) &&
              !terrain.isSolid(targetX, testY + this.radius - 3)
            ) {
              this.x = targetX;
              this.y = testY;
              climbSum += climb;
              climbed = true;
              movedAny = true;
              break;
            }
          }
          // Micro-duck tolerance (1-3px) so a tiny overhead pixel never traps a walking neuron
          if (!climbed) {
            for (let duck = 1; duck <= 3; duck++) {
              const testY = this.y + duck;
              if (!this._collidesWalkCapsule(terrain, targetX, testY, moveDir)) {
                this.x = targetX;
                this.y = testY;
                climbed = true;
                movedAny = true;
                break;
              }
            }
          }
          if (!climbed) break;

          // Step smoothly down slopes up to 16px before detaching into air
          let dropped = 0;
          while (dropped < 16 && !this._hasFooting(terrain, this.x, this.y + 1)) {
            this.y += 1;
            dropped++;
          }
          if (dropped >= 16 && !this._hasFooting(terrain, this.x, this.y + 1)) {
            this.grounded = false;
            this.vx = moveDir * 52;
            this.fallPeakY = this.y;
            break;
          }
          // Slight natural pace adjustment on steep climbs
          if (climbSum >= 6) break;
        }

        if (movedAny) {
          this.isWalking = true;
          this.walkPhase += dt * 13.5;
          this.stepSoundAcc += dt;
          if (this.stepSoundAcc >= 0.24) {
            this.stepSoundAcc = 0;
            game.audio.playFootstep();
            if (nextRand() < 0.75 * game.settings.particlesMult) {
              game.particles.spawnSpark(
                this.x - moveDir * 5,
                this.y + this.radius - 1,
                -moveDir * randRange(15, 40),
                -randRange(18, 42),
                this.team.glow,
                1.8,
                0.28
              );
            }
          }
          game.onPlayerMoved(this);
        }
      }
    }

    // --- WORMS-STYLE SKIDDING / SLIDING ALONG SLOPES ---
    if (this.skidding && this.grounded) {
      const slopeNorm = terrain.getSurfaceNormal(this.x, this.y + this.radius - 1);
      // Gravity pulls skidding neuron down steeper slopes!
      this.vx += slopeNorm.x * gravity * 0.48 * dt;
      this.vx *= Math.pow(0.24, dt);
      const slideMove = this.vx * dt;
      const steps = Math.max(1, Math.ceil(Math.abs(slideMove) / 2));
      const sx = slideMove / steps;
      const sDir = sx >= 0 ? 1 : -1;
      for (let i = 0; i < steps; i++) {
        const tx = clamp(this.x + sx, 22, WORLD_WIDTH - 22);
        let stepped = false;
        for (let climb = 0; climb <= 12; climb++) {
          if (!this._collidesWalkCapsule(terrain, tx, this.y - climb, sDir)) {
            this.x = tx;
            this.y -= climb;
            stepped = true;
            break;
          }
        }
        if (!stepped) {
          this.vx = -this.vx * 0.35;
          break;
        }
        let dropped = 0;
        while (dropped < 14 && !this._hasFooting(terrain, this.x, this.y + 1)) {
          this.y += 1;
          dropped++;
        }
        if (dropped >= 14 && !this._hasFooting(terrain, this.x, this.y + 1)) {
          this.grounded = false;
          this.skidding = false;
          this.tumbling = Math.abs(this.vx) > 95;
          if (this.tumbling) this.tumbleSpin = sDir * clamp(Math.abs(this.vx) * 0.04, 4, 12);
          this.fallPeakY = this.y;
          break;
        }
      }
      this.skidDustAcc += dt;
      if (this.skidDustAcc >= 0.065 && Math.abs(this.vx) > 36) {
        this.skidDustAcc = 0;
        game.particles.spawnSpark(
          this.x - sDir * 4,
          this.y + this.radius - 2,
          -this.vx * 0.25 + randRange(-25, 25),
          -randRange(22, 60),
          game.theme.tissueOuter,
          2.3,
          0.35
        );
      }
      if (this.grounded && Math.abs(this.vx) < 26 && Math.abs(slopeNorm.x) < 0.45) {
        this.vx = 0;
        this.skidding = false;
      }
      this._checkPortals(game);
      this._checkWater(game);
      return;
    }

    // --- GRAVITY & AIR PHYSICS ---
    if (!this.grounded) {
      this.vy += gravity * dt;
      if (this.y < this.fallPeakY) this.fallPeakY = this.y;
    } else if (!this.isWalking) {
      this.vx *= Math.pow(0.015, dt);
      if (Math.abs(this.vx) < 4) this.vx = 0;
      if (!this._hasFooting(terrain, this.x, this.y + 2)) {
        this.grounded = false;
        this.fallPeakY = this.y;
      }
    }

    if (!this.grounded || Math.abs(this.vx) > 4 || Math.abs(this.vy) > 4) {
      const speed = Math.hypot(this.vx, this.vy);
      const substeps = Math.max(1, Math.ceil((speed * dt) / 3.5));
      const sdt = dt / substeps;
      const fallDmgOn = Boolean(game._activeSetting ? game._activeSetting('fallDamage') : game.settings.fallDamage);

      for (let s = 0; s < substeps; s++) {
        const nextX = clamp(this.x + this.vx * sdt, 20, WORLD_WIDTH - 20);
        const nextY = this.y + this.vy * sdt;

        if (!this._collidesTerrain(terrain, nextX, nextY)) {
          this.x = nextX;
          this.y = nextY;
          if (this.vy > 12) this.grounded = false;
        } else {
          const normal = this._getCollisionNormal(terrain, nextX, nextY, this.vx, this.vy);
          const impactSpeed = -(this.vx * normal.x + this.vy * normal.y);

          if (this.tumbling && impactSpeed > 130) {
            const bounce = 0.36;
            this.vx += (1 + bounce) * impactSpeed * normal.x;
            this.vy += (1 + bounce) * impactSpeed * normal.y;
            this.vx *= 0.76;
            this.tumbleSpin *= -0.55;
            this.squashX = 1.24;
            this.squashY = 0.78;
            game.audio.playBounce(clamp(impactSpeed / 360, 0.2, 1));
            if (fallDmgOn && impactSpeed > 330) {
              const fd = Math.floor((impactSpeed - 310) * 0.085);
              if (fd > 2) this.damage(fd, game);
            }
          } else if (
            (normal.y < -0.22 && this.vy >= 0) ||
            (speed < 55 && this._hasFooting(terrain, this.x, this.y + 3))
          ) {
            if (this.vy > 90) {
              this.squashX = 1.22;
              this.squashY = 0.8;
              game.audio.playBounce(clamp(this.vy / 450, 0.12, 0.55));
            }
            if (fallDmgOn && this.vy > 365) {
              const fd = Math.floor((this.vy - 345) * 0.08);
              if (fd > 2) this.damage(fd, game);
            }
            // Project landing momentum along slope tangent so fast landings skid/slide!
            const tangentX = -normal.y;
            const slideVx = this.vx * 0.78 + normal.x * Math.max(0, this.vy) * 0.22;
            this.vy = 0;
            this.grounded = true;
            this.tumbling = false;
            this.tumbleAngle = 0;
            this.fallPeakY = this.y;
            if (Math.abs(slideVx) > 62 && Math.abs(tangentX) > 0.3) {
              this.vx = clamp(slideVx, -340, 340);
              this.skidding = true;
              this.facing = this.vx >= 0 ? 1 : -1;
            } else {
              this.vx = Math.abs(slideVx * 0.35) < 16 ? 0 : slideVx * 0.35;
              this.skidding = false;
            }
          } else {
            if (impactSpeed > 0) {
              this.vx += 1.05 * impactSpeed * normal.x;
              this.vy += 1.05 * impactSpeed * normal.y;
              this.vx *= 0.48;
              this.vy *= 0.55;
            }
            if (Math.hypot(this.vx, this.vy) < 28 && this._hasFooting(terrain, this.x, this.y + 4)) {
              this.vx = 0;
              this.vy = 0;
              this.grounded = true;
              this.tumbling = false;
              this.skidding = false;
              this.tumbleAngle = 0;
            }
          }
          break;
        }
      }
    }

    if (this.tumbling) {
      this.tumbleAngle += this.tumbleSpin * dt;
      if (this.grounded && Math.hypot(this.vx, this.vy) < 40) {
        this.tumbling = false;
        this.tumbleAngle = 0;
      }
    } else if (this.tumbleAngle !== 0) {
      this.tumbleAngle *= 0.82;
      if (Math.abs(this.tumbleAngle) < 0.05) this.tumbleAngle = 0;
    }

    this._checkPortals(game);
    this._checkWater(game);
  }

  _getCollisionNormal(terrain, cx, cy, fallbackVx = 0, fallbackVy = 0) {
    let nx = 0;
    let ny = 0;
    const sampleR = this.radius + 3;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const sx = cx + Math.cos(a) * sampleR;
      const sy = cy + Math.sin(a) * sampleR;
      if (!terrain.isSolid(sx, sy)) {
        nx += Math.cos(a);
        ny += Math.sin(a);
      }
    }
    const len = Math.hypot(nx, ny);
    if (len >= 0.05) return { x: nx / len, y: ny / len };
    // Fallback to opposite of incoming velocity if embedded deeply
    const vLen = Math.hypot(fallbackVx, fallbackVy);
    if (vLen > 0.1) return { x: -fallbackVx / vLen, y: -fallbackVy / vLen };
    return terrain.getSurfaceNormal(cx, cy);
  }

  _resolveOverlap(terrain) {
    if (!this._collidesTerrain(terrain, this.x, this.y)) return false;
    // Prefer escaping toward open air direction computed from ring sample
    const n = this._getCollisionNormal(terrain, this.x, this.y, 0, 1);
    const baseAng = Math.atan2(n.y, n.x);
    for (const r of [2, 4, 6, 9, 13, 18, 24]) {
      // Check preferred open-air angle first, then fan out across 16 angles
      const testAngles = [baseAng];
      for (let i = 1; i <= 8; i++) {
        const off = (i / 8) * Math.PI;
        testAngles.push(baseAng + off);
        if (i < 8) testAngles.push(baseAng - off);
      }
      for (const a of testAngles) {
        const tx = clamp(this.x + Math.cos(a) * r, 22, WORLD_WIDTH - 22);
        const ty = clamp(this.y + Math.sin(a) * r, 20, WORLD_HEIGHT + 40);
        if (!this._collidesTerrain(terrain, tx, ty)) {
          this.x = tx;
          this.y = ty;
          return true;
        }
      }
    }
    return false;
  }

  _checkPortals(game) {
    if (this.portalCooldown > 0 || !game.portals || game.portals.length < 2) return;
    if (this.grounded && Math.hypot(this.vx, this.vy) < 25) return;
    for (const p of game.portals) {
      if (!p.partner) continue;
      if (Math.hypot(this.x - p.x, this.y - p.y) < p.radius + 6) {
        const dest = p.partner;
        if (game.terrain.isSolid(dest.x, dest.y)) continue;
        this.portalCooldown = 1.0;
        this.rope.active = false;
        game.particles.spawnBurst(p.x, p.y, p.color, 18);
        this.x = dest.x;
        this.y = dest.y;
        this._resolveOverlap(game.terrain);
        this.vy = Math.min(this.vy, -80);
        for (const seg of this.tail) {
          seg.x = this.x;
          seg.y = this.y;
        }
        game.audio.playPortal();
        game.particles.spawnBurst(dest.x, dest.y, dest.color, 22);
        game.particles.spawnCallout(dest.x, dest.y - 34, '🌀 ПОРТАЛ!', dest.color);
        break;
      }
    }
  }

  _updateTail(dt) {
    let px = this.x - this.facing * 8;
    let py = this.y + 4;
    const segLen = 4.6;
    for (let i = 0; i < this.tail.length; i++) {
      const seg = this.tail[i];
      seg.y += 14 * dt;
      const dx = seg.x - px;
      const dy = seg.y - py;
      const d = Math.hypot(dx, dy) || 0.001;
      seg.x = px + (dx / d) * segLen;
      seg.y = py + (dy / d) * segLen;
      px = seg.x;
      py = seg.y;
    }
  }

  _hasFooting(terrain, cx, cy) {
    const r = this.radius - 2;
    return (
      terrain.isSolid(cx, cy + r) ||
      terrain.isSolid(cx - 5, cy + r) ||
      terrain.isSolid(cx + 5, cy + r)
    );
  }

  _collidesWalkCapsule(terrain, cx, cy, moveDir = 1) {
    // Slim torso capsule: leaves ankle zone (cy + 8 .. cy + 12) free so gentle slopes & crater rims never snag!
    const frontX = cx + moveDir * 5.5;
    const backX = cx - moveDir * 4.0;
    return (
      terrain.isSolid(cx, cy) ||
      terrain.isSolid(cx, cy - 8.5) ||
      terrain.isSolid(frontX, cy - 2) ||
      terrain.isSolid(frontX, cy - 7.5) ||
      terrain.isSolid(frontX, cy + 5.5) ||
      terrain.isSolid(backX, cy - 3)
    );
  }

  _collidesTerrain(terrain, cx, cy) {
    const r = this.radius - 3;
    return (
      terrain.isSolid(cx, cy + r) ||
      terrain.isSolid(cx, cy - r) ||
      terrain.isSolid(cx + r, cy) ||
      terrain.isSolid(cx - r, cy) ||
      terrain.isSolid(cx + r * 0.7, cy + r * 0.7) ||
      terrain.isSolid(cx - r * 0.7, cy + r * 0.7) ||
      terrain.isSolid(cx + r * 0.7, cy - r * 0.7) ||
      terrain.isSolid(cx - r * 0.7, cy - r * 0.7)
    );
  }

  _checkWater(game) {
    if (this.y > game.waterLevel + 4 && this.alive) {
      this.alive = false;
      this.dying = false;
      this.inWater = true;
      this.skidding = false;
      this.rope.active = false;
      this.hp = 0;
      game.audio.playSplash();
      game.particles.spawnWaterSplash(this.x, game.waterLevel, game.theme, 32);
      game.particles.rings.push({
        x: this.x,
        y: game.waterLevel,
        r: 6,
        maxR: 46,
        color: game.theme.waterFoam,
        life: 0.5,
        maxLife: 0.5,
      });
      game.particles.spawnCallout(this.x, game.waterLevel - 40, '💧 В ЛИКВОР!', '#38f2d8');
      if (this.isTargetDummy) game.onTrainingTargetDestroyed(this);
      else game.addKillFeed(`💧 ${this.name} (${this.team.name}) растворился в ликворе!`);
    }
  }
}

// ============================================================================
// Iconic Worms Running Sheep & Mad Herd Charger!
// ============================================================================
class RunningSheep {
  constructor(x, y, dir, owner, weapon, overdrive = false, variant = 'sheep') {
    this.x = x;
    this.y = y;
    this.dir = dir >= 0 ? 1 : -1;
    this.variant = variant; // 'sheep' | 'charger' (mad_herd)
    this.runSpeed = variant === 'charger' ? 245 : 195;
    this.vx = this.dir * this.runSpeed;
    this.vy = -120;
    this.owner = owner;
    this.weapon = weapon;
    this.overdrive = overdrive;
    this.alive = true;
    this.fuse = variant === 'charger' ? 4.4 : 6.0;
    this.hopTimer = 0.22;
    this.phase = 0;
    this.grounded = false;
    this.radius = 12;
  }

  update(dt, game) {
    if (!this.alive) return;
    this.fuse -= dt;
    this.phase += dt * (this.variant === 'charger' ? 20 : 16);
    this.hopTimer -= dt;

    if (this.fuse <= 0) {
      this.detonate(game);
      return;
    }

    const t = game.terrain;
    this.vy += game.getGravity() * dt;
    this.vx = this.dir * this.runSpeed;
    if (this.portalCooldown > 0) this.portalCooldown = Math.max(0, this.portalCooldown - dt);

    const substeps = Math.max(1, Math.ceil((Math.hypot(this.vx, this.vy) * dt) / 5));
    const sdt = dt / substeps;

    for (let s = 0; s < substeps; s++) {
      const nx = clamp(this.x + this.vx * sdt, 22, WORLD_WIDTH - 22);
      const ny = this.y + this.vy * sdt;

      // Bounce off world walls
      if (nx <= 24 || nx >= WORLD_WIDTH - 24) {
        this.dir *= -1;
        this.vx = this.dir * this.runSpeed;
      }

      // Ceiling collision bounce (cavern / fortress roofs)
      if (this.vy < 0 && t.isSolid(this.x, ny - 8)) {
        this.vy = Math.abs(this.vy) * 0.35;
        game.audio.playBounce(0.35);
      }

      // Climb gentle slopes or reverse cleanly at steep walls / thin girders
      let moved = false;
      for (let climb = 0; climb <= 16; climb++) {
        const testY = this.y - climb;
        if (!t.isSolid(nx, testY + 4) && !t.isSolid(nx, testY - 6)) {
          this.x = nx;
          if (this.vy >= 0 && t.isSolid(nx, testY + 9)) {
            this.y = testY;
            this.vy = 0;
            this.grounded = true;
          } else if (t.isSolid(nx, ny + 8) && this.vy >= 0) {
            this.y = Math.min(testY, ny);
            this.vy = 0;
            this.grounded = true;
          } else {
            this.y = Math.max(22, ny);
            this.grounded = false;
          }
          moved = true;
          break;
        }
      }

      if (!moved) {
        this.dir *= -1;
        this.vx = this.dir * this.runSpeed;
        this.vy = Math.min(this.vy, -155);
        game.audio.playBounce(0.5);
        break;
      }

      // Portal warping for Running Sheep!
      if ((this.portalCooldown || 0) <= 0 && game.portals && game.portals.length >= 2) {
        for (const p of game.portals) {
          if (!p.partner || t.isSolid(p.partner.x, p.partner.y)) continue;
          if (Math.hypot(this.x - p.x, this.y - p.y) < p.radius + 6) {
            this.x = p.partner.x;
            this.y = p.partner.y;
            this.portalCooldown = 0.9;
            game.audio.playPortal();
            game.particles.spawnBurst(p.partner.x, p.partner.y, p.partner.color, 14);
            break;
          }
        }
      }
    }

    // Cute signature sheep hop while running!
    if (this.grounded && this.hopTimer <= 0) {
      this.vy = -215;
      this.grounded = false;
      this.hopTimer = 0.42;
      game.audio.playFootstep();
    }

    if (this.y >= game.waterLevel) {
      this.alive = false;
      game.audio.playSplash();
      game.particles.spawnWaterSplash(this.x, game.waterLevel, game.theme, 18);
      return;
    }

    // Auto-detonate when colliding directly with an enemy!
    for (const n of game.neurons) {
      if (!n.alive || n.dying || n.side === this.owner?.side) continue;
      if (Math.hypot(n.x - this.x, n.y - this.y) < n.radius + this.radius + 3) {
        this.detonate(game);
        return;
      }
    }
  }

  detonate(game) {
    if (!this.alive) return;
    this.alive = false;
    const dmgMult = (this.overdrive ? 1.35 : 1.0) * game.activeBioEvent.dmgMult;
    game.explode(
      this.x,
      this.y,
      this.weapon.blastRadius * (this.overdrive ? 1.15 : 1),
      this.weapon.damage * dmgMult,
      this.weapon.knockback,
      this.owner,
      { color: this.overdrive ? '#fef08a' : this.weapon.color, overdrive: this.overdrive }
    );
  }
}

class SynapticPortal {
  constructor(x, y, label, color) {
    this.x = x;
    this.y = y;
    this.label = label;
    this.color = color;
    this.radius = 24;
    this.partner = null;
    this.phase = nextRand() * Math.PI * 2;
    this.flash = 0;
  }

  update(dt) {
    this.phase += dt * 3.4;
    if (this.flash > 0) this.flash = Math.max(0, this.flash - dt * 2.5);
  }
}

class Projectile {
  constructor({ type, x, y, vx, vy, owner, weapon, fuse = 3.0, overdrive = false, targetPos = null }) {
    this.type = type; // bazooka | homing | grenade | cluster | banana | subcluster | subbanana | flame | airstrike | supernova
    this.x = x;
    this.y = y;
    this.vx = vx;
    this.vy = vy;
    this.owner = owner;
    this.weapon = weapon;
    this.fuse = fuse;
    this.age = 0;
    this.alive = true;
    this.overdrive = overdrive;
    this.targetPos = targetPos;
    this.portalBoosted = false;
    this.portalCooldown = 0;
    this.radius =
      type === 'supernova'
        ? 9.5
        : type === 'banana'
          ? 8.0
          : type === 'subcluster' || type === 'subbanana'
            ? 5.0
            : type === 'flame'
              ? 4.6
              : 6.8;
    this.bounces = !!weapon.bounces || type === 'banana';
    this.bounciness = weapon.bounciness || (type === 'banana' ? 0.78 : 0.56);
    this.windAffected = !!weapon.windAffected && !overdrive;
    this.trail = [];
    this.spin = randRange(-6, 6);
    this.angle = Math.atan2(vy, vx);
    this.choirPlayed = false;
    this.restTimer = 0;
  }

  update(dt, game) {
    if (!this.alive) return;
    this.age += dt;
    if (this.portalCooldown > 0) this.portalCooldown = Math.max(0, this.portalCooldown - dt);

    // Homing Missile steering lock after brief initial launch arc!
    if (this.type === 'homing' && this.targetPos && this.age > 0.34) {
      const dx = this.targetPos.x - this.x;
      const dy = this.targetPos.y - this.y;
      const d = Math.hypot(dx, dy) || 1;
      const desiredSpeed = 590;
      const steer = 1 - Math.exp(-dt * 6.5);
      this.vx = lerp(this.vx, (dx / d) * desiredSpeed, steer);
      this.vy = lerp(this.vy, (dy / d) * desiredSpeed, steer);
      if (this.age > 6.5) {
        this.detonate(game);
        return;
      }
    } else {
      const gravity = game.getGravity() * (this.type === 'flame' ? 0.78 : 1.0);
      const wind = this.windAffected ? game.wind : 0;
      this.vx += wind * dt;
      this.vy += gravity * dt;
    }

    this.trail.push({ x: this.x, y: this.y, life: 1.0 });
    const maxTrail = this.type === 'flame' ? 9 : 26;
    if (this.trail.length > maxTrail) this.trail.shift();
    for (const t of this.trail) t.life -= dt * 3.2;

    if (nextRand() < (this.type === 'flame' ? 0.9 : 0.72) * game.settings.particlesMult) {
      game.particles.spawnSpark(
        this.x,
        this.y,
        -this.vx * 0.08 + randRange(-25, 25),
        -this.vy * 0.08 + randRange(-25, 25),
        this.portalBoosted ? '#fde047' : this.overdrive ? '#fef08a' : this.weapon.color,
        randRange(1.8, 3.8),
        this.type === 'flame' ? 0.28 : 0.38
      );
    }

    if (this.type === 'grenade' || this.type === 'cluster' || this.type === 'banana') {
      this.fuse -= dt;
      if (this.fuse <= 0) {
        this.detonate(game);
        return;
      }
    } else if (this.type === 'flame' && this.age > 1.85) {
      this.detonate(game);
      return;
    } else if (this.type === 'supernova') {
      const spd = Math.hypot(this.vx, this.vy);
      if (spd < 38 && this.age > 0.35) {
        this.restTimer += dt;
        if (!this.choirPlayed && this.restTimer > 0.25) {
          this.choirPlayed = true;
          game.audio.playChoir();
          game.particles.spawnCallout(this.x, this.y - 36, '✨ СВЕРХНОВАЯ! ✨', '#fef08a');
        }
        if (this.restTimer >= 1.45) {
          this.detonate(game);
          return;
        }
      }
      if (this.age > 8.5) {
        this.detonate(game);
        return;
      }
    }

    if (this.age > 11.0) {
      this.alive = false;
      return;
    }

    const speed = Math.hypot(this.vx, this.vy);
    const steps = Math.max(1, Math.ceil((speed * dt) / 3));
    const sdt = dt / steps;

    for (let i = 0; i < steps; i++) {
      const nx = this.x + this.vx * sdt;
      const ny = this.y + this.vy * sdt;

      if (nx < -80 || nx > WORLD_WIDTH + 80 || ny < -450) {
        this.alive = false;
        return;
      }

      if (ny >= game.waterLevel) {
        this.alive = false;
        if (this.type !== 'flame') {
          game.audio.playSplash();
          game.particles.spawnWaterSplash(nx, game.waterLevel, game.theme, 18);
        }
        return;
      }

      // Check Linked Synaptic Portals (A ⇄ B)
      if (this.portalCooldown <= 0 && this.type !== 'flame' && game.portals && game.portals.length >= 2) {
        let warped = false;
        for (const p of game.portals) {
          if (!p.partner) continue;
          if (Math.hypot(nx - p.x, ny - p.y) < p.radius + 4) {
            const dest = p.partner;
            p.flash = 1.0;
            dest.flash = 1.0;
            this.portalCooldown = 0.35;
            this.portalBoosted = true;
            this.trail = [];
            const dir = Math.atan2(this.vy, this.vx);
            this.x = dest.x + Math.cos(dir) * (dest.radius + 8);
            this.y = dest.y + Math.sin(dir) * (dest.radius + 8);
            game.recordTurnPortal();
            game.audio.playPortal();
            game.particles.spawnBurst(p.x, p.y, p.color, 18);
            game.particles.spawnBurst(dest.x, dest.y, dest.color, 22);
            game.particles.spawnCallout(dest.x, dest.y - 32, '🌀 ПОРТАЛЬНЫЙ УДАР +20%!', dest.color);
            if (this.owner) {
              const team = game.teams[this.owner.teamIndex];
              if (team) team.charge = Math.min(100, team.charge + 18);
            }
            warped = true;
            break;
          }
        }
        if (warped) break;
      }

      if (!this.bounces || this.type === 'subcluster' || this.type === 'subbanana') {
        for (const n of game.neurons) {
          if (!n.alive || n.dying) continue;
          if (n === this.owner && this.age < 0.18) continue;
          if (Math.hypot(nx - n.x, ny - n.y) < n.radius + this.radius) {
            this.x = nx;
            this.y = ny;
            this.detonate(game, true);
            return;
          }
        }
      }

      for (const node of game.synapseNodes) {
        if (!node.active) continue;
        if (Math.hypot(nx - node.x, ny - node.y) < node.radius + this.radius) {
          this.x = nx;
          this.y = ny;
          this.detonate(game, false);
          return;
        }
      }

      if (game.terrain.isSolid(nx, ny)) {
        if (this.bounces && this.type !== 'subcluster' && this.type !== 'subbanana') {
          const norm = game.terrain.getSurfaceNormal(nx, ny);
          const dot = this.vx * norm.x + this.vy * norm.y;
          if (dot < 0) {
            this.vx -= (1 + this.bounciness) * dot * norm.x;
            this.vy -= (1 + this.bounciness) * dot * norm.y;
            this.vx *= 0.88;
            this.vy *= 0.88;
            this.spin = (this.vx >= 0 ? 1 : -1) * clamp(Math.hypot(this.vx, this.vy) * 0.04, 1, 14);
            if (Math.abs(dot) > 45) game.audio.playBounce(clamp(Math.abs(dot) / 380, 0.25, 1));
          }
          this.x = nx + norm.x * 2.5;
          this.y = ny + norm.y * 2.5;
          break;
        } else {
          this.x = nx;
          this.y = ny;
          this.detonate(game, false);
          return;
        }
      }

      this.x = nx;
      this.y = ny;
    }

    this.angle = this.bounces ? this.angle + this.spin * dt : Math.atan2(this.vy, this.vx);
  }

  detonate(game, directHit = false) {
    if (!this.alive) return;
    this.alive = false;

    const sensoryBoost =
      directHit && this.owner && this.owner.role && this.owner.role.id === 'sensory' ? 1.2 : 1.0;
    const portalBoost = this.portalBoosted ? 1.2 : 1.0;
    const dmgMult = (this.overdrive ? 1.35 : 1.0) * game.activeBioEvent.dmgMult * portalBoost * sensoryBoost;
    const radMult = (this.overdrive ? 1.18 : 1.0) * (this.portalBoosted ? 1.12 : 1.0);

    if (this.type === 'cluster' || this.type === 'banana') {
      const isBanana = this.type === 'banana';
      game.explode(
        this.x,
        this.y,
        this.weapon.blastRadius * radMult,
        this.weapon.damage * dmgMult,
        this.weapon.knockback,
        this.owner,
        { color: this.weapon.color, overdrive: this.overdrive, directHit }
      );
      const count = this.weapon.subCount || (isBanana ? 6 : 5);
      for (let i = 0; i < count; i++) {
        const spread = -Math.PI * 0.85 + (i / (count - 1)) * Math.PI * 0.7 + randRange(-0.08, 0.08);
        const spd = isBanana ? randRange(260, 460) : randRange(230, 390);
        game.projectiles.push(
          new Projectile({
            type: isBanana ? 'subbanana' : 'subcluster',
            x: this.x + Math.cos(spread) * 10,
            y: this.y + Math.sin(spread) * 10 - 6,
            vx: Math.cos(spread) * spd,
            vy: Math.sin(spread) * spd - (isBanana ? 130 : 90),
            owner: this.owner,
            weapon: {
              ...this.weapon,
              bounces: false,
              damage: this.weapon.subDamage,
              blastRadius: this.weapon.subRadius,
              knockback: isBanana ? 430 : 310,
            },
            overdrive: this.overdrive,
          })
        );
      }
      return;
    }

    game.explode(
      this.x,
      this.y,
      this.weapon.blastRadius * radMult,
      this.weapon.damage * dmgMult,
      this.weapon.knockback,
      this.owner,
      {
        color: this.portalBoosted || this.overdrive ? '#fef08a' : this.weapon.color,
        overdrive: this.overdrive,
        directHit,
        isSupernova: this.type === 'supernova',
        quiet: this.type === 'flame',
      }
    );
  }
}

class BioMine {
  constructor(x, y, owner, isDynamite = false) {
    this.x = x;
    this.y = y;
    this.vx = 0;
    this.vy = 0;
    this.owner = owner;
    this.isDynamite = isDynamite;
    this.alive = true;
    this.armed = isDynamite;
    this.armTimer = isDynamite ? 0 : 2.0;
    this.triggered = isDynamite;
    this.fuse = isDynamite ? 5.0 : 1.35;
    this.pulse = 0;
    this.beepAcc = 0;
  }

  update(dt, game) {
    if (!this.alive) return;
    this.pulse += dt * (this.triggered ? 18 : 4);

    const onGround = game.terrain.isSolid(this.x, this.y + 7);
    const speed = Math.hypot(this.vx, this.vy);
    if (!onGround || speed > 28 || this.vy < -5) {
      this.vy += game.getGravity() * dt;
      const moveSpd = Math.hypot(this.vx, this.vy);
      const steps = Math.max(1, Math.ceil((moveSpd * dt) / 3));
      const sdt = dt / steps;
      for (let i = 0; i < steps; i++) {
        const nx = clamp(this.x + this.vx * sdt, 16, WORLD_WIDTH - 16);
        const ny = this.y + this.vy * sdt;
        if (ny >= game.waterLevel) {
          this.alive = false;
          game.particles.spawnWaterSplash(nx, game.waterLevel, game.theme, 10);
          return;
        }
        if (game.terrain.isSolid(nx, ny + 6)) {
          const norm = game.terrain.getSurfaceNormal(nx, ny + 6);
          const dot = this.vx * norm.x + this.vy * norm.y;
          if (dot < 0) {
            if (Math.abs(dot) > 40) {
              game.audio.playBounce(clamp(Math.abs(dot) / 360, 0.2, 0.9));
            }
            this.vx -= 1.42 * dot * norm.x;
            this.vy -= 1.42 * dot * norm.y;
            this.vx *= 0.84;
            this.vy *= 0.84;
          }
          this.x = clamp(nx + norm.x * 2.0, 16, WORLD_WIDTH - 16);
          this.y = ny + norm.y * 2.0;
          if (norm.y < -0.55 && Math.hypot(this.vx, this.vy) < 34) {
            this.vy = 0;
            this.vx *= 0.65;
          }
          break;
        }
        this.x = nx;
        this.y = ny;
      }
    } else {
      this.vy = 0;
      this.vx *= 0.72;
    }

    if (!this.armed) {
      this.armTimer -= dt;
      if (this.armTimer <= 0) this.armed = true;
      return;
    }

    if (!this.triggered) {
      for (const n of game.neurons) {
        if (!n.alive || n.dying) continue;
        if (
          Math.hypot(n.x - this.x, n.y - this.y) < 42 &&
          !game.terrain.raycast(this.x, this.y, n.x, n.y, 4).hit
        ) {
          this.triggered = true;
          game.audio.playTick(true);
          break;
        }
      }
    } else {
      this.fuse -= dt;
      this.beepAcc += dt;
      const interval = this.fuse < 1.5 ? 0.18 : 0.45;
      if (this.beepAcc >= interval) {
        this.beepAcc = 0;
        game.audio.playTick(this.fuse < 2.0);
      }
      if (this.fuse <= 0) {
        this.alive = false;
        const w = this.isDynamite ? WEAPON_BY_ID.dynamite : WEAPON_BY_ID.mine;
        game.explode(this.x, this.y, w.blastRadius, w.damage, w.knockback, this.owner, {
          color: w.color,
        });
      }
    }
  }
}

// ============================================================================
// Legendary Crate-Only Weapon: Titanium Monolith (Concrete Donkey homage!)
// ============================================================================
class MonolithDrop {
  constructor(x, owner, weapon, overdrive = false) {
    this.x = clamp(x, 60, WORLD_WIDTH - 60);
    this.y = -55;
    this.vy = 260;
    this.owner = owner;
    this.weapon = weapon;
    this.overdrive = overdrive;
    this.alive = true;
    this.bouncesLeft = 5;
    this.slamCooldown = 0;
    this.w = 48;
    this.h = 56;
    this.age = 0;
  }

  update(dt, game) {
    if (!this.alive) return;
    this.age += dt;
    if (this.slamCooldown > 0) this.slamCooldown -= dt;
    if (this.age > 9.5) {
      this.alive = false;
      return;
    }

    this.vy += game.getGravity() * 1.48 * dt;
    this.vy = Math.min(this.vy, 980);
    const substeps = Math.max(1, Math.ceil((Math.abs(this.vy) * dt) / 6));
    const sdt = dt / substeps;

    for (let s = 0; s < substeps; s++) {
      this.y += this.vy * sdt;
      if (this.y >= game.waterLevel + 10) {
        this.alive = false;
        game.audio.playSplash();
        game.particles.spawnWaterSplash(this.x, game.waterLevel, game.theme, 44);
        game.particles.rings.push({
          x: this.x,
          y: game.waterLevel,
          r: 12,
          maxR: 92,
          color: game.theme.waterFoam,
          life: 0.65,
          maxLife: 0.65,
        });
        return;
      }

      if (this.vy > 0 && this.slamCooldown <= 0) {
        const hitGround =
          game.terrain.isSolid(this.x, this.y + 24) ||
          game.terrain.isSolid(this.x - 16, this.y + 24) ||
          game.terrain.isSolid(this.x + 16, this.y + 24);
        let hitNeuron = false;
        for (const n of game.neurons) {
          if (!n.alive || n.dying) continue;
          if (Math.abs(n.x - this.x) < 30 && Math.abs(n.y - this.y) < 34) {
            hitNeuron = true;
            break;
          }
        }
        if (hitGround || hitNeuron) {
          const dmgMult = (this.overdrive ? 1.35 : 1.0) * game.activeBioEvent.dmgMult;
          game.audio.playMonolithSlam?.();
          game.explode(
            this.x,
            this.y + 18,
            this.weapon.blastRadius * (this.overdrive ? 1.15 : 1),
            this.weapon.damage * dmgMult,
            this.weapon.knockback,
            this.owner,
            { color: '#f59e0b', overdrive: this.overdrive, isSupernova: this.bouncesLeft === 5 }
          );
          this.bouncesLeft--;
          if (this.bouncesLeft <= 0) {
            // Final smash keeps plummeting straight through to the liquor!
            this.slamCooldown = 0.24;
            this.vy = Math.max(this.vy * 0.6, 320);
          } else {
            this.vy = -410;
            this.slamCooldown = 0.2;
          }
          break;
        }
      }
    }
  }
}

class NeuroCrate {
  constructor(x, y, kind) {
    this.x = x;
    this.y = y;
    this.vy = 45;
    this.kind = kind;
    this.alive = true;
    this.parachuting = true;
    this.justCut = false;
    this.bob = nextRand() * Math.PI * 2;
  }

  cutParachute(game) {
    if (!this.alive || !this.parachuting) return false;
    this.parachuting = false;
    this.justCut = true;
    this.vy = Math.max(this.vy, 215);
    const col = this.kind === 'medkit' ? '#4ade80' : this.kind === 'overdrive' ? '#fef08a' : '#f59e0b';
    game.particles.spawnDetachedCanopy(this.x, this.y - 30, col);
    game.particles.spawnBurst(this.x, this.y - 16, col, 8, game.settings.particlesMult);
    return true;
  }

  update(dt, game) {
    if (!this.alive) return;
    this.bob += dt * 3.2;

    if (!game.terrain.isSolid(this.x, this.y + 12)) {
      if (this.parachuting) {
        this.vy = 58;
        const driftX = clamp(this.x + game.wind * 0.14 * dt, 60, WORLD_WIDTH - 60);
        const leadX = driftX + Math.sign(game.wind) * 10;
        if (
          !game.terrain.isSolid(driftX, this.y) &&
          !game.terrain.isSolid(leadX, this.y) &&
          !game.terrain.isSolid(driftX, this.y - 8) &&
          !game.terrain.isSolid(driftX, this.y + 10)
        ) {
          this.x = driftX;
        }
      } else {
        this.vy += game.getGravity() * 1.15 * dt;
      }
      const nextY = this.y + this.vy * dt;
      if (nextY >= game.waterLevel) {
        this.alive = false;
        game.audio.playSplash();
        game.particles.spawnWaterSplash(this.x, game.waterLevel, game.theme, 12);
        return;
      }
      if (game.terrain.isSolid(this.x, nextY + 12) || game.terrain.isSolid(this.x, nextY)) {
        if (this.justCut || this.vy > 180) {
          game.audio.playBounce(0.45);
          game.particles.spawnBurst(this.x, this.y + 10, game.theme.tissueOuter, 8, game.settings.particlesMult);
        }
        this.parachuting = false;
        this.justCut = false;
        this.vy = 0;
      } else {
        this.y = nextY;
      }
    } else {
      if (this.justCut) {
        this.justCut = false;
        game.audio.playBounce(0.35);
      }
      this.parachuting = false;
      this.vy = 0;
    }

    for (const n of game.neurons) {
      if (!n.alive || n.dying || n.isTargetDummy) continue;
      if (Math.hypot(n.x - this.x, n.y - this.y) < 26) {
        this.collect(n, game);
        return;
      }
    }
  }

  collect(neuron, game) {
    this.alive = false;
    const team = game.teams[neuron.teamIndex];

    if (this.kind === 'medkit') {
      game.audio.playPickup();
      neuron.heal(35, game);
      game.addKillFeed(`💊 ${neuron.name} подобрал Дофамин (+35 HP)`);
      game.particles.spawnBurst(this.x, this.y, '#4ade80', 16);
    } else if (this.kind === 'overdrive') {
      game.audio.playPickup();
      team.charge = Math.min(100, team.charge + 55);
      game.particles.spawnDamageText(neuron.x, neuron.y - 30, '+55% ЗАРЯД ⚡', '#fef08a');
      game.addKillFeed(`⚡ ${neuron.name} усилил Овердрайв команды!`);
      game.particles.spawnBurst(this.x, this.y, '#fef08a', 18);
    } else {
      // Weapon crate: 68% chance for Crate-Only Legendary Unique Weapon, 32% rare standard!
      const legendaryPool = ['donkey', 'armageddon', 'mad_herd', 'vampire_ray'];
      const rarePool = ['supernova', 'banana', 'sheep', 'homing', 'airstrike', 'dynamite'];
      const isLegend = nextRand() < 0.68;
      const pool = isLegend ? legendaryPool : rarePool;
      const pickedId = pool[Math.floor(nextRand() * pool.length)];
      const w = WEAPON_BY_ID[pickedId];
      team.ammo[pickedId] = (team.ammo[pickedId] || 0) + 1;
      if (isLegend) {
        game.audio.playLegendaryPickup?.();
        game.particles.spawnCallout(neuron.x, neuron.y - 38, `🌟 ЛЕГЕНДА: ${w.icon} ${w.short}!`, '#fef08a');
        game.addKillFeed(`🌟 ${neuron.name} нашёл уникальное оружие: ${w.icon} ${w.name}!`);
        game.particles.spawnBurst(this.x, this.y, '#f59e0b', 26);
      } else {
        game.audio.playPickup();
        game.particles.spawnDamageText(neuron.x, neuron.y - 30, `+1 ${w.short}`, '#67e8f9');
        game.addKillFeed(`📦 ${neuron.name} нашёл: ${w.icon} ${w.name}`);
        game.particles.spawnBurst(this.x, this.y, '#7efce9', 16);
      }
    }
    game.syncHud();
  }
}

class SynapseNode {
  constructor(x, y) {
    this.x = x;
    this.y = y;
    this.radius = 15;
    this.active = true;
    this.cooldown = 0;
    this.phase = nextRand() * Math.PI * 2;
  }

  update(dt) {
    this.phase += dt * 3.5;
    if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);
  }

  trigger(game, owner) {
    if (!this.active || this.cooldown > 0) return;
    this.active = false;
    game.audio.playZap();
    game.onSynapseNodeTriggered();

    let target = null;
    let bestDist = 370;
    for (const n of game.neurons) {
      if (!n.alive || n.dying) continue;
      const d = Math.hypot(n.x - this.x, n.y - this.y);
      const isEnemy = !owner || n.side !== owner.side;
      const score = isEnemy ? d : d + 140;
      if (d < 370 && score < bestDist) {
        bestDist = score;
        target = n;
      }
    }

    game.particles.spawnBurst(this.x, this.y, '#67e8f9', 24);
    game.particles.spawnCallout(this.x, this.y - 26, '⚡ ЦЕПНОЙ РЕЗОНАНС!', '#67e8f9');

    if (target) {
      game.particles.spawnLightning(this.x, this.y, target.x, target.y, '#7efce9');
      target.damage(24, game, owner);
      const ang = Math.atan2(target.y - this.y, target.x - this.x);
      target.applyImpulse(Math.cos(ang) * 260, Math.sin(ang) * 240 - 110, true);
      if (owner) {
        const team = game.teams[owner.teamIndex];
        team.charge = Math.min(100, team.charge + 25);
      }
      game.addKillFeed(`🔗 Цепной резонанс ударил ${target.name} (-24 HP)!`);
    }

    for (const other of game.synapseNodes) {
      if (other !== this && other.active && Math.hypot(other.x - this.x, other.y - this.y) < 340) {
        game.particles.spawnLightning(this.x, this.y, other.x, other.y, '#a5f3fc');
        other.trigger(game, owner);
        break;
      }
    }
  }
}

class ParticleSystem {
  constructor() {
    this.sparks = [];
    this.rings = [];
    this.lightnings = [];
    this.texts = [];
    this.debris = [];
    this.smoke = [];
    this.embers = [];
    this.canopies = [];
    this.drainOrbs = [];
  }

  clear() {
    this.sparks.length = 0;
    this.rings.length = 0;
    this.lightnings.length = 0;
    this.texts.length = 0;
    this.debris.length = 0;
    this.smoke.length = 0;
    this.embers.length = 0;
    this.canopies.length = 0;
    this.drainOrbs.length = 0;
  }

  spawnDetachedCanopy(x, y, color = '#67e8f9') {
    this.canopies.push({
      x,
      y,
      vx: (Math.random() - 0.5) * 35,
      vy: -42,
      rot: (Math.random() - 0.5) * 0.4,
      vrot: (Math.random() < 0.5 ? -1 : 1) * (1.2 + Math.random() * 1.4),
      color,
      life: 1.5,
      maxLife: 1.5,
    });
  }

  spawnDrainOrb(x, y, targetNeuron, color = '#ec4899') {
    if (!targetNeuron || this.drainOrbs.length > 40) return;
    this.drainOrbs.push({
      x,
      y,
      vx: (Math.random() - 0.5) * 180,
      vy: -60 - Math.random() * 120,
      target: targetNeuron,
      color,
      life: 1.1,
      maxLife: 1.1,
    });
  }

  spawnSpark(x, y, vx, vy, color, size = 3, life = 0.6) {
    if (this.sparks.length > 500) return;
    this.sparks.push({ x, y, vx, vy, color, size, life, maxLife: life });
  }

  spawnBurst(x, y, color, count = 20, mult = 1.0) {
    const n = Math.max(4, Math.round(count * mult));
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 45 + Math.random() * 245;
      this.spawnSpark(
        x,
        y,
        Math.cos(a) * spd,
        Math.sin(a) * spd - 40,
        color,
        2 + Math.random() * 3.2,
        0.35 + Math.random() * 0.55
      );
    }
  }

  spawnExplosion(x, y, radius, color, theme, mult = 1.0) {
    this.rings.push({ x, y, r: 8, maxR: radius * 1.5, color, life: 0.44, maxLife: 0.44 });
    this.rings.push({ x, y, r: 4, maxR: radius * 0.98, color: '#ffffff', life: 0.25, maxLife: 0.25 });

    if (radius >= 30) {
      this.embers.push({ x, y, r: radius, color: theme.scorchInner, life: 4.5, maxLife: 4.5 });
      if (this.embers.length > 14) this.embers.shift();
    }

    const smokeCount = Math.round((4 + radius * 0.11) * mult);
    for (let i = 0; i < smokeCount; i++) {
      if (this.smoke.length > 85) break;
      const a = Math.random() * Math.PI * 2;
      const d = Math.random() * radius * 0.45;
      this.smoke.push({
        x: x + Math.cos(a) * d,
        y: y + Math.sin(a) * d,
        vx: Math.cos(a) * (12 + Math.random() * 30),
        vy: -(22 + Math.random() * 40),
        r: radius * (0.22 + Math.random() * 0.22),
        life: 0.7 + Math.random() * 0.65,
        maxLife: 1.35,
      });
    }

    const sparkCount = Math.round((16 + radius * 0.45) * mult);
    for (let i = 0; i < sparkCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 70 + Math.random() * radius * 6;
      const col = i % 3 === 0 ? '#ffffff' : i % 3 === 1 ? color : theme.scorchInner;
      this.spawnSpark(
        x + Math.cos(a) * Math.random() * radius * 0.25,
        y + Math.sin(a) * Math.random() * radius * 0.25,
        Math.cos(a) * spd,
        Math.sin(a) * spd - 60,
        col,
        2.2 + Math.random() * 4,
        0.35 + Math.random() * 0.7
      );
    }

    const debrisCount = Math.round((6 + radius * 0.15) * mult);
    for (let i = 0; i < debrisCount; i++) {
      if (this.debris.length > 180) break;
      const a = -Math.PI + Math.random() * Math.PI;
      const spd = 95 + Math.random() * 265;
      this.debris.push({
        x,
        y,
        vx: Math.cos(a) * spd + (Math.random() - 0.5) * 120,
        vy: Math.sin(a) * spd - (45 + Math.random() * 100),
        size: 3 + Math.random() * 3.8,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 20,
        color: i % 2 === 0 ? theme.tissueOuter : theme.tissueMid,
        life: 0.8 + Math.random() * 0.8,
        maxLife: 1.6,
      });
    }
  }

  spawnWaterSplash(x, y, theme, count = 20) {
    for (let i = 0; i < count; i++) {
      const a = -Math.PI * 0.92 + Math.random() * Math.PI * 0.84;
      const spd = 85 + Math.random() * 245;
      this.spawnSpark(
        x + (Math.random() - 0.5) * 28,
        y,
        Math.cos(a) * spd,
        Math.sin(a) * spd,
        i % 2 === 0 ? theme.waterFoam : theme.waterTop,
        2.5 + Math.random() * 3.1,
        0.5 + Math.random() * 0.55
      );
    }
  }

  spawnLightning(x1, y1, x2, y2, color = '#7efce9') {
    const segs = 10;
    const pts = [{ x: x1, y: y1 }];
    for (let i = 1; i < segs; i++) {
      const t = i / segs;
      pts.push({
        x: lerp(x1, x2, t) + (Math.random() - 0.5) * 36,
        y: lerp(y1, y2, t) + (Math.random() - 0.5) * 36,
      });
    }
    pts.push({ x: x2, y: y2 });
    this.lightnings.push({ pts, color, life: 0.42, maxLife: 0.42 });
  }

  spawnDamageText(x, y, text, color) {
    // Stagger vertically when multi-hits happen on the same spot
    let ty = y;
    for (const existing of this.texts) {
      if (Math.abs(existing.x - x) < 34 && Math.abs(existing.y - ty) < 16) {
        ty -= 16;
      }
    }
    this.texts.push({ x, y: ty, text, color, vy: -48, life: 1.45, maxLife: 1.45, big: false });
  }

  spawnCallout(x, y, text, color) {
    this.texts.push({ x, y, text, color, vy: -32, life: 1.85, maxLife: 1.85, big: true });
  }

  update(dt, gravity, wind = 0) {
    const removeSwap = (arr, i) => {
      const last = arr.length - 1;
      if (i !== last) arr[i] = arr[last];
      arr.pop();
    };

    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const p = this.sparks[i];
      p.life -= dt;
      if (p.life <= 0) {
        removeSwap(this.sparks, i);
        continue;
      }
      p.vy += gravity * 0.42 * dt;
      p.vx *= 0.985;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }

    for (let i = this.smoke.length - 1; i >= 0; i--) {
      const sm = this.smoke[i];
      sm.life -= dt;
      if (sm.life <= 0) {
        removeSwap(this.smoke, i);
        continue;
      }
      sm.vx += wind * 0.25 * dt;
      sm.x += sm.vx * dt;
      sm.y += sm.vy * dt;
      sm.r += 16 * dt;
    }

    for (let i = this.embers.length - 1; i >= 0; i--) {
      this.embers[i].life -= dt;
      if (this.embers[i].life <= 0) this.embers.splice(i, 1);
    }

    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life -= dt;
      if (d.life <= 0) {
        removeSwap(this.debris, i);
        continue;
      }
      d.vy += gravity * 0.92 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.rot += d.vrot * dt;
    }

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life -= dt;
      if (r.life <= 0) {
        removeSwap(this.rings, i);
        continue;
      }
      const p = 1 - r.life / r.maxLife;
      r.r = lerp(8, r.maxR, 1 - Math.pow(1 - p, 3));
    }

    for (let i = this.lightnings.length - 1; i >= 0; i--) {
      this.lightnings[i].life -= dt;
      if (this.lightnings[i].life <= 0) removeSwap(this.lightnings, i);
    }

    for (let i = this.canopies.length - 1; i >= 0; i--) {
      const c = this.canopies[i];
      c.life -= dt;
      if (c.life <= 0) {
        removeSwap(this.canopies, i);
        continue;
      }
      c.vx += wind * 0.45 * dt;
      c.vy = lerp(c.vy, -18, 1 - Math.exp(-dt * 2.5));
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.rot += c.vrot * dt;
    }

    for (let i = this.drainOrbs.length - 1; i >= 0; i--) {
      const o = this.drainOrbs[i];
      o.life -= dt;
      if (o.life <= 0 || !o.target || !o.target.alive) {
        removeSwap(this.drainOrbs, i);
        continue;
      }
      const dx = o.target.x - o.x;
      const dy = o.target.y - o.y;
      const dist = Math.hypot(dx, dy) || 1;
      if (dist < 14) {
        removeSwap(this.drainOrbs, i);
        continue;
      }
      const steer = 1 - Math.exp(-dt * 9.5);
      o.vx = lerp(o.vx, (dx / dist) * 520, steer);
      o.vy = lerp(o.vy, (dy / dist) * 520, steer);
      o.x += o.vx * dt;
      o.y += o.vy * dt;
    }

    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i];
      t.life -= dt;
      if (t.life <= 0) {
        this.texts.splice(i, 1);
        continue;
      }
      t.y += t.vy * dt;
      t.vy *= 0.96;
    }
  }
}
