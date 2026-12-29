// ============================================================================
// SYNAPSE WARS — Tactical Bot AI (4 Difficulty Levels + Ballistic Solver)
// ============================================================================

class BotAI {
  constructor() {
    this.reset();
  }

  reset() {
    this.state = 'idle'; // idle | thinking | walking | aiming | charging | done
    this.timer = 0;
    this.plan = null;
    this.walkDir = 0;
    this.walkTime = 0;
    this.chargePower = 0;
  }

  startTurn(neuron, game) {
    this.reset();
    const diffKey = game._activeSetting ? game._activeSetting('botDifficulty') : game.settings.botDifficulty;
    const diff = BOT_DIFFICULTIES[diffKey] || BOT_DIFFICULTIES.tactician;
    this.state = 'thinking';
    this.timer = diff.thinkMs / 1000;
    this.plan = null;
    neuron.say('Анализирую траекторию...', 1.4);
  }

  update(dt, neuron, game) {
    const input = { left: false, right: false, up: false, down: false, charging: false };
    if (!neuron || !neuron.alive || neuron.dying) return input;

    const diffKey = game._activeSetting ? game._activeSetting('botDifficulty') : game.settings.botDifficulty;
    const diff = BOT_DIFFICULTIES[diffKey] || BOT_DIFFICULTIES.tactician;

    if (this.state === 'thinking') {
      this.timer -= dt;
      if (this.timer <= 0) {
        this.plan = this._computePlan(neuron, game, diff);
        if (!this.plan) {
          game.endTurnEarly();
          this.state = 'done';
          return input;
        }
        // Optionally activate Overdrive on strong plans
        const team = game.teams[neuron.teamIndex];
        const synOn = game._activeSetting ? game._activeSetting('synapseFeatures') : game.settings.synapseFeatures;
        if (
          synOn &&
          team.charge >= 100 &&
          !game.overdriveArmed &&
          this.plan.weaponId !== 'shotgun' &&
          Math.random() < diff.useSpecials
        ) {
          game.activateOverdrive();
        }
        game.selectWeapon(this.plan.weaponId, true);
        if (this.plan.fuse) game.grenadeFuse = this.plan.fuse;

        if (this.plan.walkTime > 0.08) {
          this.state = 'walking';
          this.walkDir = this.plan.walkDir;
          this.walkTime = this.plan.walkTime;
        } else {
          this.state = 'aiming';
          this.timer = 0.55;
        }
      }
      return input;
    }

    if (this.state === 'walking') {
      this.walkTime -= dt;
      if (this.walkDir < 0) input.left = true;
      if (this.walkDir > 0) input.right = true;
      // Avoid walking off steep drops/water or into armed mines
      const probeX = neuron.x + this.walkDir * 16;
      let groundAhead = false;
      for (let py = neuron.y - 4; py < Math.min(game.waterLevel - 10, neuron.y + 68); py += 6) {
        if (game.terrain.isSolid(probeX, py)) {
          groundAhead = true;
          break;
        }
      }
      const nearMine = (game.mines || []).some(
        (m) => m.alive && Math.hypot(m.x - probeX, m.y - neuron.y) < 58
      );
      if (!groundAhead || nearMine || this.walkTime <= 0) {
        // Recompute exact aim from new position!
        this.plan = this._computePlan(neuron, game, diff, true) || this.plan;
        game.selectWeapon(this.plan.weaponId, true);
        if (this.plan.fuse) game.grenadeFuse = this.plan.fuse;
        this.state = 'aiming';
        this.timer = 0.5;
      }
      return input;
    }

    if (this.state === 'aiming') {
      if (game.phase !== 'aiming') {
        this.state = 'done';
        return input;
      }
      if (this.plan.weaponId === 'airstrike' || this.plan.weaponId === 'donkey') {
        this.timer -= dt;
        if (this.timer <= 0) {
          game.fireTargetWeapon(this.plan.targetX, this.plan.targetY);
          this.state = 'done';
        }
        return input;
      }
      if (this.plan.weaponId === 'armageddon') {
        this.timer -= dt;
        if (this.timer <= 0) {
          game.fireCurrentWeapon(1.0);
          this.state = 'done';
        }
        return input;
      }

      // Smoothly rotate aimAngle toward target angle
      const targetAngle = this.plan.angle;
      const dx = Math.cos(targetAngle);
      neuron.facing = dx >= 0 ? 1 : -1;
      let diffAngle = targetAngle - neuron.aimAngle;
      while (diffAngle > Math.PI) diffAngle -= Math.PI * 2;
      while (diffAngle < -Math.PI) diffAngle += Math.PI * 2;
      const step = clamp(diffAngle, -dt * 3.6, dt * 3.6);
      neuron.aimAngle += step;

      this.timer -= dt;
      if (Math.abs(diffAngle) < 0.035 || this.timer <= -0.5) {
        neuron.aimAngle = targetAngle;
        const w = WEAPON_BY_ID[this.plan.weaponId];
        if (w.chargeable) {
          this.state = 'charging';
          this.chargePower = 0;
          game.beginCharge();
        } else {
          game.fireCurrentWeapon(1.0);
          // If shotgun still has 2nd shot remaining, re-aim briefly!
          if (w.id === 'shotgun' && game.shotsLeftThisTurn > 0 && game.phase === 'aiming') {
            this.state = 'aiming';
            this.timer = 0.45;
            const updated = this._computePlan(neuron, game, diff, true, 'shotgun');
            if (updated) this.plan = updated;
          } else {
            this.state = 'done';
          }
        }
      }
      return input;
    }

    if (this.state === 'charging') {
      input.charging = true;
      this.chargePower = game.chargePower;
      if (this.chargePower >= this.plan.power || this.chargePower >= 0.99) {
        game.releaseCharge();
        this.state = 'done';
      }
      return input;
    }

    return input;
  }

