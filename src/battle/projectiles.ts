import * as THREE from 'three';
import type { EffectsManager } from '../effects';
import type {
  ActiveBurst,
  ExShieldDef,
  ProjectileShape,
  RuntimeProjectile,
  RuntimeUnit,
  Team,
} from '../types';
import { getActiveUnitStats } from '../units';
import {
  cancelExVisual,
  createProjectileVisual,
  disposeObject3D,
  launchDeathRagdoll,
  triggerHitShake,
} from '../visuals';
import { HALF_D, HALF_W, type KnockbackVel } from './constants';

export interface ProjectileContext {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  effects: EffectsManager;
  units: RuntimeUnit[];
  projectiles: RuntimeProjectile[];
  knockbacks: Map<number, KnockbackVel>;
  attackTriggeredIds: Set<number>;
  allocateProjectileId: () => number;
  removeBurstsForUnit: (unitId: number) => void;
  getPossessedUnitId: () => number | null;
  onPossessedStunned: () => void;
  onPossessedDied: () => void;
}

export function computeProjectileDamage(p: RuntimeProjectile): number {
  const falloff = p.damageFalloff;
  if (!falloff) return p.damage;

  const span = falloff.farDist - falloff.nearDist;
  const t =
    span <= 1e-6
      ? p.traveled <= falloff.nearDist
        ? 0
        : 1
      : THREE.MathUtils.clamp((p.traveled - falloff.nearDist) / span, 0, 1);
  const mult = THREE.MathUtils.lerp(falloff.nearMult, falloff.farMult, t);
  return p.damage * mult;
}

export function getActiveShield(unit: RuntimeUnit): ExShieldDef | undefined {
  if (!unit.isCastingEx || unit.stunTimer > 0) return undefined;
  const shield = unit.def.ex?.shield;
  if (!shield) return undefined;

  const animScale = Math.max(unit.def.ex?.animTimeScale ?? 1, 0.1);
  const start = Math.max(0, (shield.activeStart ?? 0) / animScale);
  if (unit.exElapsed < start) return undefined;

  if (shield.activeEnd !== undefined && unit.exElapsed > shield.activeEnd / animScale) {
    return undefined;
  }

  return shield;
}

export function findClosestLivingEnemyToPoint(
  units: readonly RuntimeUnit[],
  team: Team,
  x: number,
  z: number,
): RuntimeUnit | null {
  let best: RuntimeUnit | null = null;
  let bestDistSq = Infinity;
  for (const u of units) {
    if (!u.alive || u.team === team) continue;
    const dx = u.x - x;
    const dz = u.z - z;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = u;
    }
  }
  return best;
}

export function hasCombatTargetInRange(
  unit: RuntimeUnit,
  units: readonly RuntimeUnit[],
  activeBursts: readonly ActiveBurst[],
): boolean {
  if (unit.def.isDummy) return false;
  if (unit.pendingFire !== null) return true;
  for (const burst of activeBursts) {
    if (burst.unitId === unit.id) return true;
  }

  const activeStats = getActiveUnitStats(unit.def, unit.isAltForm);
  if (activeStats.range <= 0) return false;

  for (const candidate of units) {
    if (!candidate.alive || candidate.team === unit.team) continue;
    const dx = candidate.x - unit.x;
    const dz = candidate.z - unit.z;
    const maxDist = activeStats.range + candidate.def.radius + 0.5;
    if (dx * dx + dz * dz <= maxDist * maxDist) return true;
  }
  return false;
}

export function applySeparation(units: readonly RuntimeUnit[]): void {
  for (let i = 0; i < units.length; i += 1) {
    const a = units[i];
    if (!a.alive) continue;
    for (let j = i + 1; j < units.length; j += 1) {
      const b = units[j];
      if (!b.alive) continue;

      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const minDist = a.def.radius + b.def.radius + 0.14;
      const distSq = dx * dx + dz * dz;
      if (distSq >= minDist * minDist) continue;

      const dist = Math.sqrt(distSq);
      const nx = dist > 1e-4 ? dx / dist : Math.cos(a.id + b.id);
      const nz = dist > 1e-4 ? dz / dist : Math.sin(a.id + b.id);
      const overlap = minDist - dist;

      const invA = 1 / Math.max(0.5, a.def.mass);
      const invB = 1 / Math.max(0.5, b.def.mass);
      const total = invA + invB;
      const pushA = (overlap * invA) / total;
      const pushB = (overlap * invB) / total;

      a.x -= nx * pushA;
      a.z -= nz * pushA;
      b.x += nx * pushB;
      b.z += nz * pushB;
    }
  }
}

