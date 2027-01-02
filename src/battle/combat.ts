import * as THREE from 'three';
import type {
  ActiveBurst,
  PendingFire,
  RuntimeUnit,
  SpreadPattern,
  SubVolleyDef,
} from '../types';
import { getActiveUnitStats } from '../units';
import { resolveMuzzleWorldPos, setAltFormVisual } from '../visuals';
import { WEAPON_PROFILES } from '../weaponProfiles';
import { ARC_GRAVITY } from './constants';
import {
  type ProjectileContext,
  applyDamage,
  findClosestLivingEnemyToPoint,
  spawnProjectile,
} from './projectiles';

const tmpMuzzlePos = new THREE.Vector3();

export interface CombatContext {
  projectileCtx: ProjectileContext;
  units: RuntimeUnit[];
  activeBursts: ActiveBurst[];
}

export function getNextBurstInterval(burst: ActiveBurst, shotsFired: number): number {
  if (burst.intervals && burst.intervals.length > 0) {
    const idx = Math.min(Math.max(0, shotsFired - 1), burst.intervals.length - 1);
    return Math.max(0.01, burst.intervals[idx]);
  }
  return burst.interval;
}

export function computeBurstDuration(
  burstCount: number,
  burstInterval: number,
  burstIntervals?: readonly number[],
): number {
  const totalShots = Math.max(1, burstCount);
  if (totalShots <= 1) return 0;

  if (burstIntervals && burstIntervals.length > 0) {
    let total = 0;
    for (let i = 0; i < totalShots - 1; i += 1) {
      const idx = Math.min(i, burstIntervals.length - 1);
      total += Math.max(0.01, burstIntervals[idx]);
    }
    return total;
  }

  return (totalShots - 1) * Math.max(0.01, burstInterval);
}

export function removeBurstsForUnit(activeBursts: ActiveBurst[], unitId: number): void {
  for (let i = activeBursts.length - 1; i >= 0; i -= 1) {
    if (activeBursts[i].unitId === unitId) {
      activeBursts.splice(i, 1);
    }
  }
}

export function stepPendingFire(ctx: CombatContext, unit: RuntimeUnit, dt: number): void {
  const pending = unit.pendingFire;
  if (!pending) return;

  // Track locked target while it lives; if it dies, keep last recorded position.
  if (pending.targetId !== null) {
    const locked = ctx.units.find((u) => u.id === pending.targetId && u.alive);
    if (locked) {
      const useGroundY =
        pending.kind === 'ex' && unit.def.ex
          ? unit.def.ex.kind === 'arc_aoe'
          : unit.def.attackKind === 'arc_aoe';
      pending.aimPoint.x = locked.x;
      pending.aimPoint.y = useGroundY ? 0.1 : locked.def.hitHeight;
      pending.aimPoint.z = locked.z;
      const dx = locked.x - unit.x;
      const dz = locked.z - unit.z;
      const d = Math.hypot(dx, dz);
      if (d > 1e-4) {
        pending.aimX = dx / d;
        pending.aimZ = dz / d;
      }
    }
  }

  pending.timer -= dt;
  if (pending.timer <= 0) {
    unit.pendingFire = null;
    executeAttack(ctx, unit, pending);
  }
}

