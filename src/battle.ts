import * as THREE from 'three';
import { computeAiCommand } from './ai';
import { EffectsManager } from './effects';
import type {
  ActiveBurst,
  BattleResult,
  BattleSnapshot,
  CommandProvider,
  ExShieldDef,
  GamePhase,
  PendingFire,
  PlacementEntry,
  ProjectileShape,
  RuntimeProjectile,
  RuntimeUnit,
  SpreadPattern,
  Team,
  UnitCommand,
  UnitDef,
  Vec3Like,
} from './types';
import { UNIT_DEFS, getActiveUnitStats, getUnitDef } from './units';
import {
  billboardUnitHealthBar,
  cancelExVisual,
  createArenaVisuals,
  createPlacementMarker,
  createProjectileVisual,
  createUnitVisual,
  disposeObject3D,
  disposeUnitVisual,
  launchDeathRagdoll,
  resolveMuzzleWorldPos,
  setAltFormVisual,
  setUnitSelfHidden,
  startExVisual,
  stepDeathRagdoll,
  triggerHitShake,
  updatePlacementMarker,
  updateUnitVisual,
} from './visuals';
import { WEAPON_PROFILES } from './weaponProfiles';

export type PrepTouchMode = 'place' | 'remove';

const ARENA_WIDTH = 60;
const ARENA_DEPTH = 36;
const HALF_W = ARENA_WIDTH / 2;
const HALF_D = ARENA_DEPTH / 2;
const ARC_GRAVITY = 24;
const LIVING_HOP_GRAVITY = 22;

const DEFAULT_PREP_CAMERA_POS = new THREE.Vector3(0, 28, 38);
const DEFAULT_PREP_TARGET = new THREE.Vector3(0, 0, 0);
const MAX_PITCH = THREE.MathUtils.degToRad(85);
const POSSESS_MAX_PITCH = THREE.MathUtils.degToRad(80);
const POSSESS_CONE_COS = Math.cos(THREE.MathUtils.degToRad(28));
const POSSESS_MAX_PICK_DIST = 45;
const POSSESS_FAR_AIM_DIST = 100;
const MIN_CAMERA_Y = 0.5;
const MAX_CAMERA_Y = 65;
const WHEEL_ZOOM_SPEED = 0.02;
const WHEEL_DELTA_CLAMP = 180;
const PINCH_ZOOM_SPEED = 0.09;
const MOUSE_SENSITIVITY = 0.0022;
const TOUCH_LOOK_SENSITIVITY = 0.005;
const PREP_TOUCH_DRAG_THRESHOLD = 8;
const PREP_MOVE_SPEED = 14;
const FLY_MOVE_SPEED = 15;
const VERTICAL_MOVE_SPEED = 11;

const BATTLE_SPEEDS = [1, 1.33, 1.75] as const;
const MAX_SIM_SUBSTEP = 0.025;

interface KnockbackVel {
  x: number;
  y: number;
  z: number;
}

interface PendingPrepTouch {
  pointerId: number;
  startX: number;
  startY: number;
  dragged: boolean;
}

function isEditableTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export class BattleSimulator {
  private readonly container: HTMLElement;
  private readonly onStateChange: (snapshot: BattleSnapshot) => void;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly arenaGroup: THREE.Object3D;
  private readonly floorMesh: THREE.Mesh;
  private readonly placementMarker: THREE.Mesh;
  private readonly effects: EffectsManager;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();

  private readonly prepYaw: number;
  private readonly prepPitch: number;
  private readonly prepCameraPos = DEFAULT_PREP_CAMERA_POS.clone();
  private yaw = 0;
  private pitch = 0;
  private readonly cameraControlEnabled = true;

  private readonly heldKeys = new Set<string>();
  private readonly forwardVec = new THREE.Vector3();
  private readonly rightVec = new THREE.Vector3();
  private readonly moveVec = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly tmpAimPoint = new THREE.Vector3();
  private readonly tmpToUnit = new THREE.Vector3();
  private readonly tmpMuzzlePos = new THREE.Vector3();

  private phase: GamePhase = 'PREP';
  private result: BattleResult = null;
  private paused = false;
  private speedIndex = 0;
  private wasLockedThisRun = false;
  private possessedUnitId: number | null = null;
  private mouseDownLeft = false;
  private touchAttackActive = false;
  private virtualMoveX = 0;
  private virtualMoveY = 0;
  private prepTouchMode: PrepTouchMode = 'place';
  private readonly touchPointers = new Map<number, { x: number; y: number }>();
  private touchPinching = false;
  private lastPinchDist: number | null = null;
  private pendingPrepTouch: PendingPrepTouch | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private pendingExCast = false;
  private lastHudKey = '';
  private selectedTeam: Team = 'blue';
  private selectedUnitId: string = UNIT_DEFS[0]?.id ?? '';

  private units: RuntimeUnit[] = [];
  private projectiles: RuntimeProjectile[] = [];
  private activeBursts: ActiveBurst[] = [];
  private knockbacks = new Map<number, KnockbackVel>();
  private commandProviders = new Map<number, CommandProvider>();
  private attackTriggeredIds = new Set<number>();
  private savedSnapshot: PlacementEntry[] = [];

  private nextUnitId = 1;
  private nextProjectileId = 1;
  private rafId = 0;
  private lastTime = 0;
  private downButton = -1;
  private disposed = false;

  constructor(container: HTMLElement, onStateChange: (snapshot: BattleSnapshot) => void) {
    this.container = container;
    this.onStateChange = onStateChange;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xdbeafe);
    this.scene.fog = new THREE.Fog(0xdbeafe, 65, 160);

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 240);
    this.camera.rotation.order = 'YXZ';

    // Derive fixed PREP camera angles from default position and look target.
    const lookDir = DEFAULT_PREP_TARGET.clone().sub(DEFAULT_PREP_CAMERA_POS).normalize();
    this.prepPitch = Math.asin(THREE.MathUtils.clamp(lookDir.y, -1, 1));
    this.prepYaw = Math.atan2(-lookDir.x, -lookDir.z);
    this.yaw = this.prepYaw;
    this.pitch = this.prepPitch;
    this.camera.position.copy(DEFAULT_PREP_CAMERA_POS);
    this.applyCameraRotation();

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.style.touchAction = 'none';
    this.renderer.domElement.style.userSelect = 'none';
    container.appendChild(this.renderer.domElement);

    this.setupLights();

    const arena = createArenaVisuals(ARENA_WIDTH, ARENA_DEPTH);
    this.arenaGroup = arena.group;
    this.scene.add(this.arenaGroup);
    this.floorMesh = arena.floorMesh;

    this.placementMarker = createPlacementMarker();
    this.scene.add(this.placementMarker);
    this.effects = new EffectsManager(this.scene);

    this.bindEvents();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.handleResize();
      });
      this.resizeObserver.observe(this.container);
    }
    this.emitState();

    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  // Control swap boundary: override a specific unit's command source (e.g. future WASD controller).
  public setUnitCommandProvider(unitId: number, provider: CommandProvider | null): void {
    if (provider) {
      this.commandProviders.set(unitId, provider);
    } else {
      this.commandProviders.delete(unitId);
    }
  }

  public setSelectedTeam(team: Team): void {
    this.selectedTeam = team;
    this.emitState();
  }

  public setSelectedUnitId(unitId: string): void {
    if (!getUnitDef(unitId)) return;
    this.selectedUnitId = unitId;
    this.emitState();
  }

  public setPrepTouchMode(mode: PrepTouchMode): void {
    if (this.prepTouchMode === mode) return;
    this.prepTouchMode = mode;
    this.emitState();
  }

  public getPrepTouchMode(): PrepTouchMode {
    return this.prepTouchMode;
  }

  public setVirtualMove(x: number, y: number): void {
    this.virtualMoveX = THREE.MathUtils.clamp(x, -1, 1);
    this.virtualMoveY = THREE.MathUtils.clamp(y, -1, 1);
  }

  public setTouchAttack(active: boolean): void {
    this.touchAttackActive = active;
  }

  public rotateCameraByDelta(dx: number, dy: number): void {
    if (!this.cameraControlEnabled) return;
    if (this.phase !== 'BATTLE' && this.phase !== 'RESULT') return;
    if (this.paused) return;

    const maxPitch = this.possessedUnitId !== null ? POSSESS_MAX_PITCH : MAX_PITCH;
    this.yaw -= dx * TOUCH_LOOK_SENSITIVITY;
    this.pitch = THREE.MathUtils.clamp(
      this.pitch - dy * TOUCH_LOOK_SENSITIVITY,
      -maxPitch,
      maxPitch,
    );
    this.applyCameraRotation();
  }

  public zoomCameraByPinch(deltaDist: number): void {
    if (!this.cameraControlEnabled) return;
    if (this.phase === 'BATTLE' && this.possessedUnitId !== null) return;
    if (this.phase !== 'PREP' && this.paused) return;
    if (!Number.isFinite(deltaDist)) return;

    this.dollyCamera(deltaDist * PINCH_ZOOM_SPEED);
  }

  public triggerPossessFromCenter(): void {
    if (this.phase !== 'BATTLE' || this.paused) return;
    if (this.possessedUnitId !== null) return;
    const candidate = this.pickUnitInViewCone();
    if (!candidate) return;
    this.enterPossession(candidate);
  }

  public exitPossession(): void {
    if (this.possessedUnitId === null) return;
    this.releasePossession(true);
  }

  public triggerExCast(): void {
    if (this.phase !== 'BATTLE' || this.paused) return;
    if (this.possessedUnitId === null) return;
    this.pendingExCast = true;
  }

  public pauseBattle(): void {
    if (this.phase !== 'BATTLE' && this.phase !== 'RESULT') return;
    if (document.pointerLockElement === this.renderer.domElement) {
      document.exitPointerLock();
    }
    this.clearTransientInputs();
    this.virtualMoveX = 0;
    this.virtualMoveY = 0;
    this.paused = true;
    this.emitState();
  }

  public clearAllUnits(): void {
    if (this.phase !== 'PREP') return;
    if (this.units.length === 0) return;
    this.clearEntities();
    this.emitState();
  }

  public startBattle(): boolean {
    if (this.phase !== 'PREP') return false;
    const { blueAlive, redAlive } = this.countUnits();
    if (blueAlive === 0 || redAlive === 0) return false;

    this.savedSnapshot = this.units.map((u) => ({
      defId: u.def.id,
      team: u.team,
      x: u.x,
      z: u.z,
    }));
    this.prepCameraPos.copy(this.camera.position);

    // Seamless transition from the fixed PREP angle into free-fly Euler 'YXZ'.
    this.yaw = this.prepYaw;
    this.pitch = this.prepPitch;
    this.applyCameraRotation();

    this.phase = 'BATTLE';
    this.result = null;
    this.paused = false;
    this.wasLockedThisRun = false;
    this.possessedUnitId = null;
    this.lastHudKey = '';
    this.placementMarker.visible = false;
    this.clearTransientInputs();
    this.virtualMoveX = 0;
    this.virtualMoveY = 0;
    this.emitState();

    if (!this.isCoarsePointer()) {
      this.requestPointerLockSafe();
    }
    return true;
  }

  public resumeSpectating(): void {
    if (this.phase !== 'BATTLE' && this.phase !== 'RESULT') return;
    this.clearTransientInputs();
    if (this.isCoarsePointer()) {
      this.paused = false;
      this.emitState();
      return;
    }
    this.requestPointerLockSafe();
  }

  public returnToPrep(): void {
    if (this.phase === 'PREP') return;
    if (document.pointerLockElement === this.renderer.domElement) {
      document.exitPointerLock();
    }
    this.releasePossession(false);
    this.clearTransientInputs();
    this.virtualMoveX = 0;
    this.virtualMoveY = 0;
    this.paused = false;
    this.wasLockedThisRun = false;

    this.clearEntities();
    this.phase = 'PREP';
    this.result = null;
    this.spawnFromSnapshot(this.savedSnapshot);

    this.camera.position.copy(this.prepCameraPos);
    this.yaw = this.prepYaw;
    this.pitch = this.prepPitch;
    this.applyCameraRotation();

    this.emitState();
  }

  public cycleBattleSpeed(): void {
    this.speedIndex = (this.speedIndex + 1) % BATTLE_SPEEDS.length;
    this.emitState();
  }

  public getSnapshot(): BattleSnapshot {
    const counts = this.countUnits();
    const possessed =
      this.possessedUnitId !== null
        ? this.units.find((u) => u.id === this.possessedUnitId && u.alive) ?? null
        : null;
    return {
      phase: this.phase,
      result: this.result,
      paused: this.paused,
      selectedTeam: this.selectedTeam,
      selectedUnitId: this.selectedUnitId,
      possessedLabel: possessed ? possessed.def.label : null,
      possessedTeam: possessed ? possessed.team : null,
      possessedHasEx: Boolean(possessed?.def.ex),
      possessedExCooldown: possessed ? possessed.exCooldown : 0,
      possessedIsAltForm: possessed ? possessed.isAltForm : false,
      possessedAltFormTimer:
        possessed && possessed.isAltForm && possessed.def.altForm?.formDuration !== undefined
          ? possessed.altFormTimer
          : null,
      possessedStunTimer: possessed ? possessed.stunTimer : 0,
      possessedHp: possessed ? possessed.hp : 0,
      possessedMaxHp: possessed ? possessed.def.maxHp : 0,
      battleSpeedLevel: this.speedIndex + 1,
      battleSpeedMultiplier: BATTLE_SPEEDS[this.speedIndex],
      ...counts,
    };
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    if (document.pointerLockElement === this.renderer.domElement) {
      document.exitPointerLock();
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    window.removeEventListener('mousedown', this.handleMouseDown);
    window.removeEventListener('mouseup', this.handleMouseUp);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointerup', this.handleCanvasPointerEnd);
    window.removeEventListener('pointercancel', this.handleCanvasPointerEnd);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    document.removeEventListener('pointerlockerror', this.handlePointerLockError);
    document.removeEventListener('mousemove', this.handleLockedMouseMove);

    const dom = this.renderer.domElement;
    dom.removeEventListener('contextmenu', this.handleContextMenu);
    dom.removeEventListener('pointerdown', this.handlePointerDown);
    dom.removeEventListener('pointermove', this.handlePointerMove);
    dom.removeEventListener('lostpointercapture', this.handleCanvasPointerEnd);
    dom.removeEventListener('pointerleave', this.handlePointerLeave);
    dom.removeEventListener('wheel', this.handleWheel);

    this.clearTransientInputs();
    this.clearEntities();
    this.scene.remove(this.placementMarker);
    disposeObject3D(this.placementMarker);
    this.scene.remove(this.arenaGroup);
    disposeObject3D(this.arenaGroup);
    this.effects.dispose();
    this.renderer.dispose();
    dom.remove();
  }

  private isCoarsePointer(): boolean {
    return window.matchMedia('(pointer: coarse)').matches;
  }

  private requestPointerLockSafe(): void {
    const dom = this.renderer.domElement;
    if (typeof dom.requestPointerLock !== 'function') {
      if (this.phase === 'BATTLE' || this.phase === 'RESULT') {
        this.paused = false;
        this.emitState();
      }
      return;
    }

    try {
      const maybePromise = dom.requestPointerLock() as unknown as Promise<void> | undefined;
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {
          // Handled via pointerlockerror listener; avoid unhandled rejection noise.
        });
      }
    } catch {
      if (this.phase === 'BATTLE' || this.phase === 'RESULT') {
        this.clearTransientInputs();
        this.paused = true;
        this.emitState();
      }
    }
  }

  private applyCameraRotation(): void {
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
  }

  private dollyCamera(distance: number): void {
    if (distance === 0) return;
    this.camera.getWorldDirection(this.forwardVec).normalize();

    if (Math.abs(this.forwardVec.y) > 1e-5) {
      const nextY = this.camera.position.y + this.forwardVec.y * distance;
      if (nextY < MIN_CAMERA_Y) {
        distance = (MIN_CAMERA_Y - this.camera.position.y) / this.forwardVec.y;
      } else if (nextY > MAX_CAMERA_Y) {
        distance = (MAX_CAMERA_Y - this.camera.position.y) / this.forwardVec.y;
      }
    }

    this.camera.position.addScaledVector(this.forwardVec, distance);
  }

  private setupLights(): void {
    const hemi = new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 1.18);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight(0xffffff, 1.12);
    dir.position.set(14, 26, 16);
    dir.castShadow = true;
    dir.shadow.mapSize.width = 2048;
    dir.shadow.mapSize.height = 2048;

    const shadowExtent = Math.max(HALF_W, HALF_D) + 10;
    dir.shadow.camera.near = 2;
    dir.shadow.camera.far = 120;
    dir.shadow.camera.left = -shadowExtent;
    dir.shadow.camera.right = shadowExtent;
    dir.shadow.camera.top = shadowExtent;
    dir.shadow.camera.bottom = -shadowExtent;

    dir.shadow.bias = -0.0005;
    this.scene.add(dir);
  }

  private bindEvents(): void {
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
    window.addEventListener('mousedown', this.handleMouseDown);
    window.addEventListener('mouseup', this.handleMouseUp);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointerup', this.handleCanvasPointerEnd);
    window.addEventListener('pointercancel', this.handleCanvasPointerEnd);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    document.addEventListener('pointerlockerror', this.handlePointerLockError);
    document.addEventListener('mousemove', this.handleLockedMouseMove);

    const dom = this.renderer.domElement;
    dom.addEventListener('contextmenu', this.handleContextMenu);
    dom.addEventListener('pointerdown', this.handlePointerDown);
    dom.addEventListener('pointermove', this.handlePointerMove);
    dom.addEventListener('lostpointercapture', this.handleCanvasPointerEnd);
    dom.addEventListener('pointerleave', this.handlePointerLeave);
    dom.addEventListener('wheel', this.handleWheel, { passive: false });
  }

  private handleResize = (): void => {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  };

  private clearTransientInputs(): void {
    this.heldKeys.clear();
    this.mouseDownLeft = false;
    this.touchAttackActive = false;
    this.pendingExCast = false;
    this.downButton = -1;

    const activePointerIds = Array.from(this.touchPointers.keys());
    this.touchPointers.clear();
    this.touchPinching = false;
    this.lastPinchDist = null;
    this.pendingPrepTouch = null;

    const dom = this.renderer.domElement;
    for (const pointerId of activePointerIds) {
      try {
        if (dom.hasPointerCapture?.(pointerId)) {
          dom.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore release errors.
      }
    }
  }

  private handleWindowBlur = (): void => {
    this.clearTransientInputs();
    this.virtualMoveX = 0;
    this.virtualMoveY = 0;
  };

  private handleVisibilityChange = (): void => {
    if (document.hidden) {
      this.clearTransientInputs();
      this.virtualMoveX = 0;
      this.virtualMoveY = 0;
    }
  };

  private handleMouseDown = (e: MouseEvent): void => {
    if (e.button !== 0) return;
    if (
      this.phase === 'BATTLE' &&
      !this.paused &&
      this.possessedUnitId !== null &&
      document.pointerLockElement === this.renderer.domElement
    ) {
      this.mouseDownLeft = true;
    }
  };

  private handleMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) {
      this.mouseDownLeft = false;
    }
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (
        !e.repeat &&
        this.possessedUnitId !== null &&
        this.phase === 'BATTLE' &&
        !this.paused &&
        document.pointerLockElement === this.renderer.domElement
      ) {
        this.pendingExCast = true;
      }
    }
    if (e.code === 'KeyF' && !e.repeat) {
      this.handleTogglePossession();
    }
    if (e.code === 'KeyX' && !e.repeat) {
      this.cycleBattleSpeed();
    }
    this.heldKeys.add(e.code);
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.heldKeys.delete(e.code);
  };

  private handlePointerLockChange = (): void => {
    this.clearTransientInputs();
    if (this.phase !== 'BATTLE' && this.phase !== 'RESULT') return;

    if (document.pointerLockElement === this.renderer.domElement) {
      this.wasLockedThisRun = true;
      this.paused = false;
      this.emitState();
    } else if (this.wasLockedThisRun) {
      this.paused = true;
      this.emitState();
    }
  };

  private handlePointerLockError = (): void => {
    this.clearTransientInputs();
    if (this.phase === 'BATTLE' || this.phase === 'RESULT') {
      this.paused = true;
      this.emitState();
    }
  };

  private handleLockedMouseMove = (e: MouseEvent): void => {
    if (!this.cameraControlEnabled) return;
    if (this.phase !== 'BATTLE' && this.phase !== 'RESULT') return;
    if (this.paused) return;
    if (document.pointerLockElement !== this.renderer.domElement) return;

    const maxPitch = this.possessedUnitId !== null ? POSSESS_MAX_PITCH : MAX_PITCH;
    this.yaw -= e.movementX * MOUSE_SENSITIVITY;
    this.pitch = THREE.MathUtils.clamp(
      this.pitch - e.movementY * MOUSE_SENSITIVITY,
      -maxPitch,
      maxPitch,
    );
    this.applyCameraRotation();
  };

  private handleTogglePossession(): void {
    if (
      this.phase !== 'BATTLE' ||
      this.paused ||
      document.pointerLockElement !== this.renderer.domElement
    ) {
      return;
    }

    if (this.possessedUnitId !== null) {
      this.releasePossession(true);
      return;
    }

    const candidate = this.pickUnitInViewCone();
    if (!candidate) return;
    this.enterPossession(candidate);
  }

  private pickUnitInViewCone(): RuntimeUnit | null {
    this.camera.getWorldDirection(this.forwardVec).normalize();

    let best: RuntimeUnit | null = null;
    let bestScore = Infinity;

    for (const unit of this.units) {
      if (!unit.alive) continue;
      const focusY = unit.y + (unit.def.modelHeight ?? 1.6) * 0.55;
      this.tmpToUnit.set(
        unit.x - this.camera.position.x,
        focusY - this.camera.position.y,
        unit.z - this.camera.position.z,
      );
      const dist = this.tmpToUnit.length();
      if (dist < 0.2 || dist > POSSESS_MAX_PICK_DIST) continue;

      this.tmpToUnit.divideScalar(dist);
      const dot = this.forwardVec.dot(this.tmpToUnit);
      if (dot < POSSESS_CONE_COS) continue;

      // Strongly favor units near screen center, with distance as a mild tiebreaker.
      const angle = Math.acos(THREE.MathUtils.clamp(dot, -1, 1));
      const score = angle + dist * 0.015;
      if (score < bestScore) {
        bestScore = score;
        best = unit;
      }
    }

    return best;
  }

  private enterPossession(unit: RuntimeUnit): void {
    this.possessedUnitId = unit.id;
    this.lastHudKey = '';
    this.clearTransientInputs();

    // Unit forward is (sin(yaw), 0, cos(yaw)); Three.js camera forward is (-sin(camYaw), 0, -cos(camYaw)).
    const unitFwdX = Math.sin(unit.yaw);
    const unitFwdZ = Math.cos(unit.yaw);
    this.yaw = Math.atan2(-unitFwdX, -unitFwdZ);
    this.pitch = 0;
    this.applyCameraRotation();

    setUnitSelfHidden(unit.visual, true);
    this.syncPossessedCamera(unit);
    this.setUnitCommandProvider(unit.id, this.computePossessedCommand);
    this.emitState();
  }

  private releasePossession(emit: boolean): void {
    if (this.possessedUnitId === null) return;
    const prevId = this.possessedUnitId;
    this.possessedUnitId = null;
    this.lastHudKey = '';
    this.clearTransientInputs();

    this.setUnitCommandProvider(prevId, null);
    const unit = this.units.find((u) => u.id === prevId);
    if (unit) {
      setUnitSelfHidden(unit.visual, false);
    }

    if (emit) {
      this.emitState();
    }
  }

  private syncPossessedCamera(unit: RuntimeUnit): void {
    const eyeHeight = (unit.def.modelHeight ?? 1.6) * 0.78;
    const eyeY = Math.max(MIN_CAMERA_Y, unit.y + eyeHeight);
    this.camera.position.set(unit.x, eyeY, unit.z);
  }

  private computePossessedCommand = (
    unit: RuntimeUnit,
    _allUnits: readonly RuntimeUnit[],
  ): UnitCommand => {
    this.syncPossessedCamera(unit);

    // Camera-relative horizontal XZ movement from WASD + virtual joystick.
    const keyFwd = (this.heldKeys.has('KeyW') ? 1 : 0) - (this.heldKeys.has('KeyS') ? 1 : 0);
    const keyStr = (this.heldKeys.has('KeyD') ? 1 : 0) - (this.heldKeys.has('KeyA') ? 1 : 0);
    const fwd = THREE.MathUtils.clamp(keyFwd + this.virtualMoveY, -1, 1);
    const str = THREE.MathUtils.clamp(keyStr + this.virtualMoveX, -1, 1);

    const camFwdX = -Math.sin(this.yaw);
    const camFwdZ = -Math.cos(this.yaw);
    const camRightX = Math.cos(this.yaw);
    const camRightZ = -Math.sin(this.yaw);

    let moveX = camFwdX * fwd + camRightX * str;
    let moveZ = camFwdZ * fwd + camRightZ * str;
    const moveLen = Math.hypot(moveX, moveZ);
    if (moveLen > 1) {
      moveX /= moveLen;
      moveZ /= moveLen;
    }

    // Raw center-screen raycast strictly with zero aim assist or torso-height override.
    // Ignore allies so teammates standing in front don't block the player's crosshair aim.
    this.pointerNdc.set(0, 0);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    const enemyProxies: THREE.Object3D[] = [];
    for (const candidate of this.units) {
      if (candidate.alive && candidate.team !== unit.team) {
        enemyProxies.push(candidate.visual.hitProxy);
      }
    }

    const proxyHits = this.raycaster.intersectObjects(enemyProxies, false);
    if (proxyHits.length > 0) {
      this.tmpAimPoint.copy(proxyHits[0].point);
    } else if (!this.raycaster.ray.intersectPlane(this.groundPlane, this.tmpAimPoint)) {
      this.raycaster.ray.at(POSSESS_FAR_AIM_DIST, this.tmpAimPoint);
    }

    const dx = this.tmpAimPoint.x - unit.x;
    const dz = this.tmpAimPoint.z - unit.z;
    const horizDist = Math.hypot(dx, dz);
    const aimX = horizDist > 1e-3 ? dx / horizDist : camFwdX;
    const aimZ = horizDist > 1e-3 ? dz / horizDist : camFwdZ;

    // Buffer EX input while only a normal attack windup is pending.
    const canBufferEx =
      this.pendingExCast &&
      unit.stunTimer <= 0 &&
      Boolean(unit.def.ex) &&
      unit.exCooldown <= 0 &&
      !unit.isCastingEx &&
      unit.pendingFire !== null &&
      unit.pendingFire.kind === 'normal';
    const castEx = this.pendingExCast && !canBufferEx;
    if (!canBufferEx) {
      this.pendingExCast = false;
    }

    // While stunned in 1P possession: keep mouse look, F exit, and Esc pause; ignore move/attack/EX.
    if (unit.stunTimer > 0) {
      return {
        moveX: 0,
        moveZ: 0,
        aimX,
        aimZ,
        aimPoint: {
          x: this.tmpAimPoint.x,
          y: this.tmpAimPoint.y,
          z: this.tmpAimPoint.z,
        },
        attack: false,
        castEx: false,
      };
    }

    return {
      moveX,
      moveZ,
      aimX,
      aimZ,
      aimPoint: {
        x: this.tmpAimPoint.x,
        y: this.tmpAimPoint.y,
        z: this.tmpAimPoint.z,
      },
      attack: this.mouseDownLeft || this.touchAttackActive,
      castEx,
    };
  };

  private handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private handleWheel = (e: WheelEvent): void => {
    if (
      this.phase !== 'PREP' ||
      !this.cameraControlEnabled ||
      document.pointerLockElement === this.renderer.domElement
    ) {
      return;
    }

    e.preventDefault();

    let deltaY = e.deltaY;
    if (e.deltaMode === WheelEvent.DOM_DELTA_LINE) {
      deltaY *= 16;
    } else if (e.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
      deltaY *= window.innerHeight;
    }
    deltaY = THREE.MathUtils.clamp(deltaY, -WHEEL_DELTA_CLAMP, WHEEL_DELTA_CLAMP);
    if (deltaY === 0) return;

    // Wheel up (deltaY < 0) dollies forward (zoom IN); wheel down dollies backward (zoom OUT).
    this.dollyCamera(-deltaY * WHEEL_ZOOM_SPEED);
  };

  private getPinchDistance(): number | null {
    if (this.touchPointers.size < 2) return null;
    const pts = Array.from(this.touchPointers.values());
    return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
  }

  private handleTouchPointerDown(e: PointerEvent): void {
    e.preventDefault();
    this.placementMarker.visible = false;
    try {
      this.renderer.domElement.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors.
    }

    this.touchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.touchPointers.size >= 2) {
      this.touchPinching = true;
      this.pendingPrepTouch = null;
      this.lastPinchDist = this.getPinchDistance();
      return;
    }

    this.touchPinching = false;
    this.lastPinchDist = null;
    if (this.phase === 'PREP') {
      this.pendingPrepTouch = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        dragged: false,
      };
    }
  }

  private handleTouchPointerMove(e: PointerEvent): void {
    const prev = this.touchPointers.get(e.pointerId);
    if (!prev) return;
    e.preventDefault();

    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    prev.x = e.clientX;
    prev.y = e.clientY;

    if (this.phase !== 'PREP' && this.paused) return;

    if (this.touchPointers.size >= 2) {
      this.touchPinching = true;
      this.pendingPrepTouch = null;
      const dist = this.getPinchDistance();
      if (dist !== null && this.lastPinchDist !== null) {
        this.zoomCameraByPinch(dist - this.lastPinchDist);
      }
      this.lastPinchDist = dist;
      return;
    }

    if (this.touchPinching) return;

    if (this.phase === 'PREP') {
      const pending = this.pendingPrepTouch;
      if (pending && pending.pointerId === e.pointerId) {
        if (!pending.dragged) {
          const moved = Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY);
          if (moved >= PREP_TOUCH_DRAG_THRESHOLD) {
            pending.dragged = true;
            this.applyPrepTouchAt(pending.startX, pending.startY);
            this.applyPrepTouchAt(e.clientX, e.clientY);
          }
        } else {
          this.applyPrepTouchAt(e.clientX, e.clientY);
        }
      }
      return;
    }

    // BATTLE / RESULT: 한 손가락 드래그로 시야 회전
    this.rotateCameraByDelta(dx, dy);
  }

  private handleCanvasPointerEnd = (e: PointerEvent): void => {
    if (e.pointerType !== 'touch') return;
    if (!this.touchPointers.has(e.pointerId)) return;

    const isCancel = e.type === 'pointercancel' || e.type === 'lostpointercapture';
    const pending = this.pendingPrepTouch;

    if (
      !isCancel &&
      this.phase === 'PREP' &&
      !this.touchPinching &&
      pending &&
      pending.pointerId === e.pointerId &&
      !pending.dragged
    ) {
      this.applyPrepTouchAt(e.clientX, e.clientY);
    }

    this.touchPointers.delete(e.pointerId);
    if (e.type !== 'lostpointercapture') {
      try {
        if (this.renderer.domElement.hasPointerCapture?.(e.pointerId)) {
          this.renderer.domElement.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors.
      }
    }

    if (pending && pending.pointerId === e.pointerId) {
      this.pendingPrepTouch = null;
    }
    if (this.touchPointers.size < 2) {
      this.lastPinchDist = null;
    }
    if (this.touchPointers.size === 0) {
      this.touchPinching = false;
    }
  };

  private applyPrepTouchAt(clientX: number, clientY: number): void {
    this.placementMarker.visible = false;
    if (this.prepTouchMode === 'place') {
      const def = getUnitDef(this.selectedUnitId);
      if (!def) return;
      const hit = this.raycastFloorAt(clientX, clientY);
      if (!hit || !this.isInsideArena(hit.x, hit.z, def.radius)) return;
      if (this.hasUnitOverlap(hit.x, hit.z, def.radius)) return;
      this.spawnUnit(def, this.selectedTeam, hit.x, hit.z);
      this.emitState();
    } else {
      const unit = this.raycastUnitAt(clientX, clientY);
      if (!unit) return;
      this.removeUnit(unit.id);
      this.emitState();
    }
  }

  private handlePointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      this.handleTouchPointerDown(e);
      return;
    }
    if (this.phase !== 'PREP') return;
    if (e.button !== 0 && e.button !== 2) return;

    this.downButton = e.button;
    if (e.button === 0) {
      this.tryPlaceUnitAt(e.clientX, e.clientY);
    } else {
      this.placementMarker.visible = false;
      this.tryRemoveUnitAt(e.clientX, e.clientY);
    }
  };

  private handlePointerLeave = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    this.placementMarker.visible = false;
  };

  private handlePointerMove = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      this.handleTouchPointerMove(e);
      return;
    }
    if (this.phase !== 'PREP') {
      this.placementMarker.visible = false;
      return;
    }

    // Clear drag state if the button was released outside the window.
    if (this.downButton === 0 && (e.buttons & 1) === 0) {
      this.downButton = -1;
    } else if (this.downButton === 2 && (e.buttons & 2) === 0) {
      this.downButton = -1;
    }

    if (this.downButton === 2) {
      this.placementMarker.visible = false;
      this.tryRemoveUnitAt(e.clientX, e.clientY);
      return;
    }

    const def = getUnitDef(this.selectedUnitId);
    if (!def) {
      this.placementMarker.visible = false;
      return;
    }

    const hit = this.raycastFloorAt(e.clientX, e.clientY);
    if (!hit || !this.isInsideArena(hit.x, hit.z, def.radius)) {
      this.placementMarker.visible = false;
      return;
    }

    const overlaps = this.hasUnitOverlap(hit.x, hit.z, def.radius);
    if (this.downButton === 0) {
      if (!overlaps) {
        this.spawnUnit(def, this.selectedTeam, hit.x, hit.z);
        this.emitState();
      }
      this.placementMarker.visible = false;
      return;
    }

    updatePlacementMarker(this.placementMarker, !overlaps, hit.x, hit.z, this.selectedTeam, def.radius);
  };

  private handlePointerUp = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    if (e.button === this.downButton) {
      this.downButton = -1;
    }
  };

  private hasUnitOverlap(x: number, z: number, radius: number): boolean {
    for (const unit of this.units) {
      if (!unit.alive) continue;
      // Match applySeparation() spacing so newly placed units never push apart at battle start.
      const minDist = unit.def.radius + radius + 0.14;
      const dx = unit.x - x;
      const dz = unit.z - z;
      if (dx * dx + dz * dz < minDist * minDist) return true;
    }
    return false;
  }

  private tryPlaceUnitAt(clientX: number, clientY: number): void {
    const def = getUnitDef(this.selectedUnitId);
    if (!def) return;
    const hit = this.raycastFloorAt(clientX, clientY);
    if (!hit || !this.isInsideArena(hit.x, hit.z, def.radius)) return;
    if (this.hasUnitOverlap(hit.x, hit.z, def.radius)) return;
    this.spawnUnit(def, this.selectedTeam, hit.x, hit.z);
    this.emitState();
    this.placementMarker.visible = false;
  }

  private tryRemoveUnitAt(clientX: number, clientY: number): void {
    const unit = this.raycastUnitAt(clientX, clientY);
    if (!unit) return;
    this.removeUnit(unit.id);
    this.emitState();
  }

  private updatePointerNdcFromClient(clientX: number, clientY: number): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  }

  private raycastFloorAt(clientX: number, clientY: number): THREE.Vector3 | null {
    this.updatePointerNdcFromClient(clientX, clientY);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObject(this.floorMesh, false);
    return hits.length > 0 ? hits[0].point : null;
  }

  private raycastUnitAt(clientX: number, clientY: number): RuntimeUnit | null {
    this.updatePointerNdcFromClient(clientX, clientY);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    const targets: THREE.Object3D[] = this.units.map((u) => u.visual.hitProxy);
    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length === 0) return null;

    const ownerId = hits[0].object.userData.unitId as number | undefined;
    if (ownerId === undefined) return null;
    return this.units.find((u) => u.id === ownerId) ?? null;
  }

  private isInsideArena(x: number, z: number, radius: number): boolean {
    const maxX = HALF_W - radius - 0.15;
    const maxZ = HALF_D - radius - 0.15;
    return Math.abs(x) <= maxX && Math.abs(z) <= maxZ;
  }

  private spawnFromSnapshot(entries: readonly PlacementEntry[]): void {
    for (const entry of entries) {
      const def = getUnitDef(entry.defId);
      if (!def) continue;
      this.spawnUnit(def, entry.team, entry.x, entry.z);
    }
  }

  private spawnUnit(def: UnitDef, team: Team, x: number, z: number): RuntimeUnit {
    const id = this.nextUnitId++;
    const visual = createUnitVisual(def, team, id);
    const yaw = team === 'blue' ? Math.PI / 2 : -Math.PI / 2;

    const unit: RuntimeUnit = {
      id,
      def,
      team,
      x,
      y: 0,
      z,
      vx: 0,
      vz: 0,
      yaw,
      hp: def.maxHp,
      alive: true,
      attackCooldown: 0,
      exCooldown: 0,
      isCastingEx: false,
      exElapsed: 0,
      isAltForm: false,
      altFormTimer: 0,
      stunTimer: 0,
      dashDelayTimer: 0,
      dashTimer: 0,
      dashDirX: 0,
      dashDirZ: 0,
      dashSpeed: 0,
      pendingFire: null,
      lastHitDirX: team === 'blue' ? -1 : 1,
      lastHitDirZ: 0,
      lastHitForce: 5,
      ragdoll: null,
      visual,
    };

    visual.root.position.set(x, 0, z);
    visual.root.rotation.y = yaw;
    this.scene.add(visual.root);
    this.units.push(unit);
    this.knockbacks.set(id, { x: 0, y: 0, z: 0 });
    return unit;
  }

  private removeUnit(unitId: number): void {
    const idx = this.units.findIndex((u) => u.id === unitId);
    if (idx === -1) return;
    const [unit] = this.units.splice(idx, 1);
    unit.pendingFire = null;
    this.scene.remove(unit.visual.root);
    disposeUnitVisual(unit.visual);
    this.knockbacks.delete(unitId);
    this.commandProviders.delete(unitId);
    this.attackTriggeredIds.delete(unitId);
    this.removeBurstsForUnit(unitId);
  }

  private clearEntities(): void {
    for (const unit of this.units) {
      unit.pendingFire = null;
      this.scene.remove(unit.visual.root);
      disposeUnitVisual(unit.visual);
    }
    this.units = [];

    for (const proj of this.projectiles) {
      this.scene.remove(proj.mesh);
      disposeObject3D(proj.mesh);
    }
    this.projectiles = [];

    this.effects.clear();
    this.activeBursts = [];
    this.knockbacks.clear();
    this.commandProviders.clear();
    this.attackTriggeredIds.clear();
  }

  private updateCamera(realDt: number): void {
    if (!this.cameraControlEnabled) return;
    if (this.phase !== 'PREP' && this.paused) return;
    // Free-fly camera movement is disabled while directly possessing a unit.
    if (this.phase === 'BATTLE' && this.possessedUnitId !== null) return;

    const keyFwd = (this.heldKeys.has('KeyW') ? 1 : 0) - (this.heldKeys.has('KeyS') ? 1 : 0);
    const keyStr = (this.heldKeys.has('KeyD') ? 1 : 0) - (this.heldKeys.has('KeyA') ? 1 : 0);
    const fwd = THREE.MathUtils.clamp(keyFwd + this.virtualMoveY, -1, 1);
    const str = THREE.MathUtils.clamp(keyStr + this.virtualMoveX, -1, 1);
    const up =
      (this.heldKeys.has('Space') ? 1 : 0) -
      (this.heldKeys.has('ShiftLeft') || this.heldKeys.has('ShiftRight') ? 1 : 0);

    if (fwd === 0 && str === 0 && up === 0) return;

    this.moveVec.set(0, 0, 0);

    if (this.phase === 'PREP') {
      // Fixed downward-angled tactical view: pan along XZ plane relative to fixed yaw.
      this.forwardVec.set(-Math.sin(this.prepYaw), 0, -Math.cos(this.prepYaw));
      this.rightVec.set(Math.cos(this.prepYaw), 0, -Math.sin(this.prepYaw));

      this.moveVec.addScaledVector(this.forwardVec, fwd);
      this.moveVec.addScaledVector(this.rightVec, str);
      if (this.moveVec.lengthSq() > 1) {
        this.moveVec.normalize();
      }
      this.camera.position.addScaledVector(this.moveVec, PREP_MOVE_SPEED * realDt);
      this.camera.position.y += up * VERTICAL_MOVE_SPEED * realDt;
    } else {
      // Free-fly spectator view along camera forward/right basis vectors + world vertical.
      this.camera.getWorldDirection(this.forwardVec).normalize();
      this.rightVec.crossVectors(this.forwardVec, this.worldUp).normalize();

      this.moveVec.addScaledVector(this.forwardVec, fwd);
      this.moveVec.addScaledVector(this.rightVec, str);
      if (this.moveVec.lengthSq() > 1) {
        this.moveVec.normalize();
      }
      this.camera.position.addScaledVector(this.moveVec, FLY_MOVE_SPEED * realDt);
      this.camera.position.y += up * VERTICAL_MOVE_SPEED * realDt;
    }

    this.camera.position.y = THREE.MathUtils.clamp(
      this.camera.position.y,
      MIN_CAMERA_Y,
      MAX_CAMERA_Y,
    );
  }

  private loop = (now: number): void => {
    if (this.disposed) return;
    const realDt = Math.min(0.05, Math.max(0, (now - this.lastTime) / 1000));
    this.lastTime = now;

    this.updateCamera(realDt);

    if (this.phase === 'BATTLE' || this.phase === 'RESULT') {
      if (!this.paused) {
        this.effects.updateShake(realDt);
        let remaining = realDt * BATTLE_SPEEDS[this.speedIndex];
        let stateChanged = false;
        while (remaining > 1e-6) {
          const stepDt = Math.min(remaining, MAX_SIM_SUBSTEP);
          if (this.stepSimulation(stepDt)) {
            stateChanged = true;
          }
          remaining -= stepDt;
        }
        if (stateChanged) {
          this.emitState();
        }
      }
    } else {
      for (const unit of this.units) {
        updateUnitVisual(unit, realDt, this.camera.quaternion, false, false);
      }
    }

    // Keep first-person camera locked to possessed unit eye position right before render.
    if (this.possessedUnitId !== null && this.phase === 'BATTLE') {
      const possessed = this.units.find((u) => u.id === this.possessedUnitId && u.alive);
      if (possessed) {
        this.syncPossessedCamera(possessed);
      } else {
        this.releasePossession(true);
      }
    }

    // Billboard living unit health bars right before rendering so they stay screen-aligned.
    for (const unit of this.units) {
      billboardUnitHealthBar(unit, this.camera.quaternion);
    }

    this.effects.applyCameraShake(this.camera);
    this.renderer.render(this.scene, this.camera);
    this.effects.restoreCameraShake(this.camera);
    this.rafId = requestAnimationFrame(this.loop);
  };

  private stepSimulation(dt: number): boolean {
    if (dt <= 0) return false;

    const prevCounts = this.countUnits();

    // 1. Tick cooldowns, stun, and alt-form timers, then gather commands (default: AI)
    const commands = new Map<number, UnitCommand>();
    for (const unit of this.units) {
      if (!unit.alive) continue;
      if (unit.exCooldown > 0) {
        unit.exCooldown = Math.max(0, unit.exCooldown - dt);
      }
      if (unit.isCastingEx) {
        unit.exElapsed += dt;
      } else {
        unit.exElapsed = 0;
      }
      if (unit.stunTimer > 0) {
        unit.stunTimer = Math.max(0, unit.stunTimer - dt);
      }
      if (unit.isAltForm && unit.def.altForm?.formDuration !== undefined) {
        unit.altFormTimer = Math.max(0, unit.altFormTimer - dt);
        if (unit.altFormTimer === 0) {
          unit.isAltForm = false;
          setAltFormVisual(unit.visual, false);
        }
      }
      const customProvider = this.commandProviders.get(unit.id);
      if (customProvider) {
        commands.set(unit.id, customProvider(unit, this.units));
      } else if (unit.def.isDummy) {
        commands.set(unit.id, {
          moveX: 0,
          moveZ: 0,
          aimX: 0,
          aimZ: 0,
          attack: false,
          castEx: false,
        });
      } else {
        commands.set(unit.id, computeAiCommand(unit, this.units));
      }
    }

    // 2. Execute UnitCommands (movement, facing, delayed fire queuing)
    for (const unit of this.units) {
      if (!unit.alive) continue;
      const cmd = commands.get(unit.id);
      if (cmd) {
        this.applyUnitCommand(unit, cmd, dt);
      }
      this.stepPendingFire(unit, dt);
    }

    // 3. Apply separation steering so living units never stack
    this.applySeparation();

    // 4. Clamp living units inside arena bounds (dead units are handled by ragdoll physics).
    for (const unit of this.units) {
      if (!unit.alive) continue;
      const maxX = HALF_W - unit.def.radius - 0.12;
      const maxZ = HALF_D - unit.def.radius - 0.12;
      if (unit.x < -maxX) unit.x = -maxX;
      if (unit.x > maxX) unit.x = maxX;
      if (unit.z < -maxZ) unit.z = -maxZ;
      if (unit.z > maxZ) unit.z = maxZ;
    }

    // 5. Update bursts, projectiles & effects
    this.stepBursts(dt);
    this.stepProjectiles(dt);
    this.effects.update(dt);

    // 6. Update visuals & ragdolls
    for (const unit of this.units) {
      if (!unit.alive) {
        stepDeathRagdoll(unit, dt, HALF_W, HALF_D);
      }
      const isMoving = unit.alive && Math.hypot(unit.vx, unit.vz) > 0.2;
      const attackTriggered = this.attackTriggeredIds.has(unit.id);
      const inCombat = unit.alive && this.hasCombatTargetInRange(unit);
      updateUnitVisual(unit, dt, this.camera.quaternion, isMoving, attackTriggered, inCombat);
    }
    this.attackTriggeredIds.clear();

    // 7. Check victory/draw condition while in BATTLE
    const nextCounts = this.countUnits();
    let changed =
      nextCounts.blueAlive !== prevCounts.blueAlive ||
      nextCounts.redAlive !== prevCounts.redAlive;

    if (this.phase === 'BATTLE' && (nextCounts.blueAlive === 0 || nextCounts.redAlive === 0)) {
      this.releasePossession(false);
      this.phase = 'RESULT';
      if (nextCounts.blueAlive === 0 && nextCounts.redAlive === 0) {
        this.result = 'draw';
      } else if (nextCounts.redAlive === 0) {
        this.result = 'blue_win';
      } else {
        this.result = 'red_win';
      }
      changed = true;
    }

    if (!changed && this.possessedUnitId !== null) {
      const possessed = this.units.find((u) => u.id === this.possessedUnitId && u.alive);
      if (possessed) {
        const cdText = possessed.exCooldown > 0 ? possessed.exCooldown.toFixed(1) : 'ready';
        const altText = possessed.isAltForm
          ? possessed.def.altForm?.formDuration !== undefined
            ? possessed.altFormTimer.toFixed(1)
            : 'perm'
          : 'base';
        const stunText = possessed.stunTimer > 0 ? possessed.stunTimer.toFixed(1) : 'ok';
        const hpKey = Math.ceil(possessed.hp);
        const hudKey = `${possessed.id}:${cdText}:${altText}:${stunText}:${hpKey}`;
        if (hudKey !== this.lastHudKey) {
          this.lastHudKey = hudKey;
          changed = true;
        }
      }
    }

    return changed;
  }

  private applyUnitCommand(unit: RuntimeUnit, cmd: UnitCommand, dt: number): void {
    const activeStats = getActiveUnitStats(unit.def, unit.isAltForm);
    const isStunned = unit.stunTimer > 0;

    // Movement: dash overrides walk velocity while active; stun disables voluntary movement.
    let moveVx = 0;
    let moveVz = 0;
    if (isStunned) {
      unit.dashDelayTimer = 0;
      unit.dashTimer = 0;
      unit.dashSpeed = 0;
    } else if (unit.dashDelayTimer > 0) {
      unit.dashDelayTimer = Math.max(0, unit.dashDelayTimer - dt);
    } else if (unit.dashTimer > 0) {
      unit.dashTimer = Math.max(0, unit.dashTimer - dt);
      moveVx = unit.dashDirX * unit.dashSpeed;
      moveVz = unit.dashDirZ * unit.dashSpeed;
      if (unit.dashTimer === 0) {
        unit.dashSpeed = 0;
      }
    } else {
      const moveLen = Math.hypot(cmd.moveX, cmd.moveZ);
      const scale = moveLen > 1 ? 1 / moveLen : 1;
      moveVx = cmd.moveX * scale * activeStats.speed;
      moveVz = cmd.moveZ * scale * activeStats.speed;
    }

    const kb = this.knockbacks.get(unit.id);
    const kbX = kb ? kb.x : 0;
    const kbZ = kb ? kb.z : 0;
    if (kb) {
      // Apply knockback hop gravity and pull back to ground.
      if (unit.y > 0 || kb.y > 0) {
        kb.y -= LIVING_HOP_GRAVITY * dt;
        unit.y += kb.y * dt;
        if (unit.y <= 0) {
          unit.y = 0;
          kb.y = 0;
        }
      }

      const dampingRate = unit.y > 0 ? 1.5 : 5.6;
      const decay = Math.exp(-dampingRate * dt);
      kb.x *= decay;
      kb.z *= decay;
      if (Math.abs(kb.x) < 0.02) kb.x = 0;
      if (Math.abs(kb.z) < 0.02) kb.z = 0;
    }

    unit.vx = moveVx;
    unit.vz = moveVz;
    unit.x += (moveVx + kbX) * dt;
    unit.z += (moveVz + kbZ) * dt;

    // Smooth yaw rotation toward aim vector
    const aimLen = Math.hypot(cmd.aimX, cmd.aimZ);
    if (aimLen > 1e-4) {
      const targetYaw = Math.atan2(cmd.aimX, cmd.aimZ);
      let diff = targetYaw - unit.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      unit.yaw += diff * Math.min(1, dt * 11);
    }

    // Cooldown tick
    if (unit.attackCooldown > 0) {
      unit.attackCooldown = Math.max(0, unit.attackCooldown - dt);
    }

    // Queue EX skill (pendingFire starts on the configured clip sequence step).
    if (isStunned) return;
    const isPossessed = unit.id === this.possessedUnitId;
    if (
      cmd.castEx &&
      unit.def.ex &&
      unit.exCooldown <= 0 &&
      !unit.isCastingEx &&
      !unit.pendingFire
    ) {
      const ex = unit.def.ex;
      const effectiveRange = ex.range ?? activeStats.range;
      const aimX = aimLen > 1e-4 ? cmd.aimX / aimLen : Math.sin(unit.yaw);
      const aimZ = aimLen > 1e-4 ? cmd.aimZ / aimLen : Math.cos(unit.yaw);
      const aimPoint = cmd.aimPoint
        ? { ...cmd.aimPoint }
        : {
            x: unit.x + aimX * effectiveRange,
            y: ex.kind === 'arc_aoe' ? 0.1 : unit.def.hitHeight,
            z: unit.z + aimZ * effectiveRange,
          };

      const target = isPossessed
        ? null
        : this.findClosestLivingEnemyToPoint(unit.team, aimPoint.x, aimPoint.z);
      const animScale = Math.max(ex.animTimeScale ?? 1, 0.1);
      const effectiveFireDelay = ex.fireDelay / animScale;

      unit.exCooldown = ex.cooldown;
      unit.isCastingEx = true;
      unit.exElapsed = 0;
      this.removeBurstsForUnit(unit.id);

      // Start optional dash movement after dashDelay along the locked horizontal aim direction.
      if (ex.dashDuration && ex.dashDuration > 0 && ex.dashSpeed && ex.dashSpeed > 0) {
        const dashDirX = isPossessed ? -Math.sin(this.yaw) : aimX;
        const dashDirZ = isPossessed ? -Math.cos(this.yaw) : aimZ;
        const dLen = Math.hypot(dashDirX, dashDirZ);
        unit.dashDirX = dLen > 1e-4 ? dashDirX / dLen : Math.sin(unit.yaw);
        unit.dashDirZ = dLen > 1e-4 ? dashDirZ / dLen : Math.cos(unit.yaw);
        unit.dashSpeed = ex.dashSpeed * animScale;
        unit.dashDelayTimer = Math.max(0, (ex.dashDelay ?? 0) / animScale);
        unit.dashTimer = ex.dashDuration / animScale;
      }

      const lockedTargetId = target ? target.id : null;
      const capturedAimPoint: Vec3Like = { ...aimPoint };
      const capturedAimX = aimX;
      const capturedAimZ = aimZ;

      startExVisual(
        unit.visual,
        unit.def,
        unit.isAltForm,
        effectiveFireDelay,
        (stepIndex, sequenceLength) => {
          if (!unit.alive || unit.stunTimer > 0 || !unit.isCastingEx) return;
          const fireStep = Math.min(
            Math.max(ex.fireOnExStep ?? sequenceLength - 1, 0),
            sequenceLength - 1,
          );
          if (stepIndex !== fireStep) return;

          unit.pendingFire = {
            kind: 'ex',
            timer: Math.max(0, effectiveFireDelay),
            targetId: lockedTargetId,
            aimPoint: { ...capturedAimPoint },
            aimX: capturedAimX,
            aimZ: capturedAimZ,
          };
        },
      );
      return;
    }

    // Queue delayed normal attack via dt-based pendingFire (never cancels an active EX cast).
    if (cmd.attack && unit.attackCooldown <= 0 && !unit.pendingFire && !unit.isCastingEx) {
      const aimX = aimLen > 1e-4 ? cmd.aimX / aimLen : Math.sin(unit.yaw);
      const aimZ = aimLen > 1e-4 ? cmd.aimZ / aimLen : Math.cos(unit.yaw);
      const aimPoint = cmd.aimPoint
        ? { ...cmd.aimPoint }
        : {
            x: unit.x + aimX * activeStats.range,
            y: unit.def.attackKind === 'arc_aoe' ? 0.1 : unit.def.hitHeight,
            z: unit.z + aimZ * activeStats.range,
          };

      const target = isPossessed
        ? null
        : this.findClosestLivingEnemyToPoint(unit.team, aimPoint.x, aimPoint.z);
      unit.pendingFire = {
        kind: 'normal',
        timer: Math.max(0, unit.def.fireDelay),
        targetId: target ? target.id : null,
        aimPoint,
        aimX,
        aimZ,
      };
      let burstDuration = this.computeBurstDuration(
        activeStats.burstCount,
        activeStats.burstInterval,
        activeStats.burstIntervals,
      );
      for (const sub of activeStats.subVolleys) {
        const subDuration =
          Math.max(0, sub.startDelay ?? 0) +
          this.computeBurstDuration(sub.burstCount, sub.burstInterval, sub.burstIntervals);
        if (subDuration > burstDuration) {
          burstDuration = subDuration;
        }
      }
      unit.attackCooldown = Math.max(
        activeStats.attackCooldown,
        unit.def.fireDelay + burstDuration + 0.05,
      );
      this.attackTriggeredIds.add(unit.id);
    }
  }

  private stepPendingFire(unit: RuntimeUnit, dt: number): void {
    const pending = unit.pendingFire;
    if (!pending) return;

    // Track locked target while it lives; if it dies, keep last recorded position.
    if (pending.targetId !== null) {
      const locked = this.units.find((u) => u.id === pending.targetId && u.alive);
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
      this.executeAttack(unit, pending);
    }
  }

  private executeAttack(unit: RuntimeUnit, pending: PendingFire): void {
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

      this.fireBurstShot(unit, burst);
      burst.shotsFired = 1;
      if (burst.totalShots > 1) {
        burst.timer = this.getNextBurstInterval(burst, burst.shotsFired);
        this.activeBursts.push(burst);
      }

      if (ex.subVolleys && ex.subVolleys.length > 0) {
        for (const sub of ex.subVolleys) {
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
            this.fireBurstShot(unit, subBurst);
            subBurst.shotsFired = 1;
            if (subBurst.totalShots > 1) {
              subBurst.timer = this.getNextBurstInterval(subBurst, subBurst.shotsFired);
              this.activeBursts.push(subBurst);
            }
          } else {
            this.activeBursts.push(subBurst);
          }
        }
      }

      if (ex.triggersAltForm && def.altForm) {
        unit.isAltForm = true;
        unit.altFormTimer = def.altForm.formDuration ?? 0;
        setAltFormVisual(unit.visual, true);
      }
      return;
    }

    if (def.attackKind === 'melee') {
      const isPossessed = unit.id === this.possessedUnitId;
      let target: RuntimeUnit | null = null;
      if (isPossessed) {
        let bestDistSq = Infinity;
        for (const candidate of this.units) {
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
        target = this.findClosestLivingEnemyToPoint(unit.team, pending.aimPoint.x, pending.aimPoint.z);
      }
      if (!target) return;
      const dx = target.x - unit.x;
      const dz = target.z - unit.z;
      const dist = Math.hypot(dx, dz);
      if (dist > activeStats.range + target.def.radius * 0.95) return;

      const dirX = isPossessed ? pending.aimX : dist > 1e-4 ? dx / dist : pending.aimX;
      const dirZ = isPossessed ? pending.aimZ : dist > 1e-4 ? dz / dist : pending.aimZ;
      this.applyDamage(target, activeStats.damage, dirX, dirZ, activeStats.knockback);
      this.effects.spawnImpact(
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

      this.fireBurstShot(unit, burst);
      burst.shotsFired = 1;
      if (burst.totalShots > 1) {
        burst.timer = this.getNextBurstInterval(burst, burst.shotsFired);
        this.activeBursts.push(burst);
      }

      for (const sub of activeStats.subVolleys) {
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
          this.fireBurstShot(unit, subBurst);
          subBurst.shotsFired = 1;
          if (subBurst.totalShots > 1) {
            subBurst.timer = this.getNextBurstInterval(subBurst, subBurst.shotsFired);
            this.activeBursts.push(subBurst);
          }
        } else {
          this.activeBursts.push(subBurst);
        }
      }
      return;
    }
  }

  private computeSpreadOffsets(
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

  private fireBurstShot(unit: RuntimeUnit, burst: ActiveBurst): void {
    const { def } = unit;

    // Refresh aim point if locked to a still-living AI target; possessed bursts keep raw aim.
    let aimPoint = burst.baseAimPoint;
    if (burst.targetId !== null) {
      const locked = this.units.find((u) => u.id === burst.targetId && u.alive);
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
      const { yawOffset, pitchOffset } = this.computeSpreadOffsets(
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
        const nodeList =
          burst.muzzleNodeNames ?? (hasSpawnOffsets ? undefined : ['fire_01']);

        const shotSeq = burst.shotsFired * burst.pelletsPerShot + pelletIndex;
        if (nodeList && resolveMuzzleWorldPos(unit, nodeList, shotSeq, this.tmpMuzzlePos)) {
          startX = this.tmpMuzzlePos.x;
          startY = Math.max(0.1, this.tmpMuzzlePos.y);
          startZ = this.tmpMuzzlePos.z;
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
            this.effects.spawnMuzzleFlash(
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
        this.spawnProjectile(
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
        resolveMuzzleWorldPos(unit, burst.muzzleNodeNames, burst.shotsFired, this.tmpMuzzlePos)
      ) {
        startX = this.tmpMuzzlePos.x;
        startY = Math.max(0.2, this.tmpMuzzlePos.y);
        startZ = this.tmpMuzzlePos.z;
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
        this.effects.spawnMuzzleFlash(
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

      this.spawnProjectile(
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

  private getNextBurstInterval(burst: ActiveBurst, shotsFired: number): number {
    if (burst.intervals && burst.intervals.length > 0) {
      const idx = Math.min(Math.max(0, shotsFired - 1), burst.intervals.length - 1);
      return Math.max(0.01, burst.intervals[idx]);
    }
    return burst.interval;
  }

  private computeBurstDuration(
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

  private stepBursts(dt: number): void {
    for (let i = this.activeBursts.length - 1; i >= 0; i -= 1) {
      const burst = this.activeBursts[i];
      const unit = this.units.find((u) => u.id === burst.unitId && u.alive);
      if (!unit || unit.stunTimer > 0) {
        this.activeBursts.splice(i, 1);
        continue;
      }

      burst.timer -= dt;
      while (burst.timer <= 0 && burst.shotsFired < burst.totalShots) {
        this.fireBurstShot(unit, burst);
        burst.shotsFired += 1;
        if (burst.shotsFired < burst.totalShots) {
          burst.timer += this.getNextBurstInterval(burst, burst.shotsFired);
        }
      }

      if (burst.shotsFired >= burst.totalShots) {
        this.activeBursts.splice(i, 1);
      }
    }
  }

  private removeBurstsForUnit(unitId: number): void {
    for (let i = this.activeBursts.length - 1; i >= 0; i -= 1) {
      if (this.activeBursts[i].unitId === unitId) {
        this.activeBursts.splice(i, 1);
      }
    }
  }

  private spawnProjectile(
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
    this.scene.add(mesh);

    this.projectiles.push({
      ...params,
      id: this.nextProjectileId++,
      age: 0,
      traveled: 0,
      mesh,
    });
  }

  private computeProjectileDamage(p: RuntimeProjectile): number {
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

  private stepProjectiles(dt: number): void {
    for (let i = this.projectiles.length - 1; i >= 0; i -= 1) {
      const p = this.projectiles[i];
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

        for (const target of this.units) {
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
            this.detonateSplash(p);
            remove = true;
          } else if (this.tryReflectProjectile(bestTarget, p)) {
            // 도탄 성공: 탄환 유지(remove = false), traveled는 리셋하지 않고 계속 누적
          } else {
            const speed = Math.hypot(p.vx, p.vz) || 1;
            this.applyDamage(
              bestTarget,
              this.computeProjectileDamage(p),
              p.vx / speed,
              p.vz / speed,
              p.knockback,
            );
            if (p.stunDuration > 0) {
              this.applyStun(bestTarget, p.stunDuration);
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
            this.effects.spawnImpact(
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
          this.detonateSplash(p);
          remove = true;
        } else if (!remove && p.y <= 0.05 && p.vy < 0) {
          const velLen = Math.hypot(p.vx, p.vy, p.vz) || 1;
          this.effects.spawnImpact(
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
          this.detonateSplash(p);
          remove = true;
        }
      }

      if (remove) {
        this.scene.remove(p.mesh);
        disposeObject3D(p.mesh);
        this.projectiles.splice(i, 1);
      }
    }
  }

  private getActiveShield(unit: RuntimeUnit): ExShieldDef | undefined {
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

  private tryReflectProjectile(target: RuntimeUnit, p: RuntimeProjectile): boolean {
    const shield = this.getActiveShield(target);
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
    const hitDamage = this.computeProjectileDamage(p);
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
    this.effects.spawnMuzzleFlash(p.x, p.y, p.z, dirX, dirY, dirZ, 0x7dd3fc, 0.5);

    // 방패 막을 때의 피해/밀림 (원래 탄 진행 방향으로 살짝만 밀림)
    if (blockedDmg > 0 || blockedKb > 0) {
      this.applyDamage(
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

  private detonateSplash(p: RuntimeProjectile): void {
    const baseDamage = this.computeProjectileDamage(p);
    const expY = Math.max(0.22, p.y);
    if (p.impactEffect === 'flame') {
      this.effects.spawnImpact(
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
      this.effects.spawnExplosion(p.x, expY, p.z, p.splashRadius, p.explosionColor, 0.44);
      const shakeIntensity = Math.min(0.85, 0.2 + p.splashRadius * 0.11);
      this.effects.addCameraShake(p.x, expY, p.z, shakeIntensity, this.camera.position);
    }

    for (const target of this.units) {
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
      const activeShield = this.getActiveShield(target);
      const splashDmgMult = activeShield ? (activeShield.splashDamageMultiplier ?? 0.5) : 1;
      const splashKbMult = activeShield ? (activeShield.splashKnockbackMultiplier ?? 0.5) : 1;
      this.applyDamage(
        target,
        baseDamage * damageScale * splashDmgMult,
        dirX,
        dirZ,
        p.knockback * knockbackScale * splashKbMult,
      );
      if (p.stunDuration > 0) {
        this.applyStun(target, p.stunDuration);
      }
    }
  }

  private applyStun(target: RuntimeUnit, duration: number): void {
    if (!target.alive || duration <= 0) return;
    target.stunTimer = Math.max(target.stunTimer, duration);
    target.pendingFire = null;
    this.attackTriggeredIds.delete(target.id);
    this.removeBurstsForUnit(target.id);
    target.dashDelayTimer = 0;
    target.dashTimer = 0;
    target.dashSpeed = 0;
    target.isCastingEx = false;
    target.exElapsed = 0;
    cancelExVisual(target.visual);
    if (target.id === this.possessedUnitId) {
      this.pendingExCast = false;
    }
  }

  private applyDamage(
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

    const kb = this.knockbacks.get(target.id);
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
      this.attackTriggeredIds.delete(target.id);
      this.removeBurstsForUnit(target.id);
      cancelExVisual(target.visual);
      if (target.id === this.possessedUnitId) {
        this.releasePossession(false);
      }
      target.ragdoll = launchDeathRagdoll(target, dirX, dirZ, impulse, carriedVy);
    }
  }

  private applySeparation(): void {
    for (let i = 0; i < this.units.length; i += 1) {
      const a = this.units[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < this.units.length; j += 1) {
        const b = this.units[j];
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

  private findClosestLivingEnemyToPoint(team: Team, x: number, z: number): RuntimeUnit | null {
    let best: RuntimeUnit | null = null;
    let bestDistSq = Infinity;
    for (const u of this.units) {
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

  private hasCombatTargetInRange(unit: RuntimeUnit): boolean {
    if (unit.def.isDummy) return false;
    if (unit.pendingFire !== null) return true;
    for (const burst of this.activeBursts) {
      if (burst.unitId === unit.id) return true;
    }

    const activeStats = getActiveUnitStats(unit.def, unit.isAltForm);
    if (activeStats.range <= 0) return false;

    for (const candidate of this.units) {
      if (!candidate.alive || candidate.team === unit.team) continue;
      const dx = candidate.x - unit.x;
      const dz = candidate.z - unit.z;
      const maxDist = activeStats.range + candidate.def.radius + 0.5;
      if (dx * dx + dz * dz <= maxDist * maxDist) return true;
    }
    return false;
  }

  private countUnits(): {
    blueAlive: number;
    redAlive: number;
    blueTotal: number;
    redTotal: number;
  } {
    let blueAlive = 0;
    let redAlive = 0;
    let blueTotal = 0;
    let redTotal = 0;

    for (const u of this.units) {
      if (u.team === 'blue') {
        blueTotal += 1;
        if (u.alive) blueAlive += 1;
      } else {
        redTotal += 1;
        if (u.alive) redAlive += 1;
      }
    }
    return { blueAlive, redAlive, blueTotal, redTotal };
  }

  private emitState(): void {
    this.onStateChange(this.getSnapshot());
  }
}