export function applyStun(ctx: ProjectileContext, target: RuntimeUnit, duration: number): void {
  if (!target.alive || duration <= 0) return;
  target.stunTimer = Math.max(target.stunTimer, duration);
  target.pendingFire = null;
  ctx.attackTriggeredIds.delete(target.id);
  ctx.removeBurstsForUnit(target.id);
  target.dashDelayTimer = 0;
  target.dashTimer = 0;
  target.dashSpeed = 0;
  target.isCastingEx = false;
  target.exElapsed = 0;
  cancelExVisual(target.visual);
  if (target.id === ctx.getPossessedUnitId()) {
    ctx.onPossessedStunned();
  }
}

export function applyDamage(
  ctx: ProjectileContext,
  target: RuntimeUnit,
  amount: number,
  dirX: number,
  dirZ: number,
  knockback: number,
): void {
  if (!target.alive) return;

  const impulse = knockback / Math.max(target.def.mass, 0.1);
  target.hp -= amount;
  target.lastHitDirX = dirX;
  target.lastHitDirZ = dirZ;
  target.lastHitForce = impulse;

  const kb = ctx.knockbacks.get(target.id);
  if (kb) {
    kb.x += dirX * impulse;
    kb.z += dirZ * impulse;
    if (impulse >= 4.2) {
      kb.y = Math.max(kb.y, Math.min(5.2, 1.3 + impulse * 0.28));
    }
  }

  triggerHitShake(target.visual, 0.08 + impulse * 0.015);

  if (target.hp <= 0) {
    const carriedVy = kb ? Math.max(0, kb.y) : 0;
    if (kb) {
      kb.x = 0;
      kb.y = 0;
      kb.z = 0;
    }
    target.hp = 0;
    target.alive = false;
    target.stunTimer = 0;
    target.dashDelayTimer = 0;
    target.dashTimer = 0;
    target.dashSpeed = 0;
    target.isCastingEx = false;
    target.exElapsed = 0;
    target.pendingFire = null;
    ctx.attackTriggeredIds.delete(target.id);
    ctx.removeBurstsForUnit(target.id);
    cancelExVisual(target.visual);
    if (target.id === ctx.getPossessedUnitId()) {
      ctx.onPossessedDied();
    }
    target.ragdoll = launchDeathRagdoll(target, dirX, dirZ, impulse, carriedVy);
  }
}

export function spawnProjectile(
  ctx: ProjectileContext,
  params: Omit<RuntimeProjectile, 'id' | 'age' | 'traveled' | 'mesh'>,
  visualRadius?: number,
  visualColor?: number,
  visualLength?: number,
  visualShape?: ProjectileShape,
): void {
  const mesh = createProjectileVisual(
    params.kind,
    params.team,
    visualRadius,
    visualColor,
    visualLength,
    visualShape,
  );
  mesh.position.set(params.x, params.y, params.z);
  if (
    params.kind === 'projectile' &&
    (visualLength !== undefined || visualShape === 'missile')
  ) {
    mesh.lookAt(params.x + params.vx, params.y + params.vy, params.z + params.vz);
  }
  ctx.scene.add(mesh);

  ctx.projectiles.push({
    ...params,
    id: ctx.allocateProjectileId(),
    age: 0,
    traveled: 0,
    mesh,
  });
}