export function executeAttack(
  ctx: CombatContext,
  unit: RuntimeUnit,
  pending: PendingFire,
): void {
  const { def } = unit;
  const activeStats = getActiveUnitStats(def, unit.isAltForm);

  if (pending.kind === 'ex' && def.ex) {
    const ex = def.ex;
    const totalShots = Math.max(1, ex.burstCount ?? 1);
    const weaponProfile = WEAPON_PROFILES[def.weaponType];
    const burst: ActiveBurst = {
      unitId: unit.id,
      team: unit.team,
      kind: ex.kind,
      shotsFired: 0,
      totalShots,
      pelletsPerShot: Math.max(1, ex.pelletsPerShot ?? 1),
      interval: Math.max(0.01, ex.burstInterval ?? 0.08),
      intervals: ex.burstIntervals ? [...ex.burstIntervals] : undefined,
      timer: 0,
      spreadAngle: ex.spreadAngle ?? 0,
      verticalSpread: ex.verticalSpread ?? 0,
      spreadPattern: ex.spreadPattern ?? 'sweep',
      damage: ex.damage,
      damageFalloff: ex.damageFalloff ? { ...ex.damageFalloff } : undefined,
      projectileSpeed: ex.projectileSpeed,
      projectileRadius: ex.projectileRadius,
      projectileLength: ex.projectileLength,
      projectileColor: ex.projectileColor,
      projectileShape: ex.projectileShape,
      muzzleScale: ex.muzzleScale,
      muzzleColor: ex.muzzleColor ?? weaponProfile.muzzleColor,
      muzzleHeight: ex.muzzleHeight ?? def.hitHeight,
      muzzleForward: ex.muzzleForward ?? def.radius + 0.5,
      muzzleNodeNames: ex.muzzleNodeNames
        ? [...ex.muzzleNodeNames]
        : ex.muzzleNodeName
          ? [ex.muzzleNodeName]
          : ex.kind === 'projectile' && def.muzzleNodeNames
            ? [...def.muzzleNodeNames]
            : ex.kind === 'projectile' && def.muzzleNodeName
              ? [def.muzzleNodeName]
              : undefined,
      impactEffect:
        ex.impactEffect ?? (ex.kind === 'arc_aoe' ? 'explosion' : weaponProfile.impactEffect),
      splashRadius: ex.splashRadius ?? (ex.kind === 'arc_aoe' ? 4.2 : 0),
      knockback: ex.knockback,
      stunDuration: ex.stunDuration ?? 0,
      range: ex.range ?? activeStats.range,
      baseAimPoint: { ...pending.aimPoint },
      baseAimX: pending.aimX,
      baseAimZ: pending.aimZ,
      targetId: pending.targetId,
    };

    fireBurstShot(ctx, unit, burst);
    burst.shotsFired = 1;
    if (burst.totalShots > 1) {
      burst.timer = getNextBurstInterval(burst, burst.shotsFired);
      ctx.activeBursts.push(burst);
    }

    if (ex.subVolleys && ex.subVolleys.length > 0) {
      enqueueSubVolleys(ctx, unit, pending, ex.subVolleys, activeStats);
    }

    if (ex.triggersAltForm && def.altForm) {
      unit.isAltForm = true;
      unit.altFormTimer = def.altForm.formDuration ?? 0;
      setAltFormVisual(unit.visual, true);
    }
    return;
  }

  if (def.attackKind === 'melee') {
    const isPossessed = unit.id === ctx.projectileCtx.getPossessedUnitId();
    let target: RuntimeUnit | null = null;
    if (isPossessed) {
      let bestDistSq = Infinity;
      for (const candidate of ctx.units) {
        if (!candidate.alive || candidate.team === unit.team) continue;
        const dx = candidate.x - unit.x;
        const dz = candidate.z - unit.z;
        const dist = Math.hypot(dx, dz);
        if (dist > activeStats.range + candidate.def.radius * 0.95) continue;
        const dot = dist > 1e-4 ? (dx * pending.aimX + dz * pending.aimZ) / dist : 1;
        if (dot < 0.15) continue;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          target = candidate;
        }
      }
    } else {
      target = findClosestLivingEnemyToPoint(
        ctx.units,
        unit.team,
        pending.aimPoint.x,
        pending.aimPoint.z,
      );
    }
    if (!target) return;
    const dx = target.x - unit.x;
    const dz = target.z - unit.z;
    const dist = Math.hypot(dx, dz);
    if (dist > activeStats.range + target.def.radius * 0.95) return;

    const dirX = isPossessed ? pending.aimX : dist > 1e-4 ? dx / dist : pending.aimX;
    const dirZ = isPossessed ? pending.aimZ : dist > 1e-4 ? dz / dist : pending.aimZ;
    applyDamage(ctx.projectileCtx, target, activeStats.damage, dirX, dirZ, activeStats.knockback);
    ctx.projectileCtx.effects.spawnImpact(
      activeStats.impactEffect,
      (unit.x + target.x) * 0.5,
      def.hitHeight,
      (unit.z + target.z) * 0.5,
      -dirX,
      0.2,
      -dirZ,
      activeStats.projectileColor,
      0.9,
    );
    return;
  }

  if (def.attackKind === 'projectile' || def.attackKind === 'arc_aoe') {
    const totalShots = Math.max(1, activeStats.burstCount);
    const burst: ActiveBurst = {
      unitId: unit.id,
      team: unit.team,
      kind: def.attackKind,
      shotsFired: 0,
      totalShots,
      pelletsPerShot: Math.max(1, activeStats.pelletsPerShot),
      interval: Math.max(0.01, activeStats.burstInterval),
      intervals: activeStats.burstIntervals ? [...activeStats.burstIntervals] : undefined,
      timer: 0,
      spreadAngle: activeStats.spreadAngle,
      verticalSpread: activeStats.verticalSpread,
      spreadPattern: activeStats.spreadPattern,
      damage: activeStats.damage,
      projectileSpeed: activeStats.projectileSpeed,
      projectileRadius: activeStats.projectileRadius,
      projectileLength: activeStats.projectileLength,
      projectileColor: activeStats.projectileColor,
      projectileShape: activeStats.projectileShape,
      muzzleScale: activeStats.muzzleScale,
      muzzleColor: activeStats.muzzleColor,
      muzzleHeight: def.muzzleHeight ?? def.hitHeight,
      muzzleForward: def.muzzleForward ?? def.radius + 0.5,
      muzzleNodeNames: def.muzzleNodeNames
        ? [...def.muzzleNodeNames]
        : def.muzzleNodeName
          ? [def.muzzleNodeName]
          : undefined,
      impactEffect: activeStats.impactEffect,
      splashRadius:
        def.attackKind === 'arc_aoe'
          ? (activeStats.splashRadius > 0 ? activeStats.splashRadius : 2.8)
          : activeStats.splashRadius,
      knockback: activeStats.knockback,
      stunDuration: 0,
      range: activeStats.range,
      baseAimPoint: { ...pending.aimPoint },
      baseAimX: pending.aimX,
      baseAimZ: pending.aimZ,
      targetId: pending.targetId,
    };

    fireBurstShot(ctx, unit, burst);
    burst.shotsFired = 1;
    if (burst.totalShots > 1) {
      burst.timer = getNextBurstInterval(burst, burst.shotsFired);
      ctx.activeBursts.push(burst);
    }

    if (activeStats.subVolleys.length > 0) {
      enqueueSubVolleys(ctx, unit, pending, activeStats.subVolleys, activeStats);
    }
  }
}

