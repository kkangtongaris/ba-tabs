import * as THREE from 'three';
import { computeAiCommand } from './ai';
import {
  type CombatContext,
  computeBurstDuration,
  removeBurstsForUnit,
  stepBursts,
  stepPendingFire,
} from './battle/combat';
import {
  ARENA_DEPTH,
  ARENA_WIDTH,
  BATTLE_SPEEDS,
  HALF_D,
  HALF_W,
  LIVING_HOP_GRAVITY,
  MAX_SIM_SUBSTEP,
  type KnockbackVel,
  type PrepTouchMode,
} from './battle/constants';
import { BattleInputController } from './battle/inputController';
import {
  type ProjectileContext,
  applySeparation,
  findClosestLivingEnemyToPoint,
  hasCombatTargetInRange,
  stepProjectiles,
} from './battle/projectiles';
import { EffectsManager } from './effects';
import type {
  ActiveBurst,
  BattleResult,
  BattleSnapshot,
  CommandProvider,
  GamePhase,
  PlacementEntry,
  RuntimeProjectile,
  RuntimeUnit,
  Team,
  UnitCommand,
  UnitDef,
  Vec3Like,
} from './types';
import { UNIT_DEFS, getActiveUnitStats, getUnitDef } from './units';
import {
  billboardUnitHealthBar,
  createArenaVisuals,
  createPlacementMarker,
  createUnitVisual,
  disposeObject3D,
  disposeUnitVisual,
  setAltFormVisual,
  startExVisual,
  stepDeathRagdoll,
  updateUnitVisual,
} from './visuals';

