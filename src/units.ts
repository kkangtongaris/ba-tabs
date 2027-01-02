import type { SpreadPattern, UnitDef, ProjectileShape, SubVolleyDef } from './types';
import { WEAPON_PROFILES, type ImpactEffectKind } from './weaponProfiles';

const SG = WEAPON_PROFILES.SG;
const MG = WEAPON_PROFILES.MG;
const AR = WEAPON_PROFILES.AR;

export const UNIT_DEFS: readonly UnitDef[] = [
  {
    id: 'dummy',
    label: '허수아비',
    weaponType: 'SG',
    attackKind: SG.attackKind,
    maxHp: 500000,
    damage: 0,
    range: 0,
    preferredMinRangeRatio: SG.preferredMinRangeRatio,
    speed: 0,
    radius: 0.65,
    hitHeight: 1.0,
    attackCooldown: 99,
    fireDelay: 0,
    projectileSpeed: SG.projectileSpeed,
    knockback: 0,
    mass: 8, // 넉백 반응 보려면 1.5, 아예 안 밀리게 하려면 999
    isDummy: true,
  },
  {
    id: 'hoshino',
    label: '호시노',
    weaponType: 'SG',
    attackKind: SG.attackKind,
    maxHp: 100000,
    damage: 2000,
    range: SG.defaultRange,
    preferredMinRangeRatio: SG.preferredMinRangeRatio,
    speed: 8,
    radius: 0.72,
    hitHeight: 1.0,
    attackCooldown: 1.25,
    fireDelay: 0.22,
    projectileSpeed: SG.projectileSpeed,
    projectileShape: 'shotgun_blast',
    knockback: 0.3,
    mass: 3.0,
    verticalSpread: 0.04,
    spreadPattern: 'fan',
    hiddenMeshes: ['Hoshino_Original_Shield_Weapon_1'],
    exShowMeshes: ['Hoshino_Original_Shield_Weapon_1'],
    modelPath: './models/Hoshino.glb',
    modelHeight: 1.65,
    modelYawOffset: 0,
    anims: {
      idle: 'Normal_Idle',
      move: 'Move_Ing',
      attack: 'Normal_Attack_Ing',
      ex: 'Exs',
      stun: 'Vital_Panic',
    },
    ex: {
      kind: 'projectile',
      exAura: 'hoshino_ex',
      cooldown: 20,
      damage: 2000,
      projectileSpeed: 22,
      splashRadius: 0,
      knockback: 2,
      range: SG.defaultRange + 0.5,
      projectileRadius: 0.16,
      projectileLength: 0.9,
      projectileColor: 0xf97316,
      projectileShape: 'shotgun_blast',
      muzzleScale: 1.15,
      muzzleColor: 0xfde047,
      pelletsPerShot: 5,
      spreadAngle: 0.785,
      verticalSpread: 0.03,
      spreadPattern: 'fan',
      dashDelay: 1.2,
      dashDuration: 2.8,
      dashSpeed: 1.6,
      stunDuration: 1.6,
      // --- 영상(1x) 프레임 기준 타이밍 ---
      animTimeScale: 1,
      fireDelay: 1.8,
      burstCount: 5,
      burstInterval: 0.895,
      burstIntervals: [1.0, 0.5, 0.6, 1.48],
      // 00:12.5 시전 기준 발사: 1.80, 2.80, 3.30, 3.90, 5.38
      shield: {
        activeStart: 0.2,                // EX 발동 0.2초부터 적용
        activeEnd: 6.5,                  // EX 발동 6.5초까지 적용
        frontCos: 0.26,                  // 정면 ±75°
        spreadAngle: Math.PI / 2,        // 전방 ±45° 랜덤 도탄
        verticalSpread: 0.16,
        reflectDamageMultiplier: 0.3,    // 반사 피해 30%
        reflectKnockbackMultiplier: 0.4, // 반사 넉백 40%
        reflectRange: 10,                // 반사 탄 비행 거리
        blockedDamageMultiplier: 0,      // 직사탄 정면 완전 방어 (살짝 깎고 싶으면 0.2)
        blockedKnockbackMultiplier: 0.25,
        splashDamageMultiplier: 0.5,     // 곡사 폭발 피해 50% 경감
        splashKnockbackMultiplier: 0.5,
      },
    },
  },
  {
    id: 'hina',
    label: '히나',
    weaponType: 'MG',
    attackKind: MG.attackKind,
    maxHp: 100000,
    damage: 1000,
    range: MG.defaultRange,
    preferredMinRangeRatio: MG.preferredMinRangeRatio,
    speed: 10,
    radius: 0.52,
    hitHeight: 0.95,
    muzzleHeight: 0.5,
    muzzleForward: 0.9,
    attackCooldown: 0.95,
    fireDelay: 0.14,
    projectileSpeed: MG.projectileSpeed,
    knockback: 0.05,
    mass: 1.0,
    burstCount: 7,
    burstInterval: 0.085,
    verticalSpread: 0.02,
    projectileRadius: 0.04,
    projectileLength: 0.5,
    projectileColor: 0xfb923c,
    projectileShape: 'tracer',
    muzzleScale: 0.72,
    muzzleColor: 0xfde047,
    impactEffect: 'mg_spark',
    modelPath: './models/Hina.glb',
    modelHeight: 1.55,
    modelYawOffset: 0,
    anims: {
      idle: 'Normal_Idle',
      move: 'Move_Ing',
      attack: 'Normal_Attack_Ing',
      ex: 'Exs',
      stun: 'Vital_Panic',
    },
    ex: {
      kind: 'projectile',
      cooldown: 10,
      damage: 500, // 총량 유지 (140발 × 1.5 = 210)
      projectileSpeed: 30,
      splashRadius: 0,
      knockback: 0.8, // 한 번 발사당 2.6 유지 (4발 × 0.65)
      range: 16,
      projectileRadius: 0.14,
      projectileLength: 3.4, // 긴 검은 창/바늘 형태
      projectileColor: 0xd946ef,
      projectileShape: 'dark_lance',
      muzzleScale: 1.35,
      muzzleColor: 0xe879f9,
      impactEffect: 'dark_magenta',
      exAura: 'dark_magenta',
      pelletsPerShot: 4, // 2 → 4 (총 70발 → 140발)
      spreadAngle: Math.PI / 6, // 30도 (-15° ~ +15° 랜덤)
      verticalSpread: 0.03,
      spreadPattern: 'random',
      // --- timing-tool.html 복붙 구간 ---
      animTimeScale: 1,
      fireDelay: 1.3,
      burstCount: 35,
      burstInterval: 0.1, // 1.3 + 34 * 0.1 = 4.7초
    },
  },
  {
    id: 'shiroko_terror',
    label: '시로코*테러',
    weaponType: 'AR',
    attackKind: AR.attackKind,
    maxHp: 100000,
    damage: 1000,
    range: AR.defaultRange,
    preferredMinRangeRatio: AR.preferredMinRangeRatio,
    speed: 12,
    radius: 0.58,
    hitHeight: 0.9,
    muzzleHeight: 0.7,
    muzzleForward: 0.4,
    attackCooldown: 0.72,
    fireDelay: 0.14,
    projectileSpeed: AR.projectileSpeed,
    knockback: 0.05,
    mass: 1.2,
    burstCount: 3,
    burstInterval: 0.09,
    projectileRadius: 0.045,
    projectileLength: 0.65,
    projectileColor: 0xfb923c,
    projectileShape: 'tracer',
    muzzleScale: 0.7,
    muzzleColor: 0xfde047,
    impactEffect: 'mg_spark',
    modelPath: './models/ShirokoTerror.glb',
    modelHeight: 1.65,
    modelYawOffset: 0,
    anims: {
      idle: 'Normal01_Idle',
      move: 'Normal01_Move_Ing',
      attack: 'Normal01_Attack_Ing',
      ex: ['Exs04', 'Public02'],
      stun: 'Normal01_Vital_Panic',
    },
    ex: {
      kind: 'arc_aoe',
      cooldown: 30,
      damage: 50000,
      projectileSpeed: 23,
      splashRadius: 4.8,
      knockback: 30.0,
      range: 16,
      projectileRadius: 0.22,
      projectileColor: 0x38bdf8,
      muzzleScale: 0.75,
      muzzleColor: 0x7dd3fc,
      impactEffect: 'explosion',
      exAura: 'dark_cyan',
      triggersAltForm: true,
      subVolleys: [
        {
          startDelay: 0.05,
          burstCount: 9,
          burstInterval: 0.075,
          damage: 2000,
          knockback: 0.05,
          spreadAngle: 0.14,
          verticalSpread: 0.05,
          spreadPattern: 'random',
          projectileRadius: 0.08,
          projectileLength: 1.9,
          projectileColor: 0x38bdf8,
          projectileShape: 'missile',
          muzzleScale: 0.52,
          muzzleColor: 0xbae6fd,
          impactEffect: 'beam',
          muzzleNodeNames: ['dron_fire_01', 'dron_fire_02'],
          spawnOffsets: [
            { right: -1.2, up: 0.3, forward: 0.1 },
          ],
        },
      ],
      // --- timing-tool.html 복붙 구간 ---
      animTimeScale: 1,
      fireDelay: 1.565,
      burstCount: 1,
    },
    altForm: {
      formDuration: 40,
      anims: {
        idle: 'Normal02_Idle',
        move: 'Normal02_Move_Ing',
        attack: 'Normal02_Attack_Ing',
        ex: ['Exs04', 'Public02'],
        stun: 'Normal02_Vital_Panic',
      },
      attackCooldown: 1.05,
      burstCount: 6,
      projectileRadius: 0.045,
      projectileLength: 0.65,
      projectileColor: 0xfb923c,
      projectileShape: 'tracer',
      muzzleScale: 0.7,
      muzzleColor: 0xfde047,
      impactEffect: 'mg_spark',
      subVolleys: [
        {
          startDelay: 0.08,
          burstCount: 9,
          burstInterval: 0.075,
          damage: 2000,
          knockback: 0.05,
          spreadAngle: 0.14,
          verticalSpread: 0.05,
          spreadPattern: 'random',
          projectileRadius: 0.08,
          projectileLength: 1.9,
          projectileColor: 0x38bdf8,
          projectileShape: 'missile',
          muzzleScale: 0.52,
          muzzleColor: 0xbae6fd,
          impactEffect: 'beam',
          muzzleNodeNames: ['dron_fire_01', 'dron_fire_02'],
          spawnOffsets: [
            { right: -1.2, up: 0.3, forward: 0.1 },
          ],
        },
      ],
    },
  },
  {
    id: 'neru',
    label: '네루',
    weaponType: 'SMG',
    attackKind: 'projectile',
    maxHp: 100000,
    damage: 1000,
    range: 7.5,
    preferredMinRangeRatio: 0.25, // 1.875m 미만이면 뒤로 빠짐
    preferredMaxRangeRatio: 0.36, // 2.7m까지 파고듦 (0.25보다 넉넉히 커서 떨림 방지)
    speed: 10,
    radius: 0.62,
    hitHeight: 0.92,
    attackCooldown: 1.0,
    fireDelay: 0.18,
    burstCount: 6,
    burstInterval: 0.075,
    projectileSpeed: 30,
    projectileShape: 'tracer',
    knockback: 0.01,
    mass: 1.4,
    verticalSpread: 0.04,
    spreadPattern: 'random',
    modelPath: './models/Neru.glb',
    muzzleNodeNames: ['fire_01', 'fire_02'],
    modelHeight: 1.46,
    modelYawOffset: 0,
    anims: {
      idle: 'Normal_Idle',
      move: 'Move_Ing',
      attack: 'Normal_Attack_Ing',
      ex: 'Exs',
      stun: 'Vital_Panic',
    },
    ex: {
      kind: 'projectile',
      exAura: 'neru_ex',
      cooldown: 10,
      damage: 1000,
      projectileSpeed: 34,
      splashRadius: 0,
      knockback: 0.01,
      range: 9.0,
      aiCastRange: 2.8, // 중심 거리 2.8m 이내까지 붙었을 때 EX 시전 (총구 기준 nearDist 2.5m 안쪽)
      projectileRadius: 0.14,
      projectileLength: 1.45,
      projectileColor: 0xf59e0b,
      projectileShape: 'tracer',
      muzzleScale: 0.0, // neru_ex 내부에 쌍권총 전용 머즐 리그가 들어있어 기본 플래시는 0 권장
      muzzleColor: 0xfde047,
      muzzleNodeNames: ['fire_01', 'fire_02'],
      pelletsPerShot: 1,
      spreadAngle: 0.14,
      verticalSpread: 0.05,
      spreadPattern: 'random',
      damageFalloff: {
        nearDist: 2.5,
        farDist: 7.5,
        nearMult: 1.5,
        farMult: 0.55,
      },
      // --- 영상(1x) 프레임 기준 타이밍 ---
      animTimeScale: 1,
      fireDelay: 0.75,
      burstCount: 60,
      burstInterval: 0.044,
      // 시전 0.00 → 회전 베기 ~0.55 → 사격 0.75~3.35(60타) → 잔상 종료 3.81
    },
  },
];