function enqueueSubVolleys(
  ctx: CombatContext,
  unit: RuntimeUnit,
  pending: PendingFire,
  subVolleys: readonly SubVolleyDef[],
  activeStats: ReturnType<typeof getActiveUnitStats>,
): void {
  const { def } = unit;
  for (const sub of subVolleys) {
    const subKind = sub.kind ?? 'projectile';
    const subBurst: ActiveBurst = {
      unitId: unit.id,
      team: unit.team,
      kind: subKind,
      shotsFired: 0,
      totalShots: Math.max(1, sub.burstCount),
      pelletsPerShot: Math.max(1, sub.pelletsPerShot ?? 1),
      interval: Math.max(0.01, sub.burstInterval),
      intervals: sub.burstIntervals ? [...sub.burstIntervals] : undefined,
      timer: Math.max(0, sub.startDelay ?? 0),
      spreadAngle: sub.spreadAngle ?? 0,
      verticalSpread: sub.verticalSpread ?? 0,
      spreadPattern: sub.spreadPattern ?? 'random',
      damage: sub.damage,
      projectileSpeed: sub.projectileSpeed ?? activeStats.projectileSpeed,
      projectileRadius: sub.projectileRadius ?? activeStats.projectileRadius,
      projectileLength: sub.projectileLength ?? activeStats.projectileLength,
      projectileColor: sub.projectileColor ?? activeStats.projectileColor,
      projectileShape: sub.projectileShape ?? 'default',
      muzzleScale: sub.muzzleScale ?? activeStats.muzzleScale,
      muzzleColor: sub.muzzleColor ?? activeStats.muzzleColor,
      muzzleHeight: def.hitHeight,
      muzzleForward: def.radius + 0.5,
      muzzleNodeNames: sub.muzzleNodeNames ? [...sub.muzzleNodeNames] : undefined,
      impactEffect: sub.impactEffect ?? activeStats.impactEffect,
      splashRadius: sub.splashRadius ?? (subKind === 'arc_aoe' ? 2.8 : 0),
      knockback: sub.knockback ?? 0,
      stunDuration: 0,
      range: sub.range ?? activeStats.range,
      baseAimPoint: { ...pending.aimPoint },
      baseAimX: pending.aimX,
      baseAimZ: pending.aimZ,
      targetId: pending.targetId,
      spawnOffsets: sub.spawnOffsets ? [...sub.spawnOffsets] : undefined,
    };

    if (subBurst.timer <= 0) {
      fireBurstShot(ctx, unit, subBurst);
      subBurst.shotsFired = 1;
      if (subBurst.totalShots > 1) {
        subBurst.timer = getNextBurstInterval(subBurst, subBurst.shotsFired);
        ctx.activeBursts.push(subBurst);
      }
    } else {
      ctx.activeBursts.push(subBurst);
    }
  }
}