export type { PrepTouchMode } from './battle/constants';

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
  private readonly input: BattleInputController;
  private readonly projectileCtx: ProjectileContext;
  private readonly combatCtx: CombatContext;
  private resizeObserver: ResizeObserver | null = null;

  private phase: GamePhase = 'PREP';
  private result: BattleResult = null;
  private paused = false;
  private speedIndex = 0;
  private selectedTeam: Team = 'blue';
  private selectedUnitId: string = UNIT_DEFS[0]?.id ?? '';

  private readonly units: RuntimeUnit[] = [];
  private readonly projectiles: RuntimeProjectile[] = [];
  private readonly activeBursts: ActiveBurst[] = [];
  private readonly knockbacks = new Map<number, KnockbackVel>();
  private readonly commandProviders = new Map<number, CommandProvider>();
  private readonly attackTriggeredIds = new Set<number>();
  private savedSnapshot: PlacementEntry[] = [];

  private nextUnitId = 1;
  private nextProjectileId = 1;
  private rafId = 0;
  private lastTime = 0;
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

    this.input = new BattleInputController({
      camera: this.camera,
      domElement: this.renderer.domElement,
      floorMesh: this.floorMesh,
      placementMarker: this.placementMarker,
      getPhase: () => this.phase,
      isPaused: () => this.paused,
      setPaused: (paused) => {
        this.paused = paused;
      },
      getSelectedTeam: () => this.selectedTeam,
      getSelectedUnitId: () => this.selectedUnitId,
      getUnits: () => this.units,
      spawnUnit: (def, team, x, z) => this.spawnUnit(def, team, x, z),
      removeUnit: (unitId) => this.removeUnit(unitId),
      setUnitCommandProvider: (unitId, provider) => this.setUnitCommandProvider(unitId, provider),
      cycleBattleSpeed: () => this.cycleBattleSpeed(),
      emitState: () => this.emitState(),
    });

    this.projectileCtx = {
      scene: this.scene,
      camera: this.camera,
      effects: this.effects,
      units: this.units,
      projectiles: this.projectiles,
      knockbacks: this.knockbacks,
      attackTriggeredIds: this.attackTriggeredIds,
      allocateProjectileId: () => this.nextProjectileId++,
      removeBurstsForUnit: (unitId) => removeBurstsForUnit(this.activeBursts, unitId),
      getPossessedUnitId: () => this.input.getPossessedUnitId(),
      onPossessedStunned: () => this.input.clearPendingExCast(),
      onPossessedDied: () => this.input.releasePossession(false),
    };

    this.combatCtx = {
      projectileCtx: this.projectileCtx,
      units: this.units,
      activeBursts: this.activeBursts,
    };

    window.addEventListener('resize', this.handleResize);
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
    this.input.setPrepTouchMode(mode);
  }

  public getPrepTouchMode(): PrepTouchMode {
    return this.input.getPrepTouchMode();
  }

  public setVirtualMove(x: number, y: number): void {
    this.input.setVirtualMove(x, y);
  }

  public setTouchAttack(active: boolean): void {
    this.input.setTouchAttack(active);
  }

  public rotateCameraByDelta(dx: number, dy: number): void {
    this.input.rotateCameraByDelta(dx, dy);
  }

  public zoomCameraByPinch(deltaDist: number): void {
    this.input.zoomCameraByPinch(deltaDist);
  }

  public triggerPossessFromCenter(): void {
    this.input.triggerPossessFromCenter();
  }

  public exitPossession(): void {
    this.input.exitPossession();
  }

  public triggerExCast(): void {
    this.input.triggerExCast();
  }

  public pauseBattle(): void {
    if (this.phase !== 'BATTLE' && this.phase !== 'RESULT') return;
    this.input.exitPointerLockIfActive();
    this.input.clearTransientInputs();
    this.input.resetVirtualMove();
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

    this.phase = 'BATTLE';
    this.result = null;
    this.paused = false;
    this.input.onEnterBattle();
    this.emitState();
    this.input.requestPointerLockIfDesktop();
    return true;
  }

  public resumeSpectating(): void {
    this.input.resumeSpectating();
  }

  public returnToPrep(): void {
    if (this.phase === 'PREP') return;
    this.input.onReturnToPrep();
    this.paused = false;

    this.clearEntities();
    this.phase = 'PREP';
    this.result = null;
    this.spawnFromSnapshot(this.savedSnapshot);
    this.input.restorePrepCamera();

    this.emitState();
  }

  public cycleBattleSpeed(): void {
    this.speedIndex = (this.speedIndex + 1) % BATTLE_SPEEDS.length;
    this.emitState();
  }

  public getSnapshot(): BattleSnapshot {
    const counts = this.countUnits();
    const possessedId = this.input.getPossessedUnitId();
    const possessed =
      possessedId !== null
        ? this.units.find((u) => u.id === possessedId && u.alive) ?? null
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
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    window.removeEventListener('resize', this.handleResize);

    this.input.dispose();
    this.clearEntities();
    this.scene.remove(this.placementMarker);
    disposeObject3D(this.placementMarker);
    this.scene.remove(this.arenaGroup);
    disposeObject3D(this.arenaGroup);
    this.effects.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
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

  private handleResize = (): void => {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  };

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
    removeBurstsForUnit(this.activeBursts, unitId);
  }

  private clearEntities(): void {
    for (const unit of this.units) {
      unit.pendingFire = null;
      this.scene.remove(unit.visual.root);
      disposeUnitVisual(unit.visual);
    }
    this.units.length = 0;

    for (const proj of this.projectiles) {
      this.scene.remove(proj.mesh);
      disposeObject3D(proj.mesh);
    }
    this.projectiles.length = 0;

    this.effects.clear();
    this.activeBursts.length = 0;
    this.knockbacks.clear();
    this.commandProviders.clear();
    this.attackTriggeredIds.clear();
  }

  private loop = (now: number): void => {
    if (this.disposed) return;
    const realDt = Math.min(0.05, Math.max(0, (now - this.lastTime) / 1000));
    this.lastTime = now;

    this.input.updateCamera(realDt);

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
    this.input.syncPossessedCameraBeforeRender();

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
      stepPendingFire(this.combatCtx, unit, dt);
    }

    // 3. Apply separation steering so living units never stack
    applySeparation(this.units);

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
    stepBursts(this.combatCtx, dt);
    stepProjectiles(this.projectileCtx, dt);
    this.effects.update(dt);

    // 6. Update visuals & ragdolls
    for (const unit of this.units) {
      if (!unit.alive) {
        stepDeathRagdoll(unit, dt, HALF_W, HALF_D);
      }
      const isMoving = unit.alive && Math.hypot(unit.vx, unit.vz) > 0.2;
      const attackTriggered = this.attackTriggeredIds.has(unit.id);
      const inCombat = unit.alive && hasCombatTargetInRange(unit, this.units, this.activeBursts);
      updateUnitVisual(unit, dt, this.camera.quaternion, isMoving, attackTriggered, inCombat);
    }
    this.attackTriggeredIds.clear();

    // 7. Check victory/draw condition while in BATTLE
    const nextCounts = this.countUnits();
    let changed =
      nextCounts.blueAlive !== prevCounts.blueAlive ||
      nextCounts.redAlive !== prevCounts.redAlive;

    if (this.phase === 'BATTLE' && (nextCounts.blueAlive === 0 || nextCounts.redAlive === 0)) {
      this.input.releasePossession(false);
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

    if (!changed && this.input.hasPossessedHudChanged()) {
      changed = true;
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
    const isPossessed = unit.id === this.input.getPossessedUnitId();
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
        : findClosestLivingEnemyToPoint(this.units, unit.team, aimPoint.x, aimPoint.z);
      const animScale = Math.max(ex.animTimeScale ?? 1, 0.1);
      const effectiveFireDelay = ex.fireDelay / animScale;

      unit.exCooldown = ex.cooldown;
      unit.isCastingEx = true;
      unit.exElapsed = 0;
      removeBurstsForUnit(this.activeBursts, unit.id);

      // Start optional dash movement after dashDelay along the locked horizontal aim direction.
      if (ex.dashDuration && ex.dashDuration > 0 && ex.dashSpeed && ex.dashSpeed > 0) {
        const camYaw = this.input.getYaw();
        const dashDirX = isPossessed ? -Math.sin(camYaw) : aimX;
        const dashDirZ = isPossessed ? -Math.cos(camYaw) : aimZ;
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
        : findClosestLivingEnemyToPoint(this.units, unit.team, aimPoint.x, aimPoint.z);
      unit.pendingFire = {
        kind: 'normal',
        timer: Math.max(0, unit.def.fireDelay),
        targetId: target ? target.id : null,
        aimPoint,
        aimX,
        aimZ,
      };
      let burstDuration = computeBurstDuration(
        activeStats.burstCount,
        activeStats.burstInterval,
        activeStats.burstIntervals,
      );
      for (const sub of activeStats.subVolleys) {
        const subDuration =
          Math.max(0, sub.startDelay ?? 0) +
          computeBurstDuration(sub.burstCount, sub.burstInterval, sub.burstIntervals);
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