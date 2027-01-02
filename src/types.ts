import type * as THREE from 'three';
import type { ImpactEffectKind, WeaponType } from './weaponProfiles';

export type Team = 'blue' | 'red';

export type GamePhase = 'PREP' | 'BATTLE' | 'RESULT';

export type AttackKind = 'melee' | 'projectile' | 'arc_aoe';

export type BattleResult = 'blue_win' | 'red_win' | 'draw' | null;

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export type SpreadPattern = 'sweep' | 'fan' | 'random';

export type ExAuraKind = 'dark_magenta' | 'dark_cyan' | 'hoshino_ex' | 'neru_ex';

export type ProjectileShape = 'default' | 'missile' | 'tracer' | 'dark_lance' | 'shotgun_blast'; // 'shotgun_blast' 추가

export interface SpawnOffset {
  right: number;
  up: number;
  forward?: number;
}

export interface DamageFalloffDef {
  /** 이 거리(m) 이하일 때 nearMult 적용 */
  nearDist: number;
  /** 이 거리(m) 이상일 때 farMult 적용 */
  farDist: number;
  /** 근거리 피해 배율 */
  nearMult: number;
  /** 원거리 피해 배율 */
  farMult: number;
}

export interface SubVolleyDef {
  kind?: 'projectile' | 'arc_aoe';
  startDelay?: number;
  burstCount: number;
  burstInterval: number;
  burstIntervals?: number[];
  pelletsPerShot?: number;
  damage: number;
  knockback?: number;
  projectileSpeed?: number;
  projectileRadius?: number;
  projectileLength?: number;
  projectileColor?: number;
  projectileShape?: ProjectileShape;
  muzzleScale?: number;
  muzzleColor?: number;
  impactEffect?: ImpactEffectKind;
  splashRadius?: number;
  spreadAngle?: number;
  verticalSpread?: number;
  spreadPattern?: SpreadPattern;
  range?: number;
  spawnOffsets?: SpawnOffset[];
  muzzleNodeNames?: string[];
}

export interface UnitAnims {
  idle?: string;
  move?: string;
  attack?: string;
  ex?: string | string[];
  stun?: string;
}

export interface ExShieldDef {
  /** 방패 효과 시작 시점(EX 발동 후 초, 기본 0) */
  activeStart?: number;
  /** 방패 효과 종료 시점(EX 발동 후 초, 생략 시 EX 종료까지 유지) */
  activeEnd?: number;
  /** 정면 판정 반각 cos 값 (기본 0.26 ≈ 정면 ±75°, 총 150°) */
  frontCos?: number;
  /** 도탄 시 전방 랜덤 퍼짐 각도(라디안, 기본 Math.PI / 2 = ±45°) */
  spreadAngle?: number;
  /** 도탄 시 수직 랜덤 퍼짐 (기본 0.16) */
  verticalSpread?: number;
  /** 반사된 탄의 피해 배율 (기본 0.3 = 30%) */
  reflectDamageMultiplier?: number;
  /** 반사된 탄의 넉백 배율 (기본 0.4 = 40%) */
  reflectKnockbackMultiplier?: number;
  /** 반사된 탄의 최대 비행 거리 (기본 10) */
  reflectRange?: number;
  /** 직사탄을 방패로 막았을 때 본인이 받는 피해 배율 (기본 0 = 완전 방어) */
  blockedDamageMultiplier?: number;
  /** 직사탄을 방패로 막았을 때 본인이 받는 넉백 배율 (기본 0.25) */
  blockedKnockbackMultiplier?: number;
  /** 방패 중 범위 폭발(arc_aoe 등) 피해 배율 (기본 0.5 = 50% 경감) */
  splashDamageMultiplier?: number;
  /** 방패 중 범위 폭발 넉백 배율 (기본 0.5 = 50% 경감) */
  splashKnockbackMultiplier?: number;
}

export interface ExSkillDef {
  kind: 'projectile' | 'arc_aoe';
  cooldown: number;
  fireDelay: number;
  damage: number;
  projectileSpeed: number;
  splashRadius?: number;
  knockback: number;
  animTimeScale?: number;
  range?: number;
  projectileRadius?: number;
  projectileLength?: number;
  projectileColor?: number;
  muzzleScale?: number;
  muzzleColor?: number;
  muzzleHeight?: number;
  muzzleForward?: number;
  muzzleNodeName?: string;
  muzzleNodeNames?: string[];
  impactEffect?: ImpactEffectKind;
  triggersAltForm?: boolean;
  // Optional burst / spread controls.
  burstCount?: number;
  burstInterval?: number;
  burstIntervals?: number[];
  pelletsPerShot?: number;
  spreadAngle?: number;
  verticalSpread?: number;
  spreadPattern?: SpreadPattern;
  // Optional dash movement during EX.
  dashDelay?: number;
  dashSpeed?: number;
  dashDuration?: number;
  // Optional stun applied to hit enemies.
  stunDuration?: number;
  // 0-based index into the EX clip sequence where fireDelay starts (defaults to last clip).
  fireOnExStep?: number;
  // Optional frontal shield deflection & splash mitigation while casting EX.
  shield?: ExShieldDef;
  // Optional distance-based projectile damage multiplier (EX only).
  damageFalloff?: DamageFalloffDef;
  projectileShape?: ProjectileShape;
  exAura?: ExAuraKind;
  subVolleys?: SubVolleyDef[];
  aiCastRange?: number;
}

