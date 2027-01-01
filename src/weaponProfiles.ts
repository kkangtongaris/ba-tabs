export type WeaponType =
  | 'HG'
  | 'SMG'
  | 'SG'
  | 'AR'
  | 'MG'
  | 'SR'
  | 'RG'
  | 'GL'
  | 'RL'
  | 'MT'
  | 'FT';

export type ImpactEffectKind =
  | 'spark'
  | 'explosion'
  | 'beam'
  | 'flame'
  | 'dark_magenta'
  | 'mg_spark';

export interface WeaponProfile {
  label: string;
  attackKind: 'projectile' | 'arc_aoe';
  defaultRange: number;
  preferredMinRangeRatio: number;
  projectileSpeed: number;
  projectileRadius: number;
  projectileLength: number;
  projectileColor: number;
  muzzleScale: number;
  muzzleColor: number;
  pelletsPerShot: number;
  spreadAngle: number;
  splashRadius: number;
  knockback: number;
  impactEffect: ImpactEffectKind;
}

export const WEAPON_PROFILES: Record<WeaponType, WeaponProfile> = {
  HG: {
    label: '권총',
    attackKind: 'projectile',
    defaultRange: 9.0,
    preferredMinRangeRatio: 0.45,
    projectileSpeed: 24,
    projectileRadius: 0.08,
    projectileLength: 0.42,
    projectileColor: 0xfef08a,
    muzzleScale: 0.55,
    muzzleColor: 0xfef9c3,
    pelletsPerShot: 1,
    spreadAngle: 0.02,
    splashRadius: 0,
    knockback: 2.0,
    impactEffect: 'spark',
  },
  SMG: {
    label: '기관단총',
    attackKind: 'projectile',
    defaultRange: 8.5,
    preferredMinRangeRatio: 0.45,
    projectileSpeed: 22,
    projectileRadius: 0.07,
    projectileLength: 0.48,
    projectileColor: 0xfde68a,
    muzzleScale: 0.6,
    muzzleColor: 0xfef08a,
    pelletsPerShot: 1,
    spreadAngle: 0.05,
    splashRadius: 0,
    knockback: 1.5,
    impactEffect: 'spark',
  },
  SG: {
    label: '산탄총',
    attackKind: 'projectile',
    defaultRange: 6.5,
    preferredMinRangeRatio: 0.3,
    projectileSpeed: 20,
    projectileRadius: 0.08,
    projectileLength: 0.35,
    projectileColor: 0xfdba74,
    muzzleScale: 1.0,
    muzzleColor: 0xffedd5,
    pelletsPerShot: 5,
    spreadAngle: 0.34,
    splashRadius: 0,
    knockback: 4.5,
    impactEffect: 'spark',
  },
  AR: {
    label: '돌격소총',
    attackKind: 'projectile',
    defaultRange: 11.0,
    preferredMinRangeRatio: 0.55,
    projectileSpeed: 26,
    projectileRadius: 0.08,
    projectileLength: 0.62,
    projectileColor: 0xfef08a,
    muzzleScale: 0.72,
    muzzleColor: 0xfef9c3,
    pelletsPerShot: 1,
    spreadAngle: 0.03,
    splashRadius: 0,
    knockback: 2.8,
    impactEffect: 'spark',
  },
  MG: {
    label: '기관총',
    attackKind: 'projectile',
    defaultRange: 11.5,
    preferredMinRangeRatio: 0.55,
    projectileSpeed: 26,
    projectileRadius: 0.04, // 기존 0.09 → 0.04 (절반 이하로 축소)
    projectileLength: 0.5, // 꼬리가 빠지는 바늘형 길이
    projectileColor: 0xfb923c,
    muzzleScale: 0.72,
    muzzleColor: 0xfde047,
    pelletsPerShot: 1,
    spreadAngle: 0.045,
    splashRadius: 0,
    knockback: 3.6,
    impactEffect: 'mg_spark',
  },
  SR: {
    label: '저격소총',
    attackKind: 'projectile',
    defaultRange: 17.5,
    preferredMinRangeRatio: 0.7,
    projectileSpeed: 42,
    projectileRadius: 0.1,
    projectileLength: 1.45,
    projectileColor: 0xfffbeb,
    muzzleScale: 1.1,
    muzzleColor: 0xffffff,
    pelletsPerShot: 1,
    spreadAngle: 0,
    splashRadius: 0,
    knockback: 6.5,
    impactEffect: 'spark',
  },
  RG: {
    label: '레일건',
    attackKind: 'projectile',
    defaultRange: 16.5,
    preferredMinRangeRatio: 0.68,
    projectileSpeed: 46,
    projectileRadius: 0.14,
    projectileLength: 1.9,
    projectileColor: 0x7dd3fc,
    muzzleScale: 1.25,
    muzzleColor: 0xe0f2fe,
    pelletsPerShot: 1,
    spreadAngle: 0,
    splashRadius: 0,
    knockback: 8.0,
    impactEffect: 'beam',
  },
  GL: {
    label: '유탄발사기',
    attackKind: 'arc_aoe',
    defaultRange: 12.5,
    preferredMinRangeRatio: 0.55,
    projectileSpeed: 12.5,
    projectileRadius: 0.24,
    projectileLength: 0.4,
    projectileColor: 0xfb923c,
    muzzleScale: 0.9,
    muzzleColor: 0xffedd5,
    pelletsPerShot: 1,
    spreadAngle: 0,
    splashRadius: 2.8,
    knockback: 14.0,
    impactEffect: 'explosion',
  },
  RL: {
    label: '로켓런처',
    attackKind: 'projectile',
    defaultRange: 14.0,
    preferredMinRangeRatio: 0.62,
    projectileSpeed: 16.0,
    projectileRadius: 0.26,
    projectileLength: 0.85,
    projectileColor: 0xf97316,
    muzzleScale: 1.3,
    muzzleColor: 0xffedd5,
    pelletsPerShot: 1,
    spreadAngle: 0,
    splashRadius: 3.0,
    knockback: 18.0,
    impactEffect: 'explosion',
  },
  MT: {
    label: '박격포',
    attackKind: 'arc_aoe',
    defaultRange: 15.0,
    preferredMinRangeRatio: 0.65,
    projectileSpeed: 10.5,
    projectileRadius: 0.32,
    projectileLength: 0.45,
    projectileColor: 0xfbbf24,
    muzzleScale: 1.15,
    muzzleColor: 0xfef08a,
    pelletsPerShot: 1,
    spreadAngle: 0,
    splashRadius: 3.5,
    knockback: 20.0,
    impactEffect: 'explosion',
  },
  FT: {
    label: '화염방사기',
    attackKind: 'projectile',
    defaultRange: 6.0,
    preferredMinRangeRatio: 0.25,
    projectileSpeed: 11.0,
    projectileRadius: 0.28,
    projectileLength: 0.55,
    projectileColor: 0xf97316,
    muzzleScale: 1.1,
    muzzleColor: 0xfdba74,
    pelletsPerShot: 1,
    spreadAngle: 0.14,
    splashRadius: 1.2,
    knockback: 1.0,
    impactEffect: 'flame',
  },
};

export function getWeaponProfile(type: WeaponType): WeaponProfile {
  return WEAPON_PROFILES[type];
}