  _botRand(min, max) {
    return min + Math.random() * (max - min);
  }

  _computePlan(neuron, game, diff, skipWalk = false, forceWeapon = null) {
    const enemies = game.neurons.filter(
      (n) => n.alive && !n.dying && n.side !== neuron.side
    );
    if (enemies.length === 0) return null;

    const team = game.teams[neuron.teamIndex];

    // Optional walk toward nearby crate or better clear footing
    let walkDir = 0;
    let walkTime = 0;
    if (!skipWalk) {
      if (Math.random() < diff.crateSeek) {
        for (const c of game.crates) {
          if (!c.alive || c.parachuting) continue;
          const d = Math.hypot(c.x - neuron.x, c.y - neuron.y);
          if (d < 150 && Math.abs(c.y - neuron.y) < 42) {
            walkDir = c.x > neuron.x ? 1 : -1;
            walkTime = clamp(Math.abs(c.x - neuron.x) / 105, 0.2, 1.3);
            break;
          }
        }
      }
      if (walkTime === 0 && Math.random() < 0.45) {
        walkDir = Math.random() < 0.5 ? -1 : 1;
        walkTime = this._botRand(0.25, 0.75);
      }
    }

    // Score targets: low HP, close distance, near water, or clustered
    const scoredTargets = enemies.map((e) => {
      const d = Math.hypot(e.x - neuron.x, e.y - neuron.y);
      let priority = 120 - e.hp * 0.45 - d * 0.06;
      if (e.y > game.waterLevel - 135) priority += 40;
      for (const other of enemies) {
        if (other !== e && Math.hypot(other.x - e.x, other.y - e.y) < 95) {
          priority += 32;
        }
      }
      return { target: e, priority, dist: d };
    });
    scoredTargets.sort((a, b) => b.priority - a.priority);

    const bestTarget = scoredTargets[0].target;

    // 0. Use picked-up crate-only legendary weapons!
    if (!forceWeapon && Math.random() < Math.max(0.45, diff.useSpecials)) {
      if ((team.ammo.donkey || 0) > 0 && !game.terrain.isCavern) {
        return {
          weaponId: 'donkey',
          targetX: bestTarget.x + this._botRand(-18, 18),
          targetY: bestTarget.y,
          walkDir: 0,
          walkTime: 0,
        };
      }
      if ((team.ammo.armageddon || 0) > 0 && !game.terrain.isCavern) {
        return {
          weaponId: 'armageddon',
          angle: neuron.aimAngle,
          power: 1,
          walkDir: 0,
          walkTime: 0,
        };
      }
      if ((team.ammo.vampire_ray || 0) > 0 && scoredTargets[0].dist < 680) {
        const ray = game.terrain.raycast(neuron.x, neuron.y - 4, bestTarget.x, bestTarget.y - 4, 3);
        if (!ray.hit) {
          return {
            weaponId: 'vampire_ray',
            angle: Math.atan2(bestTarget.y - neuron.y, bestTarget.x - neuron.x),
            power: 1,
            walkDir,
            walkTime,
          };
        }
      }
    }

    // 1. Check direct line-of-sight for Shotgun (especially great at close/medium range)
    if (!forceWeapon || forceWeapon === 'shotgun') {
      for (const entry of scoredTargets.slice(0, 2)) {
        const t = entry.target;
        if (entry.dist < 460) {
          const ray = game.terrain.raycast(neuron.x, neuron.y - 4, t.x, t.y - 4, 3);
          if (!ray.hit) {
            const baseAng = Math.atan2(t.y - neuron.y, t.x - neuron.x);
            const jitter = this._botRand(-diff.angleJitter * 0.65, diff.angleJitter * 0.65);
            if (forceWeapon === 'shotgun' || entry.dist < 240 || t.hp <= 48 || t.y > game.waterLevel - 150) {
              return {
                weaponId: 'shotgun',
                angle: baseAng + jitter,
                power: 1,
                walkDir,
                walkTime,
              };
            }
          }
        }
      }
    }

    // 2. Consider Air Strike if enemy is exposed to sky and blocked horizontally
    if (
      !forceWeapon &&
      !game.terrain.isCavern &&
      (team.ammo.airstrike || 0) > 0 &&
      Math.random() < diff.useSpecials * 0.55
    ) {
      const skyRay = game.terrain.raycast(bestTarget.x, 35, bestTarget.x, bestTarget.y - 24, 4);
      const directRay = game.terrain.raycast(neuron.x, neuron.y - 6, bestTarget.x, bestTarget.y - 6, 4);
      if (!skyRay.hit && directRay.hit) {
        return {
          weaponId: 'airstrike',
          targetX: bestTarget.x + this._botRand(-25, 25) - game.wind * 0.35,
          targetY: bestTarget.y,
          walkDir: 0,
          walkTime: 0,
        };
      }
    }

    // 3. Ballistic Solver across candidate weapons (Bazooka, Grenade, Cluster, Banana, Supernova)
    const candidateWeapons = ['bazooka', 'grenade'];
    if ((team.ammo.cluster || 0) > 0 && Math.random() < diff.useSpecials) {
      candidateWeapons.push('cluster');
    }
    if ((team.ammo.banana || 0) > 0 && Math.random() < diff.useSpecials * 0.5) {
      candidateWeapons.push('banana');
    }
    if ((team.ammo.supernova || 0) > 0 && Math.random() < diff.useSpecials * 0.45 && scoredTargets[0].dist > 180) {
      candidateWeapons.push('supernova');
    }

    // Also include active Synapse Nodes near enemies as high-value aim points!
    const aimPoints = scoredTargets.slice(0, 2).map((s) => ({
      x: s.target.x,
      y: s.target.y,
      weight: 1.0,
    }));
    if (diff.useNodes && game._activeSetting('synapseFeatures')) {
      for (const node of game.synapseNodes) {
        if (!node.active) continue;
        for (const e of enemies) {
          if (Math.hypot(node.x - e.x, node.y - e.y) < 300) {
            aimPoints.push({ x: node.x, y: node.y, weight: 0.92 });
            break;
          }
        }
      }
    }

    let bestShot = null;
    let bestScore = -Infinity;

    for (const wId of candidateWeapons) {
      const weapon = WEAPON_BY_ID[wId];
      for (const pt of aimPoints) {
        const dx = pt.x - neuron.x;
        const dir = dx >= 0 ? 1 : -1;
        const angleCount = Math.max(7, Math.floor(diff.simSteps / 3));
        for (let ai = 0; ai < angleCount; ai++) {
          const elev = lerp(-1.38, 0.18, ai / (angleCount - 1));
          const angle = dir === 1 ? elev : Math.PI - elev;
          for (const power of [0.32, 0.52, 0.72, 0.9, 1.0]) {
            const sim = this._simulateShot(neuron, weapon, angle, power, game);
            if (!sim) continue;
            const selfDist = Math.hypot(sim.x - neuron.x, sim.y - neuron.y);
            if (selfDist < weapon.blastRadius + 24) continue;

            let score = 0;
            for (const n of game.neurons) {
              if (!n.alive || n.dying) continue;
              const d = Math.hypot(sim.x - n.x, sim.y - n.y);
              if (d < weapon.blastRadius + 22) {
                const factor = clamp(1 - d / (weapon.blastRadius + 22), 0.1, 1);
                const val = factor * weapon.damage;
                if (n.side !== neuron.side) {
                  score += val * 1.4;
                } else {
                  score -= val * 2.2;
                }
              }
            }

            const distToPt = Math.hypot(sim.x - pt.x, sim.y - pt.y);
            score += Math.max(0, 60 - distToPt * 0.25) * pt.weight;

            if (score > bestScore) {
              bestScore = score;
              bestShot = {
                weaponId: wId,
                angle,
                power,
                fuse: weapon.hasFuse ? clamp(Math.ceil(sim.time), 1, 5) : 3,
                walkDir,
                walkTime,
              };
            }
          }
        }
      }
    }

    if (bestShot) {
      bestShot.angle += this._botRand(-diff.angleJitter, diff.angleJitter);
      bestShot.power = clamp(bestShot.power + this._botRand(-diff.powerJitter, diff.powerJitter), 0.18, 1.0);
      return bestShot;
    }

    // Fallback shot: pick first angle with >= 36px clearance so bots inside caves/fortresses don't blow themselves up
    const fallbackDir = bestTarget.x >= neuron.x ? 1 : -1;
    let fallbackAngle = fallbackDir === 1 ? -0.55 : Math.PI + 0.55;
    for (const elev of [-0.5, -0.85, -0.25, -1.2, 0.0]) {
      const ang = fallbackDir === 1 ? elev : Math.PI - elev;
      const ray = game.terrain.raycast(
        neuron.x + Math.cos(ang) * 16,
        neuron.y + Math.sin(ang) * 16,
        neuron.x + Math.cos(ang) * 52,
        neuron.y + Math.sin(ang) * 52,
        3
      );
      if (!ray.hit) {
        fallbackAngle = ang;
        break;
      }
    }
    return {
      weaponId: 'bazooka',
      angle: fallbackAngle,
      power: 0.62,
      walkDir,
      walkTime,
    };
  }