export interface UnitAltFormDef {
  // Seconds the form stays active; omit for permanent duration during the battle.
  formDuration?: number;
  anims?: Partial<UnitAnims>;
  damage?: number;
  attackCooldown?: number;
  range?: number;
  splashRadius?: number;
  knockback?: number;
  projectileSpeed?: number;
  projectileRadius?: number;
  projectileLength?: number;
  projectileColor?: number;
  muzzleScale?: number;
  muzzleColor?: number;
  pelletsPerShot?: number;
  spreadAngle?: number;
  verticalSpread?: number;
  spreadPattern?: SpreadPattern;
  impactEffect?: ImpactEffectKind;
  speed?: number;
  showMeshes?: string[];
  burstCount?: number;
  burstInterval?: number;
  burstIntervals?: number[];
  projectileShape?: ProjectileShape;
  subVolleys?: SubVolleyDef[];
}

export interface UnitDef {
  id: string;
  label: string;
  weaponType: WeaponType;
  attackKind: AttackKind;
  maxHp: number;
  damage: number;
  range: number;
  preferredMinRangeRatio?: number;
  speed: number;
  radius: number;
  hitHeight: number;
  muzzleHeight?: number;   // 발사 높이 (미지정 시 hitHeight 사용)
  muzzleForward?: number;  // 전방 총구 거리 (미지정 시 radius + 0.5 사용)
  attackCooldown: number;
  fireDelay: number;
  projectileSpeed: number;
  projectileRadius?: number;
  projectileLength?: number;
  projectileColor?: number;
  muzzleScale?: number;
  muzzleColor?: number;
  pelletsPerShot?: number;
  spreadAngle?: number;
  verticalSpread?: number;
  spreadPattern?: SpreadPattern;
  impactEffect?: ImpactEffectKind;
  splashRadius?: number;
  knockback: number;
  mass: number;
  // Data-driven GLB & EX integration fields.
  modelPath?: string;
  modelHeight?: number;
  modelYawOffset?: number;
  hiddenMeshes?: string[];
  exShowMeshes?: string[];
  anims?: UnitAnims;
  ex?: ExSkillDef;
  altForm?: UnitAltFormDef;
  burstCount?: number;
  burstInterval?: number;
  burstIntervals?: number[];
  projectileShape?: ProjectileShape;
  spawnOffsets?: SpawnOffset[];
  subVolleys?: SubVolleyDef[];
  isDummy?: boolean;
  muzzleNodeName?: string;   // 미지정 시 'fire_01' 자동 사용
  muzzleNodeNames?: string[];
  preferredMaxRangeRatio?: number;
}

export interface UnitCommand {
  moveX: number;
  moveZ: number;
  aimX: number;
  aimZ: number;
  aimPoint?: Vec3Like;
  attack: boolean;
  castEx?: boolean;
}

export interface PendingFire {
  kind: 'normal' | 'ex';
  timer: number;
  targetId: number | null;
  aimPoint: Vec3Like;
  aimX: number;
  aimZ: number;
}

export interface RagdollState {
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  bounces: number;
  settled: boolean;
  settlePitch: number;
  settleRoll: number;
  settleHeight: number;
}

export interface PlacementEntry {
  defId: string;
  team: Team;
  x: number;
  z: number;
}

export type AnimState = 'idle' | 'move' | 'attack' | 'ex' | 'stun';

export interface ManagedMeshEntry {
  node: THREE.Object3D;
  showOnEx: boolean;
  showOnAlt: boolean;
}

export interface ExSequenceState {
  clips: THREE.AnimationClip[];
  stepIndex: number;
  activeAction: THREE.AnimationAction | null;
  timeScale: number;
  onStepStart?: (stepIndex: number, sequenceLength: number) => void;
  onFinished: ((e: { action: THREE.AnimationAction }) => void) | null;
}