function tryReflectProjectile(
  ctx: ProjectileContext,
  target: RuntimeUnit,
  p: RuntimeProjectile,
): boolean {
  const shield = getActiveShield(target);
  if (!shield || p.ricocheted || p.kind !== 'projectile' || p.splashRadius > 0) {
    return false;
  }

  const origVx = p.vx;
  const origVz = p.vz;
  const origHorizSpeed = Math.hypot(origVx, origVz);
  if (origHorizSpeed < 1e-4) return false;

  // 정면 판정: 유닛 정면 벡터(sin(yaw), cos(yaw))와 탄환 진행 방향의 내적
  const fwdX = Math.sin(target.yaw);
  const fwdZ = Math.cos(target.yaw);
  const dot = (fwdX * origVx + fwdZ * origVz) / origHorizSpeed;
  const frontCos = shield.frontCos ?? 0.26;
  if (dot > -frontCos) return false;

  // 전방 부채꼴 랜덤 반사 방향 계산 (살짝 위로 띄워 바닥에 바로 박히지 않게 조정)
  const spread = shield.spreadAngle ?? Math.PI / 2;
  const bounceYaw = target.yaw + (Math.random() - 0.5) * spread;
  let dirX = Math.sin(bounceYaw);
  let dirZ = Math.cos(bounceYaw);
  let dirY = (Math.random() - 0.5) * (shield.verticalSpread ?? 0.16) + 0.04;
  const norm = Math.hypot(dirX, dirY, dirZ) || 1;
  dirX /= norm;
  dirY /= norm;
  dirZ /= norm;

  const totalSpeed = Math.hypot(p.vx, p.vy, p.vz) || origHorizSpeed;
  const hitDamage = computeProjectileDamage(p);
  const blockedDmg = hitDamage * (shield.blockedDamageMultiplier ?? 0);
  const blockedKb = p.knockback * (shield.blockedKnockbackMultiplier ?? 0.25);

  // 반사 탄 상태 갱신 (팀 전환 + 재반사 방지 + 스턴 제거 + 수명 재설정)
  // p.traveled와 p.damageFalloff는 초기화하지 않고 유지해 반사 후에도 누적 이동거리 기준으로 배율 계산
  p.team = target.team;
  p.ricocheted = true;
  p.damage *= shield.reflectDamageMultiplier ?? 0.3;
  p.knockback *= shield.reflectKnockbackMultiplier ?? 0.4;
  p.stunDuration = 0;
  p.vx = dirX * totalSpeed;
  p.vy = dirY * totalSpeed;
  p.vz = dirZ * totalSpeed;

  const pushDist = target.def.radius + p.hitRadius + 0.1;
  p.x = target.x + dirX * pushDist;
  p.z = target.z + dirZ * pushDist;
  p.age = 0;
  p.maxAge = Math.max(0.25, (shield.reflectRange ?? 10) / totalSpeed);
  p.mesh.position.set(p.x, p.y, p.z);
  p.mesh.lookAt(p.x + p.vx, p.y + p.vy, p.z + p.vz);

  // 도탄 방향 스파크 플래시
  ctx.effects.spawnMuzzleFlash(p.x, p.y, p.z, dirX, dirY, dirZ, 0x7dd3fc, 0.5);

  // 방패 막을 때의 피해/밀림 (원래 탄 진행 방향으로 살짝만 밀림)
  if (blockedDmg > 0 || blockedKb > 0) {
    applyDamage(
      ctx,
      target,
      blockedDmg,
      origVx / origHorizSpeed,
      origVz / origHorizSpeed,
      blockedKb,
    );
  } else {
    triggerHitShake(target.visual, 0.03);
  }
  return true;
}

function detonateSplash(ctx: ProjectileContext, p: RuntimeProjectile): void {
  const baseDamage = computeProjectileDamage(p);
  const expY = Math.max(0.22, p.y);
  if (p.impactEffect === 'flame') {
    ctx.effects.spawnImpact(
      'flame',
      p.x,
      expY,
      p.z,
      0,
      1,
      0,
      p.explosionColor,
      Math.max(0.8, p.splashRadius),
    );
  } else {
    ctx.effects.spawnExplosion(p.x, expY, p.z, p.splashRadius, p.explosionColor, 0.44);
    const shakeIntensity = Math.min(0.85, 0.2 + p.splashRadius * 0.11);
    ctx.effects.addCameraShake(p.x, expY, p.z, shakeIntensity, ctx.camera.position);
  }

  for (const target of ctx.units) {
    if (!target.alive || target.team === p.team) continue;
    const dx = target.x - p.x;
    const dz = target.z - p.z;
    const dist = Math.hypot(dx, dz);
    const effectiveRadius = p.splashRadius + target.def.radius * 0.45;
    if (dist > effectiveRadius) continue;

    const proximity = 1 - Math.min(1, dist / effectiveRadius);
    const damageScale = 0.35 + 0.65 * proximity;
    const knockbackScale = 0.45 + 0.55 * proximity;
    const dirX = dist > 1e-4 ? dx / dist : Math.cos(Math.random() * Math.PI * 2);
    const dirZ = dist > 1e-4 ? dz / dist : Math.sin(Math.random() * Math.PI * 2);
    const activeShield = getActiveShield(target);
    const splashDmgMult = activeShield ? (activeShield.splashDamageMultiplier ?? 0.5) : 1;
    const splashKbMult = activeShield ? (activeShield.splashKnockbackMultiplier ?? 0.5) : 1;
    applyDamage(
      ctx,
      target,
      baseDamage * damageScale * splashDmgMult,
      dirX,
      dirZ,
      p.knockback * knockbackScale * splashKbMult,
    );
    if (p.stunDuration > 0) {
      applyStun(ctx, target, p.stunDuration);
    }
  }
}

