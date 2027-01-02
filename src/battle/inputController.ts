import * as THREE from 'three';
import type {
  CommandProvider,
  GamePhase,
  RuntimeUnit,
  Team,
  UnitCommand,
  UnitDef,
} from '../types';
import { getUnitDef } from '../units';
import { setUnitSelfHidden, updatePlacementMarker } from '../visuals';
import {
  DEFAULT_PREP_CAMERA_POS,
  DEFAULT_PREP_TARGET,
  FLY_MOVE_SPEED,
  HALF_D,
  HALF_W,
  MAX_CAMERA_Y,
  MAX_PITCH,
  MIN_CAMERA_Y,
  MOUSE_SENSITIVITY,
  PINCH_ZOOM_SPEED,
  POSSESS_CONE_COS,
  POSSESS_FAR_AIM_DIST,
  POSSESS_MAX_PICK_DIST,
  POSSESS_MAX_PITCH,
  PREP_MOVE_SPEED,
  PREP_TOUCH_DRAG_THRESHOLD,
  TOUCH_LOOK_SENSITIVITY,
  VERTICAL_MOVE_SPEED,
  WHEEL_DELTA_CLAMP,
  WHEEL_ZOOM_SPEED,
  isEditableTarget,
  type PendingPrepTouch,
  type PrepTouchMode,
} from './constants';

export interface InputHost {
  camera: THREE.PerspectiveCamera;
  domElement: HTMLCanvasElement;
  floorMesh: THREE.Mesh;
  placementMarker: THREE.Mesh;
  getPhase: () => GamePhase;
  isPaused: () => boolean;
  setPaused: (paused: boolean) => void;
  getSelectedTeam: () => Team;
  getSelectedUnitId: () => string;
  getUnits: () => readonly RuntimeUnit[];
  spawnUnit: (def: UnitDef, team: Team, x: number, z: number) => RuntimeUnit;
  removeUnit: (unitId: number) => void;
  setUnitCommandProvider: (unitId: number, provider: CommandProvider | null) => void;
  cycleBattleSpeed: () => void;
  emitState: () => void;
}

export class BattleInputController {
  private readonly host: InputHost;
  private readonly dom: HTMLCanvasElement;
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
  private pendingExCast = false;
  private lastHudKey = '';
  private downButton = -1;

  constructor(host: InputHost) {
    this.host = host;
    this.dom = host.domElement;

    // Derive fixed PREP camera angles from default position and look target.
    const lookDir = DEFAULT_PREP_TARGET.clone().sub(DEFAULT_PREP_CAMERA_POS).normalize();
    this.prepPitch = Math.asin(THREE.MathUtils.clamp(lookDir.y, -1, 1));
    this.prepYaw = Math.atan2(-lookDir.x, -lookDir.z);
    this.yaw = this.prepYaw;
    this.pitch = this.prepPitch;
    this.host.camera.position.copy(DEFAULT_PREP_CAMERA_POS);
    this.applyCameraRotation();

    this.bindEvents();
  }

  public getYaw(): number {
    return this.yaw;
  }

  public getPossessedUnitId(): number | null {
    return this.possessedUnitId;
  }

  public clearPendingExCast(): void {
    this.pendingExCast = false;
  }

  public setPrepTouchMode(mode: PrepTouchMode): void {
    if (this.prepTouchMode === mode) return;
    this.prepTouchMode = mode;
    this.host.emitState();
  }

  public getPrepTouchMode(): PrepTouchMode {
    return this.prepTouchMode;
  }

  public setVirtualMove(x: number, y: number): void {
    this.virtualMoveX = THREE.MathUtils.clamp(x, -1, 1);
    this.virtualMoveY = THREE.MathUtils.clamp(y, -1, 1);
  }

  public resetVirtualMove(): void {
    this.virtualMoveX = 0;
    this.virtualMoveY = 0;
  }

  public setTouchAttack(active: boolean): void {
    this.touchAttackActive = active;
  }

  public rotateCameraByDelta(dx: number, dy: number): void {
    if (!this.cameraControlEnabled) return;
    const phase = this.host.getPhase();
    if (phase !== 'BATTLE' && phase !== 'RESULT') return;
    if (this.host.isPaused()) return;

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
    const phase = this.host.getPhase();
    if (phase === 'BATTLE' && this.possessedUnitId !== null) return;
    if (phase !== 'PREP' && this.host.isPaused()) return;
    if (!Number.isFinite(deltaDist)) return;

    this.dollyCamera(deltaDist * PINCH_ZOOM_SPEED);
  }