  _simulateShot(neuron, weapon, angle, power, game) {
    const speed = lerp(weapon.minSpeed, weapon.maxSpeed, power);
    let x = neuron.x + Math.cos(angle) * 18;
    let y = neuron.y + Math.sin(angle) * 18;
    let vx = Math.cos(angle) * speed;
    let vy = Math.sin(angle) * speed;
    const gravity = game.getGravity();
    const wind = weapon.windAffected && !game.overdriveArmed ? game.wind : 0;
    const dt = 0.032;

    for (let step = 0; step < 120; step++) {
      vx += wind * dt;
      vy += gravity * dt;
      x += vx * dt;
      y += vy * dt;

      if (x < 0 || x > WORLD_WIDTH || y > game.waterLevel) {
        return null;
      }

      if (game.terrain.isSolid(x, y)) {
        if (weapon.bounces) {
          const n = game.terrain.getSurfaceNormal(x, y);
          const dot = vx * n.x + vy * n.y;
          if (dot < 0) {
            vx -= (1 + (weapon.bounciness || 0.55)) * dot * n.x;
            vy -= (1 + (weapon.bounciness || 0.55)) * dot * n.y;
            vx *= 0.84;
            vy *= 0.84;
          }
          x += n.x * 3;
          y += n.y * 3;
          if (step * dt >= 2.6 || Math.hypot(vx, vy) < 55) {
            return { x, y, time: step * dt + 0.3 };
          }
        } else {
          return { x, y, time: step * dt };
        }
      }

      // Hit any enemy neuron directly
      for (const e of game.neurons) {
        if (!e.alive || e.dying || e === neuron) continue;
        if (Math.hypot(x - e.x, y - e.y) < e.radius + 7) {
          return { x, y, time: step * dt };
        }
      }
    }
    return { x, y, time: 3.5 };
  }
}