function computeSpreadOffsets(
  pelletIndex: number,
  pelletsPerShot: number,
  shotIndex: number,
  totalShots: number,
  spreadAngle: number,
  verticalSpread: number,
  pattern: SpreadPattern,
): { yawOffset: number; pitchOffset: number } {
  if (spreadAngle <= 0 && verticalSpread <= 0) {
    return { yawOffset: 0, pitchOffset: 0 };
  }

  if (pattern === 'random') {
    return {
      yawOffset: (Math.random() - 0.5) * spreadAngle,
      pitchOffset: (Math.random() - 0.5) * verticalSpread,
    };
  }

  if (pattern === 'fan') {
    let yawOffset = 0;
    if (pelletsPerShot > 1) {
      // Avoid overlapping start/end pellets when configured as a full 360° ring.
      yawOffset =
        spreadAngle >= Math.PI * 2 - 1e-4
          ? (pelletIndex / pelletsPerShot) * Math.PI * 2
          : (pelletIndex / (pelletsPerShot - 1) - 0.5) * spreadAngle;
    }
    return {
      yawOffset,
      pitchOffset: verticalSpread > 0 ? (Math.random() - 0.5) * verticalSpread : 0,
    };
  }

  // 'sweep': smooth side-to-side sweep across spreadAngle across repeated shots.
  const t = totalShots > 1 ? shotIndex / (totalShots - 1) - 0.5 : 0;
  return {
    yawOffset: t * spreadAngle,
    pitchOffset: verticalSpread > 0 ? Math.sin(shotIndex * 1.9) * (verticalSpread * 0.5) : 0,
  };
}