  public triggerPossessFromCenter(): void {
    if (this.host.getPhase() !== 'BATTLE' || this.host.isPaused()) return;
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
    if (this.host.getPhase() !== 'BATTLE' || this.host.isPaused()) return;
    if (this.possessedUnitId === null) return;
    this.pendingExCast = true;
  }

  public onEnterBattle(): void {
    this.prepCameraPos.copy(this.host.camera.position);

    // Seamless transition from the fixed PREP angle into free-fly Euler 'YXZ'.
    this.yaw = this.prepYaw;
    this.pitch = this.prepPitch;
    this.applyCameraRotation();

    this.wasLockedThisRun = false;
    this.possessedUnitId = null;
    this.lastHudKey = '';
    this.host.placementMarker.visible = false;
    this.clearTransientInputs();
    this.virtualMoveX = 0;
    this.virtualMoveY = 0;
  }

  public requestPointerLockIfDesktop(): void {
    if (!this.isCoarsePointer()) {
      this.requestPointerLockSafe();
    }
  }

  public exitPointerLockIfActive(): void {
    if (document.pointerLockElement === this.dom) {
      document.exitPointerLock();
    }
  }

  public resumeSpectating(): void {
    const phase = this.host.getPhase();
    if (phase !== 'BATTLE' && phase !== 'RESULT') return;
    this.clearTransientInputs();
    if (this.isCoarsePointer()) {
      this.host.setPaused(false);
      this.host.emitState();
      return;
    }
    this.requestPointerLockSafe();
  }

  public onReturnToPrep(): void {
    this.exitPointerLockIfActive();
    this.releasePossession(false);
    this.clearTransientInputs();
    this.virtualMoveX = 0;
    this.virtualMoveY = 0;
    this.wasLockedThisRun = false;
  }

  public restorePrepCamera(): void {
    this.host.camera.position.copy(this.prepCameraPos);
    this.yaw = this.prepYaw;
    this.pitch = this.prepPitch;
    this.applyCameraRotation();
  }

  public clearTransientInputs(): void {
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

    for (const pointerId of activePointerIds) {
      try {
        if (this.dom.hasPointerCapture?.(pointerId)) {
          this.dom.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore release errors.
      }
    }
  }

  public releasePossession(emit: boolean): void {
    if (this.possessedUnitId === null) return;
    const prevId = this.possessedUnitId;
    this.possessedUnitId = null;
    this.lastHudKey = '';
    this.clearTransientInputs();

    this.host.setUnitCommandProvider(prevId, null);
    const unit = this.host.getUnits().find((u) => u.id === prevId);
    if (unit) {
      setUnitSelfHidden(unit.visual, false);
    }

    if (emit) {
      this.host.emitState();
    }
  }

  public updateCamera(realDt: number): void {
    if (!this.cameraControlEnabled) return;
    const phase = this.host.getPhase();
    if (phase !== 'PREP' && this.host.isPaused()) return;
    // Free-fly camera movement is disabled while directly possessing a unit.
    if (phase === 'BATTLE' && this.possessedUnitId !== null) return;

    const keyFwd = (this.heldKeys.has('KeyW') ? 1 : 0) - (this.heldKeys.has('KeyS') ? 1 : 0);
    const keyStr = (this.heldKeys.has('KeyD') ? 1 : 0) - (this.heldKeys.has('KeyA') ? 1 : 0);
    const fwd = THREE.MathUtils.clamp(keyFwd + this.virtualMoveY, -1, 1);
    const str = THREE.MathUtils.clamp(keyStr + this.virtualMoveX, -1, 1);
    const up =
      (this.heldKeys.has('Space') ? 1 : 0) -
      (this.heldKeys.has('ShiftLeft') || this.heldKeys.has('ShiftRight') ? 1 : 0);

    if (fwd === 0 && str === 0 && up === 0) return;

    this.moveVec.set(0, 0, 0);

    if (phase === 'PREP') {
      // Fixed downward-angled tactical view: pan along XZ plane relative to fixed yaw.
      this.forwardVec.set(-Math.sin(this.prepYaw), 0, -Math.cos(this.prepYaw));
      this.rightVec.set(Math.cos(this.prepYaw), 0, -Math.sin(this.prepYaw));

      this.moveVec.addScaledVector(this.forwardVec, fwd);
      this.moveVec.addScaledVector(this.rightVec, str);
      if (this.moveVec.lengthSq() > 1) {
        this.moveVec.normalize();
      }
      this.host.camera.position.addScaledVector(this.moveVec, PREP_MOVE_SPEED * realDt);
      this.host.camera.position.y += up * VERTICAL_MOVE_SPEED * realDt;
    } else {
      // Free-fly spectator view along camera forward/right basis vectors + world vertical.
      this.host.camera.getWorldDirection(this.forwardVec).normalize();
      this.rightVec.crossVectors(this.forwardVec, this.worldUp).normalize();

      this.moveVec.addScaledVector(this.forwardVec, fwd);
      this.moveVec.addScaledVector(this.rightVec, str);
      if (this.moveVec.lengthSq() > 1) {
        this.moveVec.normalize();
      }
      this.host.camera.position.addScaledVector(this.moveVec, FLY_MOVE_SPEED * realDt);
      this.host.camera.position.y += up * VERTICAL_MOVE_SPEED * realDt;
    }

    this.host.camera.position.y = THREE.MathUtils.clamp(
      this.host.camera.position.y,
      MIN_CAMERA_Y,
      MAX_CAMERA_Y,
    );
  }

  public syncPossessedCameraBeforeRender(): void {
    if (this.possessedUnitId === null || this.host.getPhase() !== 'BATTLE') return;
    const possessed = this.host.getUnits().find((u) => u.id === this.possessedUnitId && u.alive);
    if (possessed) {
      this.syncPossessedCamera(possessed);
    } else {
      this.releasePossession(true);
    }
  }

  public hasPossessedHudChanged(): boolean {
    if (this.possessedUnitId === null) return false;
    const possessed = this.host.getUnits().find((u) => u.id === this.possessedUnitId && u.alive);
    if (!possessed) return false;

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
      return true;
    }
    return false;
  }