export interface UnitAnimController {
  mixer: THREE.AnimationMixer;
  clips: readonly THREE.AnimationClip[];
  actionsByClip: Map<string, THREE.AnimationAction>;
  activeAction: THREE.AnimationAction | null;
  activeClipName: string | null;
  activeState: AnimState | null;
  attackRemaining: number;
  exSequence: ExSequenceState | null;
  modelRoot: THREE.Object3D;
}

export interface ExAuraState {
  kind: ExAuraKind;
  group: THREE.Group;
  inkDisc: THREE.Mesh;
  floorGlow: THREE.Mesh;
  pillar: THREE.Mesh;
  slashRing: THREE.Mesh;
  darkRing: THREE.Mesh;
  inkMat: THREE.MeshBasicMaterial;
  floorGlowMat: THREE.MeshBasicMaterial;
  pillarMat: THREE.MeshBasicMaterial;
  slashRingMat: THREE.MeshBasicMaterial;
  darkRingMat: THREE.MeshBasicMaterial;
  elapsed: number;
  fireDelay: number;
  totalDuration: number;
}

export interface UnitVisual {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  modelOffset: THREE.Group;
  hitProxy: THREE.Mesh;
  managedMeshes: ManagedMeshEntry[];
  muzzleNodes: Map<string, THREE.Object3D>;
  stunRing: THREE.Mesh;
  ragdollPivotY: number;
  hpBarFill: THREE.Mesh;
  hpBarGroup: THREE.Group;
  shakeTimer: number;
  shakeIntensity: number;
  walkPhase: number;
  usingExternalModel: boolean;
  anim: UnitAnimController | null;
  isCastingEx: boolean;
  isAltForm: boolean;
  exTimerFallback: number;
  exAura: ExAuraState | null;
  selfHidden: boolean;
  disposed: boolean;
}

export interface RuntimeUnit {
  id: number;
  def: UnitDef;
  team: Team;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  hp: number;
  alive: boolean;
  attackCooldown: number;
  exCooldown: number;
  isCastingEx: boolean;
  exElapsed: number;
  isAltForm: boolean;
  altFormTimer: number;
  stunTimer: number;
  dashDelayTimer: number;
  dashTimer: number;
  dashDirX: number;
  dashDirZ: number;
  dashSpeed: number;
  pendingFire: PendingFire | null;
  lastHitDirX: number;
  lastHitDirZ: number;
  lastHitForce: number;
  ragdoll: RagdollState | null;
  visual: UnitVisual;
}

export interface RuntimeProjectile {
  id: number;
  team: Team;
  kind: 'projectile' | 'arc_aoe';
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  damage: number;
  damageFalloff?: DamageFalloffDef;
  knockback: number;
  splashRadius: number;
  hitRadius: number;
  stunDuration: number;
  explosionColor: number;
  impactEffect: ImpactEffectKind;
  age: number;
  traveled: number;
  maxAge: number;
  mesh: THREE.Object3D;
  ricocheted?: boolean;
}

export interface ActiveBurst {
  unitId: number;
  team: Team;
  kind: 'projectile' | 'arc_aoe';
  shotsFired: number;
  totalShots: number;
  pelletsPerShot: number;
  interval: number;
  intervals?: number[];
  timer: number;
  spreadAngle: number;
  verticalSpread: number;
  spreadPattern: SpreadPattern;
  damage: number;
  damageFalloff?: DamageFalloffDef;
  projectileSpeed: number;
  projectileRadius?: number;
  projectileLength?: number;
  projectileColor?: number;
  muzzleScale?: number;
  muzzleColor?: number;
  muzzleHeight?: number;
  muzzleForward?: number;
  muzzleNodeNames?: string[];
  impactEffect?: ImpactEffectKind;
  splashRadius: number;
  knockback: number;
  stunDuration: number;
  range: number;
  baseAimPoint: Vec3Like;
  baseAimX: number;
  baseAimZ: number;
  targetId: number | null;
  projectileShape?: ProjectileShape;
  spawnOffsets?: SpawnOffset[];
}

export interface BattleSnapshot {
  phase: GamePhase;
  result: BattleResult;
  paused: boolean;
  selectedTeam: Team;
  selectedUnitId: string;
  possessedLabel: string | null;
  possessedTeam: Team | null;
  possessedHasEx: boolean;
  possessedExCooldown: number;
  possessedIsAltForm: boolean;
  possessedAltFormTimer: number | null;
  possessedStunTimer: number;
  possessedHp: number;
  possessedMaxHp: number;
  battleSpeedLevel: number;
  battleSpeedMultiplier: number;
  blueAlive: number;
  redAlive: number;
  blueTotal: number;
  redTotal: number;
}

export type CommandProvider = (
  unit: RuntimeUnit,
  allUnits: readonly RuntimeUnit[],
) => UnitCommand;