export function stepProjectiles(ctx: ProjectileContext, dt: number): void {
  for (let i = ctx.projectiles.length - 1; i >= 0; i -= 1) {
    const p = ctx.projectiles[i];
    const prevX = p.x;
    const prevY = p.y;
    const prevZ = p.z;

    p.age += dt;
    p.vy -= p.gravity * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z += p.vz * dt;
    const segX = p.x - prevX;
    const segY = p.y - prevY;
    const segZ = p.z - prevZ;
    const fullStepDist = Math.hypot(segX, segY, segZ);

    p.mesh.position.set(p.x, p.y, p.z);
    if (p.mesh.userData.growIn) {
      p.mesh.scale.z = Math.min(1, 0.22 + (p.age / 0.065) * 0.78);
    }

    let remove = p.age >= p.maxAge || Math.abs(p.x) > HALF_W + 6 || Math.abs(p.z) > HALF_D + 6;

    if (!remove && p.kind === 'projectile') {
      const segLenSq = segX * segX + segZ * segZ;
      let bestTarget: RuntimeUnit | null = null;
      let bestT = Infinity;
      let bestX = p.x;
      let bestY = p.y;
      let bestZ = p.z;

      for (const target of ctx.units) {
        if (!target.alive || target.team === p.team) continue;
        let t = 0;
        if (segLenSq > 1e-8) {
          t = ((target.x - prevX) * segX + (target.z - prevZ) * segZ) / segLenSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
        }
        if (t >= bestT) continue;

        const closestX = prevX + segX * t;
        const closestZ = prevZ + segZ * t;
        const dx = target.x - closestX;
        const dz = target.z - closestZ;
        const horizSq = dx * dx + dz * dz;
        const hitR = target.def.radius + p.hitRadius;
        const closestY = prevY + (p.y - prevY) * t;
        const targetCenterY = target.y + target.def.hitHeight;
        if (horizSq <= hitR * hitR && Math.abs(closestY - targetCenterY) <= target.def.hitHeight + 0.5) {
          bestTarget = target;
          bestT = t;
          bestX = closestX;
          bestY = closestY;
          bestZ = closestZ;
        }
      }

      if (bestTarget) {
        p.traveled += Math.hypot(bestX - prevX, bestY - prevY, bestZ - prevZ);
        p.x = bestX;
        p.y = bestY;
        p.z = bestZ;
        p.mesh.position.set(p.x, p.y, p.z);

        if (p.splashRadius > 0) {
          detonateSplash(ctx, p);
          remove = true;
        } else if (tryReflectProjectile(ctx, bestTarget, p)) {
          // 도탄 성공: 탄환 유지(remove = false), traveled는 리셋하지 않고 계속 누적
        } else {
          const speed = Math.hypot(p.vx, p.vz) || 1;
          applyDamage(
            ctx,
            bestTarget,
            computeProjectileDamage(p),
            p.vx / speed,
            p.vz / speed,
            p.knockback,
          );
          if (p.stunDuration > 0) {
            applyStun(ctx, bestTarget, p.stunDuration);
          }
          const velLen = Math.hypot(p.vx, p.vy, p.vz) || 1;
          const impactSize =
            p.impactEffect === 'beam'
              ? 1.15
              : p.impactEffect === 'flame'
                ? 1.0
                : p.impactEffect === 'dark_magenta'
                  ? 1.25
                  : Math.max(0.75, p.hitRadius * 6.5);
          ctx.effects.spawnImpact(
            p.impactEffect,
            p.x,
            p.y,
            p.z,
            -p.vx / velLen,
            -p.vy / velLen,
            -p.vz / velLen,
            p.explosionColor,
            impactSize,
          );
          remove = true;
        }
      } else {
        p.traveled += fullStepDist;
      }

      if (!remove && p.splashRadius > 0 && p.y <= 0.16 && p.vy <= 0) {
        detonateSplash(ctx, p);
        remove = true;
      } else if (!remove && p.y <= 0.05 && p.vy < 0) {
        const velLen = Math.hypot(p.vx, p.vy, p.vz) || 1;
        ctx.effects.spawnImpact(
          p.impactEffect,
          p.x,
          0.05,
          p.z,
          -p.vx / velLen,
          -p.vy / velLen,
          -p.vz / velLen,
          p.explosionColor,
          Math.max(0.55, p.hitRadius * 4.5),
        );
        remove = true;
      }
    } else if (!remove && p.kind === 'arc_aoe') {
      p.traveled += fullStepDist;
      if (p.y <= 0.16 && p.vy < 0) {
        detonateSplash(ctx, p);
        remove = true;
      }
    }

    if (remove) {
      ctx.scene.remove(p.mesh);
      disposeObject3D(p.mesh);
      ctx.projectiles.splice(i, 1);
    }
  }
}