function fireBurstShot(ctx: CombatContext, unit: RuntimeUnit, burst: ActiveBurst): void {
  const { def } = unit;

  // Refresh aim point if locked to a still-living AI target; possessed bursts keep raw aim.
  let aimPoint = burst.baseAimPoint;
  if (burst.targetId !== null) {
    const locked = ctx.units.find((u) => u.id === burst.targetId && u.alive);
    if (locked) {
      const toLockedX = locked.x - unit.x;
      const toLockedZ = locked.z - unit.z;
      // Keep tracking only while the target remains in front of the initial aim direction.
      if (toLockedX * burst.baseAimX + toLockedZ * burst.baseAimZ > 0.25) {
        aimPoint = {
          x: locked.x,
          y: burst.kind === 'arc_aoe' ? 0.1 : locked.def.hitHeight,
          z: locked.z,
        };
        burst.baseAimPoint = aimPoint;
      }
    }
  }

  for (let pelletIndex = 0; pelletIndex < burst.pelletsPerShot; pelletIndex += 1) {
    const { yawOffset, pitchOffset } = computeSpreadOffsets(
      pelletIndex,
      burst.pelletsPerShot,
      burst.shotsFired,
      burst.totalShots,
      burst.spreadAngle,
      burst.verticalSpread,
      burst.spreadPattern,
    );

    if (burst.kind === 'projectile') {
      const baseDx = aimPoint.x - unit.x;
      const baseDz = aimPoint.z - unit.z;
      const baseHoriz = Math.hypot(baseDx, baseDz);
      const aheadDot = baseDx * burst.baseAimX + baseDz * burst.baseAimZ;
      const targetInFront =
        burst.targetId === null ? aheadDot > 0.01 && unit.dashTimer <= 0 : aheadDot > 0.25;
      const aimX = targetInFront && baseHoriz > 1e-3 ? baseDx / baseHoriz : burst.baseAimX;
      const aimZ = targetInFront && baseHoriz > 1e-3 ? baseDz / baseHoriz : burst.baseAimZ;

      let startX: number;
      let startY: number;
      let startZ: number;
      let fallbackX = unit.x;
      let fallbackZ = unit.z;

      const hasSpawnOffsets = Boolean(burst.spawnOffsets && burst.spawnOffsets.length > 0);
      const nodeList = burst.muzzleNodeNames ?? (hasSpawnOffsets ? undefined : ['fire_01']);

      const shotSeq = burst.shotsFired * burst.pelletsPerShot + pelletIndex;
      if (nodeList && resolveMuzzleWorldPos(unit, nodeList, shotSeq, tmpMuzzlePos)) {
        startX = tmpMuzzlePos.x;
        startY = Math.max(0.1, tmpMuzzlePos.y);
        startZ = tmpMuzzlePos.z;
      } else if (hasSpawnOffsets && burst.spawnOffsets) {
        const offset = burst.spawnOffsets[burst.shotsFired % burst.spawnOffsets.length];
        const rightX = -aimZ;
        const rightZ = aimX;
        const forwardOff = offset.forward ?? 0;
        fallbackX = unit.x + rightX * offset.right;
        fallbackZ = unit.z + rightZ * offset.right;
        startX = fallbackX + aimX * forwardOff;
        startY = Math.max(0.25, unit.y + def.hitHeight + offset.up);
        startZ = fallbackZ + aimZ * forwardOff;
      } else {
        const muzzleOffset = burst.muzzleForward ?? def.muzzleForward ?? def.radius + 0.5;
        startX = unit.x + aimX * muzzleOffset;
        startY = Math.max(0.15, unit.y + (burst.muzzleHeight ?? def.muzzleHeight ?? def.hitHeight));
        startZ = unit.z + aimZ * muzzleOffset;
      }

      let dirX: number;
      let dirY: number;
      let dirZ: number;

      if (targetInFront) {
        let dx = aimPoint.x - startX;
        let dy = aimPoint.y - startY;
        let dz = aimPoint.z - startZ;

        if (dx * aimX + dz * aimZ < 0) {
          startX = fallbackX;
          startZ = fallbackZ;
          dx = aimPoint.x - startX;
          dy = aimPoint.y - startY;
          dz = aimPoint.z - startZ;
        }

        const dist = Math.hypot(dx, dy, dz) || 1;
        dirX = dx / dist;
        dirY = dy / dist;
        dirZ = dz / dist;
      } else {
        dirX = aimX;
        dirY = 0;
        dirZ = aimZ;
      }

      if (pelletIndex === 0) {
        const profile = WEAPON_PROFILES[def.weaponType];
        const muzzleScale = burst.muzzleScale ?? profile.muzzleScale;
        if (muzzleScale > 0) {
          ctx.projectileCtx.effects.spawnMuzzleFlash(
            startX,
            startY,
            startZ,
            dirX,
            dirY,
            dirZ,
            burst.muzzleColor ?? profile.muzzleColor,
            muzzleScale,
            burst.impactEffect,
          );
        }
      }

      // Rotate direction by horizontal yawOffset and add vertical pitchOffset.
      const cosY = Math.cos(yawOffset);
      const sinY = Math.sin(yawOffset);
      const rotX = dirX * cosY - dirZ * sinY;
      const rotZ = dirX * sinY + dirZ * cosY;
      dirX = rotX;
      dirZ = rotZ;
      dirY += pitchOffset;
      const norm = Math.hypot(dirX, dirY, dirZ) || 1;
      dirX /= norm;
      dirY /= norm;
      dirZ /= norm;

      const speed = Math.max(1, burst.projectileSpeed);
      const radius = burst.projectileRadius ?? 0.28;
      spawnProjectile(
        ctx.projectileCtx,
        {
          team: burst.team,
          kind: 'projectile',
          x: startX,
          y: startY,
          z: startZ,
          vx: dirX * speed,
          vy: dirY * speed,
          vz: dirZ * speed,
          gravity: 0,
          damage: burst.damage,
          damageFalloff: burst.damageFalloff,
          knockback: burst.knockback,
          splashRadius: burst.splashRadius,
          hitRadius: radius,
          stunDuration: burst.stunDuration,
          explosionColor: burst.projectileColor ?? 0x38bdf8,
          impactEffect: burst.impactEffect ?? WEAPON_PROFILES[def.weaponType].impactEffect,
          maxAge: Math.max(0.15, (burst.range * 1.1) / speed),
        },
        burst.projectileRadius,
        burst.projectileColor,
        burst.projectileLength,
        burst.projectileShape,
      );
      continue;
    }

    // arc_aoe shot
    let startX = unit.x;
    let startY = def.hitHeight + 0.55;
    let startZ = unit.z;
    if (
      burst.muzzleNodeNames &&
      burst.muzzleNodeNames.length > 0 &&
      resolveMuzzleWorldPos(unit, burst.muzzleNodeNames, burst.shotsFired, tmpMuzzlePos)
    ) {
      startX = tmpMuzzlePos.x;
      startY = Math.max(0.2, tmpMuzzlePos.y);
      startZ = tmpMuzzlePos.z;
    } else if (burst.spawnOffsets && burst.spawnOffsets.length > 0) {
      const offset = burst.spawnOffsets[burst.shotsFired % burst.spawnOffsets.length];
      const rightX = -burst.baseAimZ;
      const rightZ = burst.baseAimX;
      const forwardOff = offset.forward ?? 0;
      startX += rightX * offset.right + burst.baseAimX * forwardOff;
      startY = Math.max(0.25, unit.y + def.hitHeight + offset.up);
      startZ += rightZ * offset.right + burst.baseAimZ * forwardOff;
    }

    const baseDx = aimPoint.x - startX;
    const baseDz = aimPoint.z - startZ;
    const cosY = Math.cos(yawOffset);
    const sinY = Math.sin(yawOffset);
    const targetX = startX + (baseDx * cosY - baseDz * sinY);
    const targetZ = startZ + (baseDx * sinY + baseDz * cosY);
    const targetY = 0.1;

    const horizDist = Math.hypot(targetX - startX, targetZ - startZ);
    const speed = Math.max(2, burst.projectileSpeed);
    const flightTime = Math.max(0.2, Math.min(2.2, horizDist / speed));

    const vx = (targetX - startX) / flightTime;
    const vz = (targetZ - startZ) / flightTime;
    const vy = (targetY - startY + 0.5 * ARC_GRAVITY * flightTime * flightTime) / flightTime;
    const radius = burst.projectileRadius ?? 0.42;

    if (pelletIndex === 0 && burst.muzzleScale !== undefined && burst.muzzleScale > 0) {
      const profile = WEAPON_PROFILES[def.weaponType];
      ctx.projectileCtx.effects.spawnMuzzleFlash(
        startX,
        startY,
        startZ,
        burst.baseAimX,
        0.55,
        burst.baseAimZ,
        burst.muzzleColor ?? profile.muzzleColor,
        burst.muzzleScale,
      );
    }

    spawnProjectile(
      ctx.projectileCtx,
      {
        team: burst.team,
        kind: 'arc_aoe',
        x: startX,
        y: startY,
        z: startZ,
        vx,
        vy,
        vz,
        gravity: ARC_GRAVITY,
        damage: burst.damage,
        damageFalloff: burst.damageFalloff,
        knockback: burst.knockback,
        splashRadius: burst.splashRadius,
        hitRadius: radius,
        stunDuration: burst.stunDuration,
        explosionColor: burst.projectileColor ?? 0x6366f1,
        impactEffect: burst.impactEffect ?? 'explosion',
        maxAge: flightTime + 1.2,
      },
      burst.projectileRadius,
      burst.projectileColor,
    );
  }
}

export function stepBursts(ctx: CombatContext, dt: number): void {
  for (let i = ctx.activeBursts.length - 1; i >= 0; i -= 1) {
    const burst = ctx.activeBursts[i];
    const unit = ctx.units.find((u) => u.id === burst.unitId && u.alive);
    if (!unit || unit.stunTimer > 0) {
      ctx.activeBursts.splice(i, 1);
      continue;
    }

    burst.timer -= dt;
    while (burst.timer <= 0 && burst.shotsFired < burst.totalShots) {
      fireBurstShot(ctx, unit, burst);
      burst.shotsFired += 1;
      if (burst.shotsFired < burst.totalShots) {
        burst.timer += getNextBurstInterval(burst, burst.shotsFired);
      }
    }

    if (burst.shotsFired >= burst.totalShots) {
      ctx.activeBursts.splice(i, 1);
    }
  }
}