export interface ActiveUnitStats {
  damage: number;
  attackCooldown: number;
  range: number;
  splashRadius: number;
  knockback: number;
  projectileSpeed: number;
  projectileRadius: number;
  projectileLength: number;
  projectileColor: number;
  muzzleScale: number;
  muzzleColor: number;
  pelletsPerShot: number;
  spreadAngle: number;
  verticalSpread: number;
  spreadPattern: SpreadPattern;
  burstCount: number;
  burstInterval: number;
  burstIntervals?: number[];
  impactEffect: ImpactEffectKind;
  speed: number;
  projectileShape: ProjectileShape;
  subVolleys: SubVolleyDef[];
}

export function getActiveUnitStats(def: UnitDef, isAltForm: boolean): ActiveUnitStats {
  const profile = WEAPON_PROFILES[def.weaponType];
  const alt = isAltForm ? def.altForm : undefined;
  return {
    damage: alt?.damage ?? def.damage,
    attackCooldown: alt?.attackCooldown ?? def.attackCooldown,
    range: alt?.range ?? def.range,
    splashRadius: alt?.splashRadius ?? def.splashRadius ?? profile.splashRadius,
    knockback: alt?.knockback ?? def.knockback,
    projectileSpeed: alt?.projectileSpeed ?? def.projectileSpeed,
    projectileRadius: alt?.projectileRadius ?? def.projectileRadius ?? profile.projectileRadius,
    projectileLength: alt?.projectileLength ?? def.projectileLength ?? profile.projectileLength,
    projectileColor: alt?.projectileColor ?? def.projectileColor ?? profile.projectileColor,
    muzzleScale: alt?.muzzleScale ?? def.muzzleScale ?? profile.muzzleScale,
    muzzleColor: alt?.muzzleColor ?? def.muzzleColor ?? profile.muzzleColor,
    pelletsPerShot: alt?.pelletsPerShot ?? def.pelletsPerShot ?? profile.pelletsPerShot,
    spreadAngle: alt?.spreadAngle ?? def.spreadAngle ?? profile.spreadAngle,
    verticalSpread: alt?.verticalSpread ?? def.verticalSpread ?? 0,
    spreadPattern: alt?.spreadPattern ?? def.spreadPattern ?? 'random',
    impactEffect: alt?.impactEffect ?? def.impactEffect ?? profile.impactEffect,
    speed: alt?.speed ?? def.speed,
    burstCount: alt?.burstCount ?? def.burstCount ?? 1,
    burstInterval: alt?.burstInterval ?? def.burstInterval ?? 0.08,
    burstIntervals: alt?.burstIntervals ?? def.burstIntervals,
    projectileShape: alt?.projectileShape ?? def.projectileShape ?? 'default',
    subVolleys: alt?.subVolleys ?? def.subVolleys ?? [],
  };
}

const UNIT_DEF_MAP = new Map<string, UnitDef>(
  UNIT_DEFS.map((def) => [def.id, def]),
);

export function getUnitDef(id: string): UnitDef | undefined {
  return UNIT_DEF_MAP.get(id);
}