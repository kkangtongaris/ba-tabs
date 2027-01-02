import type { RuntimeUnit, UnitCommand } from './types';
import { getActiveUnitStats } from './units';

const IDLE_COMMAND: UnitCommand = {
  moveX: 0,
  moveZ: 0,
  aimX: 0,
  aimZ: 1,
  attack: false,
  castEx: false,
};

function findNearestEnemy(unit: RuntimeUnit, allUnits: readonly RuntimeUnit[]): RuntimeUnit | null {
  let best: RuntimeUnit | null = null;
  let bestDistSq = Infinity;

  for (const candidate of allUnits) {
    if (!candidate.alive || candidate.team === unit.team) continue;
    const dx = candidate.x - unit.x;
    const dz = candidate.z - unit.z;
    const distSq = dx * dx + dz * dz;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      best = candidate;
    }
  }

  return best;
}

// Pure AI command provider: strictly driven by UnitDef / altForm fields, never unit IDs.
export function computeAiCommand(
  unit: RuntimeUnit,
  allUnits: readonly RuntimeUnit[],
): UnitCommand {
  if (!unit.alive || unit.stunTimer > 0) return IDLE_COMMAND;

  const target = findNearestEnemy(unit, allUnits);
  if (!target) {
    return {
      moveX: 0,
      moveZ: 0,
      aimX: Math.sin(unit.yaw),
      aimZ: Math.cos(unit.yaw),
      attack: false,
      castEx: false,
    };
  }

  const dx = target.x - unit.x;
  const dz = target.z - unit.z;
  const dist = Math.hypot(dx, dz);
  const aimX = dist > 1e-4 ? dx / dist : 0;
  const aimZ = dist > 1e-4 ? dz / dist : 1;

  const activeStats = getActiveUnitStats(unit.def, unit.isAltForm);
  const effectiveRange =
    unit.def.attackKind === 'melee'
      ? activeStats.range + target.def.radius * 0.5
      : activeStats.range;

  const aimY = unit.def.attackKind === 'arc_aoe' ? 0.1 : target.def.hitHeight;
  const aimPoint = { x: target.x, y: aimY, z: target.z };

  // Stop moving and hold aim while an EX animation is casting.
  if (unit.isCastingEx) {
    return {
      moveX: 0,
      moveZ: 0,
      aimX,
      aimZ,
      aimPoint,
      attack: false,
      castEx: false,
    };
  }

  const ex = unit.def.ex;
  const exRange = ex ? (ex.range ?? activeStats.range) : 0;
  const customExCastRange = ex?.aiCastRange;
  const exCastRange =
    customExCastRange !== undefined
      ? Math.min(exRange, Math.max(customExCastRange, unit.def.radius + target.def.radius + 0.4))
      : exRange;
  const exReady = Boolean(ex && unit.exCooldown <= 0);
  const shouldCastEx = exReady && dist <= exCastRange;

  let moveX = 0;
  let moveZ = 0;

  // Approach until inside preferred range; backpedal when closer than preferredMinRangeRatio.
  const minRatio = unit.def.preferredMinRangeRatio;
  const maxRatio = unit.def.preferredMaxRangeRatio ?? 0.94;
  let approachDist = effectiveRange * maxRatio;

  if (exReady && customExCastRange !== undefined && exCastRange < approachDist) {
    approachDist = exCastRange * 0.94;
  }

  if (dist > approachDist) {
    moveX = aimX;
    moveZ = aimZ;
  } else if (minRatio !== undefined && dist < effectiveRange * minRatio) {
    moveX = -aimX * 0.72;
    moveZ = -aimZ * 0.72;
  }

  return {
    moveX,
    moveZ,
    aimX,
    aimZ,
    aimPoint,
    attack: !shouldCastEx && dist <= effectiveRange,
    castEx: shouldCastEx,
  };
}