  public dispose(): void {
    this.exitPointerLockIfActive();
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

    this.dom.removeEventListener('contextmenu', this.handleContextMenu);
    this.dom.removeEventListener('pointerdown', this.handlePointerDown);
    this.dom.removeEventListener('pointermove', this.handlePointerMove);
    this.dom.removeEventListener('lostpointercapture', this.handleCanvasPointerEnd);
    this.dom.removeEventListener('pointerleave', this.handlePointerLeave);
    this.dom.removeEventListener('wheel', this.handleWheel);

    this.clearTransientInputs();
  }

  private bindEvents(): void {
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

    this.dom.addEventListener('contextmenu', this.handleContextMenu);
    this.dom.addEventListener('pointerdown', this.handlePointerDown);
    this.dom.addEventListener('pointermove', this.handlePointerMove);
    this.dom.addEventListener('lostpointercapture', this.handleCanvasPointerEnd);
    this.dom.addEventListener('pointerleave', this.handlePointerLeave);
    this.dom.addEventListener('wheel', this.handleWheel, { passive: false });
  }

  private isCoarsePointer(): boolean {
    return window.matchMedia('(pointer: coarse)').matches;
  }

  private requestPointerLockSafe(): void {
    if (typeof this.dom.requestPointerLock !== 'function') {
      const phase = this.host.getPhase();
      if (phase === 'BATTLE' || phase === 'RESULT') {
        this.host.setPaused(false);
        this.host.emitState();
      }
      return;
    }

    try {
      const maybePromise = this.dom.requestPointerLock() as unknown as Promise<void> | undefined;
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {
          // Handled via pointerlockerror listener; avoid unhandled rejection noise.
        });
      }
    } catch {
      const phase = this.host.getPhase();
      if (phase === 'BATTLE' || phase === 'RESULT') {
        this.clearTransientInputs();
        this.host.setPaused(true);
        this.host.emitState();
      }
    }
  }

  private applyCameraRotation(): void {
    this.host.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
  }

  private dollyCamera(distance: number): void {
    if (distance === 0) return;
    this.host.camera.getWorldDirection(this.forwardVec).normalize();

    if (Math.abs(this.forwardVec.y) > 1e-5) {
      const nextY = this.host.camera.position.y + this.forwardVec.y * distance;
      if (nextY < MIN_CAMERA_Y) {
        distance = (MIN_CAMERA_Y - this.host.camera.position.y) / this.forwardVec.y;
      } else if (nextY > MAX_CAMERA_Y) {
        distance = (MAX_CAMERA_Y - this.host.camera.position.y) / this.forwardVec.y;
      }
    }

    this.host.camera.position.addScaledVector(this.forwardVec, distance);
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
      this.host.getPhase() === 'BATTLE' &&
      !this.host.isPaused() &&
      this.possessedUnitId !== null &&
      document.pointerLockElement === this.dom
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
        this.host.getPhase() === 'BATTLE' &&
        !this.host.isPaused() &&
        document.pointerLockElement === this.dom
      ) {
        this.pendingExCast = true;
      }
    }
    if (e.code === 'KeyF' && !e.repeat) {
      this.handleTogglePossession();
    }
    if (e.code === 'KeyX' && !e.repeat) {
      this.host.cycleBattleSpeed();
    }
    this.heldKeys.add(e.code);
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.heldKeys.delete(e.code);
  };

  private handlePointerLockChange = (): void => {
    this.clearTransientInputs();
    const phase = this.host.getPhase();
    if (phase !== 'BATTLE' && phase !== 'RESULT') return;

    if (document.pointerLockElement === this.dom) {
      this.wasLockedThisRun = true;
      this.host.setPaused(false);
      this.host.emitState();
    } else if (this.wasLockedThisRun) {
      this.host.setPaused(true);
      this.host.emitState();
    }
  };

  private handlePointerLockError = (): void => {
    this.clearTransientInputs();
    const phase = this.host.getPhase();
    if (phase === 'BATTLE' || phase === 'RESULT') {
      this.host.setPaused(true);
      this.host.emitState();
    }
  };

  private handleLockedMouseMove = (e: MouseEvent): void => {
    if (!this.cameraControlEnabled) return;
    const phase = this.host.getPhase();
    if (phase !== 'BATTLE' && phase !== 'RESULT') return;
    if (this.host.isPaused()) return;
    if (document.pointerLockElement !== this.dom) return;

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
      this.host.getPhase() !== 'BATTLE' ||
      this.host.isPaused() ||
      document.pointerLockElement !== this.dom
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
    this.host.camera.getWorldDirection(this.forwardVec).normalize();

    let best: RuntimeUnit | null = null;
    let bestScore = Infinity;

    for (const unit of this.host.getUnits()) {
      if (!unit.alive) continue;
      const focusY = unit.y + (unit.def.modelHeight ?? 1.6) * 0.55;
      this.tmpToUnit.set(
        unit.x - this.host.camera.position.x,
        focusY - this.host.camera.position.y,
        unit.z - this.host.camera.position.z,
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
    this.host.setUnitCommandProvider(unit.id, this.computePossessedCommand);
    this.host.emitState();
  }

  private syncPossessedCamera(unit: RuntimeUnit): void {
    const eyeHeight = (unit.def.modelHeight ?? 1.6) * 0.78;
    const eyeY = Math.max(MIN_CAMERA_Y, unit.y + eyeHeight);
    this.host.camera.position.set(unit.x, eyeY, unit.z);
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
    this.raycaster.setFromCamera(this.pointerNdc, this.host.camera);

    const enemyProxies: THREE.Object3D[] = [];
    for (const candidate of this.host.getUnits()) {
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
      this.host.getPhase() !== 'PREP' ||
      !this.cameraControlEnabled ||
      document.pointerLockElement === this.dom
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
    this.host.placementMarker.visible = false;
    try {
      this.dom.setPointerCapture(e.pointerId);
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
    if (this.host.getPhase() === 'PREP') {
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

    const phase = this.host.getPhase();
    if (phase !== 'PREP' && this.host.isPaused()) return;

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

    if (phase === 'PREP') {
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
      this.host.getPhase() === 'PREP' &&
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
        if (this.dom.hasPointerCapture?.(e.pointerId)) {
          this.dom.releasePointerCapture(e.pointerId);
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
    this.host.placementMarker.visible = false;
    if (this.prepTouchMode === 'place') {
      const def = getUnitDef(this.host.getSelectedUnitId());
      if (!def) return;
      const hit = this.raycastFloorAt(clientX, clientY);
      if (!hit || !this.isInsideArena(hit.x, hit.z, def.radius)) return;
      if (this.hasUnitOverlap(hit.x, hit.z, def.radius)) return;
      this.host.spawnUnit(def, this.host.getSelectedTeam(), hit.x, hit.z);
      this.host.emitState();
    } else {
      const unit = this.raycastUnitAt(clientX, clientY);
      if (!unit) return;
      this.host.removeUnit(unit.id);
      this.host.emitState();
    }
  }

  private handlePointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      this.handleTouchPointerDown(e);
      return;
    }
    if (this.host.getPhase() !== 'PREP') return;
    if (e.button !== 0 && e.button !== 2) return;

    this.downButton = e.button;
    if (e.button === 0) {
      this.tryPlaceUnitAt(e.clientX, e.clientY);
    } else {
      this.host.placementMarker.visible = false;
      this.tryRemoveUnitAt(e.clientX, e.clientY);
    }
  };

  private handlePointerLeave = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    this.host.placementMarker.visible = false;
  };

  private handlePointerMove = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      this.handleTouchPointerMove(e);
      return;
    }
    if (this.host.getPhase() !== 'PREP') {
      this.host.placementMarker.visible = false;
      return;
    }

    // Clear drag state if the button was released outside the window.
    if (this.downButton === 0 && (e.buttons & 1) === 0) {
      this.downButton = -1;
    } else if (this.downButton === 2 && (e.buttons & 2) === 0) {
      this.downButton = -1;
    }

    if (this.downButton === 2) {
      this.host.placementMarker.visible = false;
      this.tryRemoveUnitAt(e.clientX, e.clientY);
      return;
    }

    const def = getUnitDef(this.host.getSelectedUnitId());
    if (!def) {
      this.host.placementMarker.visible = false;
      return;
    }

    const hit = this.raycastFloorAt(e.clientX, e.clientY);
    if (!hit || !this.isInsideArena(hit.x, hit.z, def.radius)) {
      this.host.placementMarker.visible = false;
      return;
    }

    const overlaps = this.hasUnitOverlap(hit.x, hit.z, def.radius);
    if (this.downButton === 0) {
      if (!overlaps) {
        this.host.spawnUnit(def, this.host.getSelectedTeam(), hit.x, hit.z);
        this.host.emitState();
      }
      this.host.placementMarker.visible = false;
      return;
    }

    updatePlacementMarker(
      this.host.placementMarker,
      !overlaps,
      hit.x,
      hit.z,
      this.host.getSelectedTeam(),
      def.radius,
    );
  };

  private handlePointerUp = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    if (e.button === this.downButton) {
      this.downButton = -1;
    }
  };

  private hasUnitOverlap(x: number, z: number, radius: number): boolean {
    for (const unit of this.host.getUnits()) {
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
    const def = getUnitDef(this.host.getSelectedUnitId());
    if (!def) return;
    const hit = this.raycastFloorAt(clientX, clientY);
    if (!hit || !this.isInsideArena(hit.x, hit.z, def.radius)) return;
    if (this.hasUnitOverlap(hit.x, hit.z, def.radius)) return;
    this.host.spawnUnit(def, this.host.getSelectedTeam(), hit.x, hit.z);
    this.host.emitState();
    this.host.placementMarker.visible = false;
  }

  private tryRemoveUnitAt(clientX: number, clientY: number): void {
    const unit = this.raycastUnitAt(clientX, clientY);
    if (!unit) return;
    this.host.removeUnit(unit.id);
    this.host.emitState();
  }

  private updatePointerNdcFromClient(clientX: number, clientY: number): void {
    const rect = this.dom.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  }

  private raycastFloorAt(clientX: number, clientY: number): THREE.Vector3 | null {
    this.updatePointerNdcFromClient(clientX, clientY);
    this.raycaster.setFromCamera(this.pointerNdc, this.host.camera);
    const hits = this.raycaster.intersectObject(this.host.floorMesh, false);
    return hits.length > 0 ? hits[0].point : null;
  }

  private raycastUnitAt(clientX: number, clientY: number): RuntimeUnit | null {
    this.updatePointerNdcFromClient(clientX, clientY);
    this.raycaster.setFromCamera(this.pointerNdc, this.host.camera);

    const targets: THREE.Object3D[] = this.host.getUnits().map((u) => u.visual.hitProxy);
    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length === 0) return null;

    const ownerId = hits[0].object.userData.unitId as number | undefined;
    if (ownerId === undefined) return null;
    return this.host.getUnits().find((u) => u.id === ownerId) ?? null;
  }

  private isInsideArena(x: number, z: number, radius: number): boolean {
    const maxX = HALF_W - radius - 0.15;
    const maxZ = HALF_D - radius - 0.15;
    return Math.abs(x) <= maxX && Math.abs(z) <= maxZ;
  }
}