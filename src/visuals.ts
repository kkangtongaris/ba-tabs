import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { createDarkLanceVisual } from './fx/hina';
import { createShotgunBlastProjectileVisual } from './fx/hoshino';
import { resolveNeruMuzzleLocalPos } from './fx/neru';
import {
  clearAllNormalFx,
  getExFxHandler,
  notifyStunAllNormalFx,
  updateAllNormalFx,
} from './fx/registry';
import { finalizeTexture, makeCanvas2D, tmpParentQuat } from './fx/shared';
import type {
  AnimState,
  ExAuraKind,
  ExSequenceState,
  ManagedMeshEntry,
  ProjectileShape,
  RagdollState,
  RuntimeUnit,
  Team,
  UnitAnimController,
  UnitDef,
  UnitVisual,
} from './types';

export { spawnShotgunMuzzleFx } from './fx/hoshino';

interface TeamPalette {
  main: number;
  dark: number;
  accent: number;
  hp: number;
}

const TEAM_PALETTES: Record<Team, TeamPalette> = {
  blue: {
    main: 0x3b82f6,
    dark: 0x1e40af,
    accent: 0x93c5fd,
    hp: 0x60a5fa,
  },
  red: {
    main: 0xef4444,
    dark: 0x991b1b,
    accent: 0xfca5a5,
    hp: 0xf87171,
  },
};

const DEFAULT_MODEL_HEIGHT = 1.6;
const ANIM_FADE_SECONDS = 0.15;
const EX_FADE_IN_SECONDS = 0.1;

interface CachedGltfAsset {
  gltf: GLTF;
  rawSize: THREE.Vector3;
  rawCenter: THREE.Vector3;
  rawMinY: number;
}

const gltfLoader = new GLTFLoader();
const gltfCache = new Map<string, CachedGltfAsset>();
const inFlightLoads = new Map<string, Promise<CachedGltfAsset | null>>();
const loggedClipPaths = new Set<string>();
const loggedMeshPaths = new Set<string>();
const loggedMuzzlePaths = new Set<string>();
const failedModelPaths = new Set<string>();

interface HexShieldSharedAssets {
  domeGeo: THREE.SphereGeometry;
  shieldHexTex: THREE.CanvasTexture;
}

export interface HexShieldInstance {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
}

interface TracerSharedAssets {
  ribbonGeo: THREE.PlaneGeometry;
  glowMat: THREE.MeshBasicMaterial;
  coreMat: THREE.MeshBasicMaterial;
}

let hexShieldAssets: HexShieldSharedAssets | null = null;
let tracerAssets: TracerSharedAssets | null = null;

function createHexShieldTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(256, 256);
  const cols = 7;
  const rows = 7;
  const r = 22;
  const dx = r * 1.5;
  const dy = r * Math.sqrt(3);

  ctx.strokeStyle = 'rgba(186, 230, 253, 0.82)';
  ctx.lineWidth = 2.6;

  for (let col = -1; col <= cols; col += 1) {
    for (let row = -1; row <= rows; row += 1) {
      const cx = col * dx;
      const cy = row * dy + (col % 2 === 0 ? 0 : dy * 0.5);
      ctx.beginPath();
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * Math.PI * 2;
        const px = cx + Math.cos(a) * (r - 1.5);
        const py = cy + Math.sin(a) * (r - 1.5);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle =
        (col + row) % 3 === 0 ? 'rgba(165, 180, 252, 0.16)' : 'rgba(125, 211, 252, 0.08)';
      ctx.fill();
      ctx.stroke();
    }
  }

  const tex = finalizeTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 1);
  return tex;
}

function getHexShieldAssets(): HexShieldSharedAssets {
  if (hexShieldAssets) return hexShieldAssets;

  hexShieldAssets = {
    domeGeo: new THREE.SphereGeometry(0.95, 20, 14),
    shieldHexTex: createHexShieldTexture(),
  };

  return hexShieldAssets;
}

export function createHexShieldDome(
  modelHeight = DEFAULT_MODEL_HEIGHT,
  color = 0xdbeafe,
): HexShieldInstance {
  const assets = getHexShieldAssets();
  const material = new THREE.MeshBasicMaterial({
    map: assets.shieldHexTex,
    color,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(assets.domeGeo, material);
  mesh.position.y = Math.max(0.75, modelHeight * 0.5);
  mesh.renderOrder = 1;
  mesh.userData.sharedAsset = true;
  return { mesh, material };
}

export function updateHexShieldDome(
  shield: HexShieldInstance,
  elapsed: number,
  fadeIn: number,
  outro: number,
  dt: number,
  peakOpacity = 0.22,
): void {
  shield.mesh.rotation.y += dt * 0.45;
  shield.material.opacity =
    fadeIn * (1 - outro) * Math.max(0, peakOpacity + Math.sin(elapsed * 7) * 0.03);
  shield.mesh.scale.setScalar(0.94 + Math.sin(fadeIn * Math.PI * 0.5) * 0.08);
}

export function disposeHexShieldDome(shield: HexShieldInstance): void {
  shield.mesh.parent?.remove(shield.mesh);
  shield.material.dispose();
}

function clearExAura(visual: UnitVisual): void {
  const aura = visual.exAura;
  if (!aura) return;

  getExFxHandler(aura.kind).clearAuraExtra(aura.group);

  visual.root.remove(aura.group);
  aura.inkMat.dispose();
  aura.floorGlowMat.dispose();
  aura.pillarMat.dispose();
  aura.slashRingMat.dispose();
  aura.darkRingMat.dispose();
  visual.exAura = null;
}

function spawnExAura(
  visual: UnitVisual,
  kind: ExAuraKind,
  def: UnitDef,
  effectiveFireDelay: number,
): void {
  clearExAura(visual);
  visual.exAura = getExFxHandler(kind).spawnAura(visual, def, effectiveFireDelay);
}

function updateExAura(visual: UnitVisual, dt: number, cameraQuaternion: THREE.Quaternion): void {
  const aura = visual.exAura;
  if (!aura) return;

  aura.elapsed += dt;
  if (aura.elapsed >= aura.totalDuration) {
    clearExAura(visual);
    return;
  }

  getExFxHandler(aura.kind).updateAura(visual, aura, dt, cameraQuaternion);
}

function loadGltfAsset(modelPath: string): Promise<CachedGltfAsset | null> {
  const cached = gltfCache.get(modelPath);
  if (cached) return Promise.resolve(cached);

  const pending = inFlightLoads.get(modelPath);
  if (pending) return pending;

  const promise = new Promise<CachedGltfAsset | null>((resolve) => {
    gltfLoader.load(
      modelPath,
      (gltf) => {
        gltf.scene.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(gltf.scene);
        const rawSize = new THREE.Vector3();
        const rawCenter = new THREE.Vector3();
        box.getSize(rawSize);
        box.getCenter(rawCenter);
        const rawMinY = Number.isFinite(box.min.y) ? box.min.y : 0;

        const asset: CachedGltfAsset = {
          gltf,
          rawSize,
          rawCenter,
          rawMinY,
        };
        gltfCache.set(modelPath, asset);
        inFlightLoads.delete(modelPath);

        if (!loggedClipPaths.has(modelPath)) {
          loggedClipPaths.add(modelPath);
          console.info(
            `[models] ${modelPath} clips:`,
            gltf.animations.map((clip) => clip.name),
          );
        }

        if (!loggedMeshPaths.has(modelPath)) {
          loggedMeshPaths.add(modelPath);
          const meshNames: string[] = [];
          gltf.scene.traverse((node) => {
            if (node instanceof THREE.Mesh || node instanceof THREE.SkinnedMesh) {
              meshNames.push(node.name || '(unnamed)');
            }
          });
          console.info(`[models] ${modelPath} meshes:`, meshNames);
        }

        resolve(asset);
      },
      undefined,
      (err) => {
        inFlightLoads.delete(modelPath);
        if (!failedModelPaths.has(modelPath)) {
          failedModelPaths.add(modelPath);
          console.warn(`[models] Failed to load ${modelPath}; using primitive fallback.`, err);
        }
        resolve(null);
      },
    );
  });

  inFlightLoads.set(modelPath, promise);
  return promise;
}

function findClipByKeywords(
  clips: readonly THREE.AnimationClip[],
  keywords: readonly string[],
  excludes: readonly string[],
): THREE.AnimationClip | undefined {
  const lowered = clips.map((clip) => ({ clip, name: clip.name.toLowerCase() }));

  for (const kw of keywords) {
    const match = lowered.find(
      (entry) =>
        entry.name.includes(kw) && !excludes.some((ex) => entry.name.includes(ex)),
    );
    if (match) return match.clip;
  }

  for (const kw of keywords) {
    const match = lowered.find((entry) => entry.name.includes(kw));
    if (match) return match.clip;
  }

  return undefined;
}

function findFirstExactClip(
  byExactName: Map<string, THREE.AnimationClip>,
  names: readonly string[],
): THREE.AnimationClip | undefined {
  for (const name of names) {
    const clip = byExactName.get(name);
    if (clip) return clip;
  }
  return undefined;
}

function resolveClipForState(
  clips: readonly THREE.AnimationClip[],
  def: UnitDef,
  slot: AnimState,
  isAltForm: boolean,
): THREE.AnimationClip | undefined {
  if (clips.length === 0) return undefined;

  const byExactName = new Map<string, THREE.AnimationClip>();
  for (const clip of clips) {
    if (!byExactName.has(clip.name)) {
      byExactName.set(clip.name, clip);
    }
  }

  const exactName = isAltForm
    ? (def.altForm?.anims?.[slot] ?? def.anims?.[slot])
    : def.anims?.[slot];
  if (typeof exactName === 'string') {
    const exact = byExactName.get(exactName);
    if (exact) return exact;
  } else if (exactName) {
    for (const name of exactName) {
      const exact = byExactName.get(name);
      if (exact) return exact;
    }
  }

  if (slot === 'idle') {
    return (
      findFirstExactClip(byExactName, ['Normal_Idle', 'Normal01_Idle', 'Stand_Idle']) ??
      findClipByKeywords(
        clips,
        ['idle', 'stand', 'wait', 'stay'],
        ['cafe_', 'ex', 'attack', 'death', 'dead', 'move', 'run', 'walk', 'victory'],
      ) ??
      clips[0]
    );
  }

  if (slot === 'move') {
    return (
      findFirstExactClip(byExactName, ['Move_Ing', 'Normal01_Move_Ing']) ??
      findClipByKeywords(
        clips,
        ['move', 'run', 'walk', 'sprint', 'dash', 'jog'],
        ['cafe_', 'ex', 'death', 'dead', 'idle', 'victory'],
      )
    );
  }

  if (slot === 'attack') {
    const attackIngClip = clips.find((clip) => clip.name.toLowerCase().endsWith('_attack_ing'));
    return (
      attackIngClip ??
      findClipByKeywords(
        clips,
        ['attack', 'shot', 'shoot', 'fire', 'normal', 'atk'],
        [
          'ex',
          'death',
          'dead',
          'idle',
          'reload',
          'move',
          'run',
          'walk',
          'attack_delay',
          'attack_start',
          'attack_end',
        ],
      ) ??
      findClipByKeywords(
        clips,
        ['attack', 'shot', 'shoot', 'fire', 'normal', 'atk'],
        ['ex', 'death', 'dead', 'idle', 'reload', 'move', 'run', 'walk'],
      )
    );
  }

  if (slot === 'stun') {
    return (
      findClipByKeywords(
        clips,
        ['vital_panic', 'panic', 'stun'],
        ['cafe_', 'death', 'dead'],
      ) ?? resolveClipForState(clips, def, 'idle', isAltForm)
    );
  }

  return findClipByKeywords(
    clips,
    ['exs', 'public'],
    ['cafe_', 'idle', 'move', 'walk', 'run', 'death', 'dead', 'victory'],
  );
}

function resolveAttackDelayClip(
  clips: readonly THREE.AnimationClip[],
  def: UnitDef,
  isAltForm: boolean,
): THREE.AnimationClip | undefined {
  const attackClip = resolveClipForState(clips, def, 'attack', isAltForm);
  if (attackClip && /_attack_ing$/i.test(attackClip.name)) {
    const targetLower = attackClip.name.replace(/_ing$/i, '_Delay').toLowerCase();
    const matched = clips.find((clip) => clip.name.toLowerCase() === targetLower);
    if (matched) return matched;
  }

  if (!isAltForm) {
    return findClipByKeywords(clips, ['attack_delay'], ['cafe_', 'ex', 'death', 'dead']);
  }

  return undefined;
}

function resolveExClipSequence(
  clips: readonly THREE.AnimationClip[],
  def: UnitDef,
  isAltForm: boolean,
): THREE.AnimationClip[] {
  if (clips.length === 0) return [];

  const byExactName = new Map<string, THREE.AnimationClip>();
  for (const clip of clips) {
    if (!byExactName.has(clip.name)) {
      byExactName.set(clip.name, clip);
    }
  }

  const rawSpec = isAltForm ? (def.altForm?.anims?.ex ?? def.anims?.ex) : def.anims?.ex;
  if (rawSpec !== undefined) {
    const names = Array.isArray(rawSpec) ? rawSpec : [rawSpec];
    const resolved: THREE.AnimationClip[] = [];
    for (const name of names) {
      const clip = byExactName.get(name);
      if (clip) resolved.push(clip);
    }
    if (resolved.length > 0) return resolved;
  }

  const fallback = findClipByKeywords(
    clips,
    ['exs', 'public'],
    ['cafe_', 'idle', 'move', 'walk', 'run', 'death', 'dead', 'victory'],
  );
  return fallback ? [fallback] : [];
}

function getOrCreateAction(
  anim: UnitAnimController,
  clip: THREE.AnimationClip,
): THREE.AnimationAction {
  const existing = anim.actionsByClip.get(clip.name);
  if (existing) return existing;
  const action = anim.mixer.clipAction(clip);
  anim.actionsByClip.set(clip.name, action);
  return action;
}

function detachExListener(anim: UnitAnimController): void {
  if (anim.exSequence?.onFinished) {
    anim.mixer.removeEventListener('finished', anim.exSequence.onFinished);
    anim.exSequence.onFinished = null;
  }
}

function syncManagedMeshes(visual: UnitVisual): void {
  for (const entry of visual.managedMeshes) {
    entry.node.visible =
      (entry.showOnEx && visual.isCastingEx) || (entry.showOnAlt && visual.isAltForm);
  }
}

function transitionToClip(
  anim: UnitAnimController,
  clip: THREE.AnimationClip,
  state: AnimState,
  restart = false,
): void {
  if (!restart && anim.activeClipName === clip.name && anim.activeState === state) return;

  const nextAction = getOrCreateAction(anim, clip);
  const prevAction = anim.activeAction;

  if (state === 'attack') {
    nextAction.reset();
    nextAction.setLoop(THREE.LoopOnce, 1);
    nextAction.clampWhenFinished = true;
    nextAction.setEffectiveTimeScale(1);
    nextAction.setEffectiveWeight(1);
    nextAction.play();
    if (prevAction && prevAction !== nextAction) {
      prevAction.crossFadeTo(nextAction, ANIM_FADE_SECONDS, false);
    }
    anim.attackRemaining = Math.max(0.15, clip.duration);
  } else {
    nextAction.setLoop(THREE.LoopRepeat, Infinity);
    nextAction.clampWhenFinished = false;
    nextAction.setEffectiveTimeScale(1);
    if (prevAction && prevAction !== nextAction) {
      nextAction.reset();
      nextAction.setEffectiveWeight(1);
      nextAction.play();
      prevAction.crossFadeTo(nextAction, ANIM_FADE_SECONDS, false);
    } else if (!nextAction.isRunning()) {
      nextAction.reset();
      nextAction.setEffectiveWeight(1);
      nextAction.play();
      if (anim.activeState === null) {
        nextAction.fadeIn(ANIM_FADE_SECONDS);
      }
    }
  }

  anim.activeAction = nextAction;
  anim.activeClipName = clip.name;
  anim.activeState = state;
}

function buildNormalizedModel(
  asset: CachedGltfAsset,
  def: UnitDef,
): {
  container: THREE.Group;
  anim: UnitAnimController | null;
  managedMeshes: ManagedMeshEntry[];
  muzzleNodes: Map<string, THREE.Object3D>;
} {
  const clonedRoot = SkeletonUtils.clone(asset.gltf.scene);

  const targetHeight = def.modelHeight ?? DEFAULT_MODEL_HEIGHT;
  const rawHeight = asset.rawSize.y;
  const scale = Number.isFinite(rawHeight) && rawHeight > 0.01 ? targetHeight / rawHeight : 1;

  clonedRoot.scale.setScalar(scale);
  clonedRoot.position.set(
    -asset.rawCenter.x * scale,
    -asset.rawMinY * scale,
    -asset.rawCenter.z * scale,
  );

  const hiddenSet = def.hiddenMeshes?.length ? new Set(def.hiddenMeshes) : null;
  const exShowSet = def.exShowMeshes?.length ? new Set(def.exShowMeshes) : null;
  const altShowSet = def.altForm?.showMeshes?.length ? new Set(def.altForm.showMeshes) : null;
  const managedMeshes: ManagedMeshEntry[] = [];
  const muzzleNodes = new Map<string, THREE.Object3D>();

  clonedRoot.traverse((node) => {
    node.userData.sharedAsset = true;
    if (node.name && /fire|muzzle|gun.*point/i.test(node.name)) {
      if (!muzzleNodes.has(node.name)) {
        muzzleNodes.set(node.name, node);
      } else {
        let dup = 2;
        while (muzzleNodes.has(`${node.name}#${dup}`)) dup += 1;
        muzzleNodes.set(`${node.name}#${dup}`, node);
      }
    }
    const showOnEx = exShowSet ? exShowSet.has(node.name) : false;
    const showOnAlt = altShowSet ? altShowSet.has(node.name) : false;
    if (showOnEx || showOnAlt) {
      managedMeshes.push({ node, showOnEx, showOnAlt });
      node.visible = false;
    } else if (hiddenSet && hiddenSet.has(node.name)) {
      node.visible = false;
    }
    if (node instanceof THREE.Mesh) {
      node.castShadow = true;
      node.receiveShadow = true;
    }
  });

  if (def.modelPath && !loggedMuzzlePaths.has(def.modelPath)) {
    loggedMuzzlePaths.add(def.modelPath);
    console.info(`[models] ${def.modelPath} muzzleNodes:`, Array.from(muzzleNodes.keys()));
  }

  const container = new THREE.Group();
  container.rotation.y = def.modelYawOffset ?? 0;
  container.add(clonedRoot);

  let anim: UnitAnimController | null = null;
  if (asset.gltf.animations.length > 0) {
    const mixer = new THREE.AnimationMixer(clonedRoot);
    anim = {
      mixer,
      clips: asset.gltf.animations,
      actionsByClip: new Map<string, THREE.AnimationAction>(),
      activeAction: null,
      activeClipName: null,
      activeState: null,
      attackRemaining: 0,
      exSequence: null,
      modelRoot: clonedRoot,
    };

    const idleClip = resolveClipForState(asset.gltf.animations, def, 'idle', false);
    if (idleClip) {
      const action = getOrCreateAction(anim, idleClip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.clampWhenFinished = false;
      action.play();
      anim.activeAction = action;
      anim.activeClipName = idleClip.name;
      anim.activeState = 'idle';
      mixer.update(0);
    }
  }

  return { container, anim, managedMeshes, muzzleNodes };
}

function makeStdMat(color: number, roughness = 0.55, metalness = 0.12): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function buildDefaultVisual(
  palette: TeamPalette,
  registerMesh: (mesh: THREE.Mesh) => THREE.Mesh,
): THREE.Group {
  const group = new THREE.Group();
  const body = registerMesh(
    new THREE.Mesh(
      new THREE.CylinderGeometry(0.38, 0.42, 1.2, 12),
      makeStdMat(palette.main, 0.5, 0.1),
    ),
  );
  body.position.set(0, 0.6, 0);
  group.add(body);

  const marker = registerMesh(
    new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.16, 0.25), makeStdMat(palette.accent, 0.3, 0.2)),
  );
  marker.position.set(0, 0.95, 0.35);
  group.add(marker);

  return group;
}

export function createArenaVisuals(width: number, depth: number): {
  group: THREE.Group;
  floorMesh: THREE.Mesh;
} {
  const group = new THREE.Group();

  const floorGeo = new THREE.PlaneGeometry(width, depth);
  const floorMat = new THREE.MeshStandardMaterial({
    color: 0xdbe3ec,
    roughness: 0.94,
    metalness: 0.02,
  });
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.receiveShadow = true;
  group.add(floorMesh);

  const gridMat = new THREE.LineBasicMaterial({
    color: 0x94a3b8,
    transparent: true,
    opacity: 0.28,
  });
  const step = 2;
  const halfW = width / 2;
  const halfD = depth / 2;
  const points: number[] = [];

  for (let x = -halfW; x <= halfW; x += step) {
    points.push(x, 0.012, -halfD, x, 0.012, halfD);
  }
  for (let z = -halfD; z <= halfD; z += step) {
    points.push(-halfW, 0.012, z, halfW, 0.012, z);
  }
  const gridGeo = new THREE.BufferGeometry();
  gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  group.add(new THREE.LineSegments(gridGeo, gridMat));

  const borderMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.72 });
  const sideGeo = new THREE.BoxGeometry(width + 0.6, 0.32, 0.3);
  const topBorder = new THREE.Mesh(sideGeo, borderMat);
  topBorder.position.set(0, 0.16, -depth / 2 - 0.15);
  group.add(topBorder);
  const bottomBorder = new THREE.Mesh(sideGeo, borderMat);
  bottomBorder.position.set(0, 0.16, depth / 2 + 0.15);
  group.add(bottomBorder);

  const endGeo = new THREE.BoxGeometry(0.3, 0.32, depth);
  const leftBorder = new THREE.Mesh(endGeo, borderMat);
  leftBorder.position.set(-width / 2 - 0.15, 0.16, 0);
  group.add(leftBorder);
  const rightBorder = new THREE.Mesh(endGeo, borderMat);
  rightBorder.position.set(width / 2 + 0.15, 0.16, 0);
  group.add(rightBorder);

  return { group, floorMesh };
}

export function createPlacementMarker(): THREE.Mesh {
  const geo = new THREE.RingGeometry(0.55, 0.72, 24);
  const mat = new THREE.MeshBasicMaterial({
    color: 0x2563eb,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.65,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.04;
  mesh.visible = false;
  return mesh;
}

export function updatePlacementMarker(
  marker: THREE.Mesh,
  visible: boolean,
  x: number,
  z: number,
  team: Team,
  radius: number,
): void {
  marker.visible = visible;
  if (!visible) return;
  marker.position.set(x, 0.04, z);
  const scale = Math.max(0.75, radius * 1.25);
  marker.scale.set(scale, scale, 1);
  const mat = marker.material as THREE.MeshBasicMaterial;
  mat.color.setHex(TEAM_PALETTES[team].main);
}

function attachExternalModel(visual: UnitVisual, def: UnitDef, asset: CachedGltfAsset): void {
  if (visual.disposed) return;

  const oldChildren = [...visual.modelOffset.children];
  for (const child of oldChildren) {
    visual.modelOffset.remove(child);
    disposeObject3D(child);
  }

  const { container, anim, managedMeshes, muzzleNodes } = buildNormalizedModel(asset, def);
  visual.modelOffset.add(container);
  visual.usingExternalModel = true;
  visual.anim = anim;
  visual.managedMeshes = managedMeshes;
  visual.muzzleNodes = muzzleNodes;
  syncManagedMeshes(visual);

  const modelHeight = def.modelHeight ?? DEFAULT_MODEL_HEIGHT;
  visual.hpBarGroup.position.y = Math.max(1.95, modelHeight + 0.38);
}

export function resolveMuzzleWorldPos(
  unit: RuntimeUnit,
  nodeNames: readonly string[] | undefined,
  shotIndex: number,
  out: THREE.Vector3,
): boolean {
  if (unit.def.ex?.exAura === 'neru_ex') {
    unit.visual.root.position.set(unit.x, unit.y, unit.z);
    unit.visual.root.rotation.y = unit.yaw;
    resolveNeruMuzzleLocalPos(unit.visual, shotIndex % 2, out);
    unit.visual.root.localToWorld(out);
    return true;
  }

  const map = unit.visual.muzzleNodes;
  if (!map || map.size === 0) return false;

  const node =
    nodeNames && nodeNames.length > 0
      ? map.get(nodeNames[shotIndex % nodeNames.length])
      : map.get('fire_01');
  if (!node) return false;

  unit.visual.root.position.set(unit.x, unit.y, unit.z);
  unit.visual.root.rotation.y = unit.yaw;
  unit.visual.root.updateMatrixWorld(true);
  node.getWorldPosition(out);
  return true;
}

export function createUnitVisual(def: UnitDef, team: Team, unitId: number): UnitVisual {
  const palette = TEAM_PALETTES[team];
  const root = new THREE.Group();
  root.userData.unitId = unitId;

  const registerMesh = (mesh: THREE.Mesh): THREE.Mesh => {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  };

  const fallbackModel = buildDefaultVisual(palette, registerMesh);
  const modelOffset = new THREE.Group();
  modelOffset.add(fallbackModel);

  const bodyGroup = new THREE.Group();
  bodyGroup.add(modelOffset);
  root.add(bodyGroup);

  const modelHeight = def.modelHeight ?? DEFAULT_MODEL_HEIGHT;
  const ragdollPivotY = Math.max(0.58, modelHeight * 0.48);

  const proxyRadius = Math.max(def.radius, 0.56);
  const hitProxy = new THREE.Mesh(
    new THREE.CylinderGeometry(proxyRadius, proxyRadius, modelHeight, 10),
    new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
    }),
  );
  hitProxy.position.y = modelHeight * 0.5;
  hitProxy.userData.unitId = unitId;
  hitProxy.userData.isHitProxy = true;
  root.add(hitProxy);

  const ringRadius = Math.max(def.radius * 0.96, 0.58);
  const baseDisc = new THREE.Mesh(
    new THREE.CircleGeometry(ringRadius, 24),
    new THREE.MeshBasicMaterial({
      color: palette.main,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    }),
  );
  baseDisc.rotation.x = -Math.PI / 2;
  baseDisc.position.y = 0.025;
  root.add(baseDisc);

  const baseRing = new THREE.Mesh(
    new THREE.RingGeometry(ringRadius * 0.78, ringRadius, 24),
    new THREE.MeshBasicMaterial({
      color: palette.main,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    }),
  );
  baseRing.rotation.x = -Math.PI / 2;
  baseRing.position.y = 0.03;
  root.add(baseRing);

  const stunRing = new THREE.Mesh(
    new THREE.TorusGeometry(Math.max(0.32, def.radius * 0.56), 0.05, 8, 24),
    new THREE.MeshBasicMaterial({ color: 0xfacc15 }),
  );
  stunRing.rotation.x = Math.PI / 2;
  stunRing.position.set(0, modelHeight + 0.14, 0);
  stunRing.visible = false;
  root.add(stunRing);

  const hpBarGroup = new THREE.Group();
  hpBarGroup.position.set(0, Math.max(1.95, modelHeight + 0.38), 0);
  const barWidth = Math.max(0.9, def.radius * 1.55);
  const barHeight = 0.12;

  const hpBg = new THREE.Mesh(
    new THREE.PlaneGeometry(barWidth, barHeight),
    new THREE.MeshBasicMaterial({ color: 0x0f172a, side: THREE.DoubleSide }),
  );
  hpBarGroup.add(hpBg);

  const fillGeo = new THREE.PlaneGeometry(barWidth - 0.04, barHeight - 0.04);
  fillGeo.translate((barWidth - 0.04) / 2, 0, 0);
  const hpBarFill = new THREE.Mesh(
    fillGeo,
    new THREE.MeshBasicMaterial({ color: palette.hp, side: THREE.DoubleSide }),
  );
  hpBarFill.position.set(-(barWidth - 0.04) / 2, 0, 0.01);
  hpBarGroup.add(hpBarFill);

  root.add(hpBarGroup);

  const visual: UnitVisual = {
    root,
    bodyGroup,
    modelOffset,
    hitProxy,
    managedMeshes: [],
    muzzleNodes: new Map(),
    stunRing,
    ragdollPivotY,
    hpBarFill,
    hpBarGroup,
    shakeTimer: 0,
    shakeIntensity: 0,
    walkPhase: 0,
    usingExternalModel: false,
    anim: null,
    isCastingEx: false,
    isAltForm: false,
    exTimerFallback: 0,
    exAura: null,
    selfHidden: false,
    disposed: false,
  };

  if (def.modelPath) {
    const cached = gltfCache.get(def.modelPath);
    if (cached) {
      attachExternalModel(visual, def, cached);
    } else {
      loadGltfAsset(def.modelPath).then((asset) => {
        if (!asset || visual.disposed) return;
        attachExternalModel(visual, def, asset);
      });
    }
  }

  return visual;
}

export function triggerHitShake(visual: UnitVisual, intensity = 0.12): void {
  visual.shakeTimer = 0.16;
  visual.shakeIntensity = Math.max(visual.shakeIntensity, Math.min(0.24, intensity));
}

export function launchDeathRagdoll(
  unit: RuntimeUnit,
  hitDirX: number,
  hitDirZ: number,
  impulse: number,
  initialVy = 0,
): RagdollState {
  const dirLen = Math.hypot(hitDirX, hitDirZ);
  const nx = dirLen > 1e-4 ? hitDirX / dirLen : Math.cos(Math.random() * Math.PI * 2);
  const nz = dirLen > 1e-4 ? hitDirZ / dirLen : Math.sin(Math.random() * Math.PI * 2);

  const clampedImpulse = Math.max(1.8, Math.min(20, impulse));
  const horiz = Math.max(4.4, clampedImpulse * (0.85 + Math.random() * 0.2));
  const vy = Math.max(5.6, Math.min(13.5, 4.8 + clampedImpulse * 0.56 + initialVy * 0.4));

  const pivotY = unit.visual.ragdollPivotY;
  unit.visual.modelOffset.position.set(0, -pivotY, 0);
  unit.visual.bodyGroup.position.set(0, 0, 0);
  unit.visual.hpBarGroup.visible = false;
  unit.y = Math.max(unit.y, pivotY);

  cancelExVisual(unit.visual);
  clearAllNormalFx(unit.visual);
  unit.visual.stunRing.visible = false;
  if (unit.visual.anim) {
    unit.visual.anim.attackRemaining = 0;
  }

  const spinScale = Math.min(2.1, 0.9 + clampedImpulse * 0.085);
  const sign = Math.random() > 0.5 ? 1 : -1;
  const rx = Math.max(
    -14,
    Math.min(14, (nz * 7.8 + sign * 3.4 + (Math.random() - 0.5) * 4.2) * spinScale),
  );
  const ry = Math.max(-10, Math.min(10, (Math.random() - 0.5) * 7.5 * spinScale));
  const rz = Math.max(
    -14,
    Math.min(14, (-nx * 7.8 + (Math.random() - 0.5) * 4.2) * spinScale),
  );

  const pitchOrRoll = Math.random() > 0.32;
  const lieSign = Math.random() > 0.5 ? 1 : -1;

  return {
    vx: nx * horiz + (Math.random() - 0.5) * 1.4,
    vy,
    vz: nz * horiz + (Math.random() - 0.5) * 1.4,
    rx,
    ry,
    rz,
    bounces: 0,
    settled: false,
    settlePitch: pitchOrRoll ? lieSign * (Math.PI / 2) : 0,
    settleRoll: pitchOrRoll ? 0 : lieSign * (Math.PI / 2),
    settleHeight: Math.max(0.42, unit.def.radius * 0.72),
  };
}

export function stepDeathRagdoll(
  unit: RuntimeUnit,
  dt: number,
  boundsX: number,
  boundsZ: number,
): void {
  const r = unit.ragdoll;
  if (!r) return;

  const { root, bodyGroup } = unit.visual;
  if (!r.settled) {
    const gravity = 20.5;
    r.vy -= gravity * dt;

    unit.x += r.vx * dt;
    unit.y += r.vy * dt;
    unit.z += r.vz * dt;

    const maxX = boundsX - 0.45;
    const maxZ = boundsZ - 0.45;
    if (Math.abs(unit.x) > maxX) {
      unit.x = Math.sign(unit.x) * maxX;
      r.vx *= -0.45;
    }
    if (Math.abs(unit.z) > maxZ) {
      unit.z = Math.sign(unit.z) * maxZ;
      r.vz *= -0.45;
    }

    bodyGroup.rotation.x += r.rx * dt;
    bodyGroup.rotation.y += r.ry * dt;
    bodyGroup.rotation.z += r.rz * dt;

    if (unit.y <= r.settleHeight) {
      unit.y = r.settleHeight;
      if (r.bounces < 3 && Math.abs(r.vy) > 1.35) {
        r.vy = -r.vy * 0.45;
        r.vx *= 0.64;
        r.vz *= 0.64;
        r.rx *= 0.58;
        r.ry *= 0.55;
        r.rz *= 0.58;
        r.bounces += 1;
      } else {
        r.vy = 0;
        r.vx *= 0.35;
        r.vz *= 0.35;
        r.settled = true;
      }
    }
  } else {
    unit.x += r.vx * dt;
    unit.z += r.vz * dt;
    const drag = Math.exp(-5.2 * dt);
    r.vx *= drag;
    r.vz *= drag;
    if (Math.abs(r.vx) < 0.02) r.vx = 0;
    if (Math.abs(r.vz) < 0.02) r.vz = 0;

    unit.y = r.settleHeight;
    const blend = Math.min(1, dt * 8.5);
    bodyGroup.rotation.x += (r.settlePitch - bodyGroup.rotation.x) * blend;
    bodyGroup.rotation.z += (r.settleRoll - bodyGroup.rotation.z) * blend;
    bodyGroup.position.set(0, 0, 0);
  }

  root.position.set(unit.x, unit.y, unit.z);
  root.rotation.y = unit.yaw;
}

export function startExVisual(
  visual: UnitVisual,
  def: UnitDef,
  isAltForm: boolean,
  effectiveFireDelay: number,
  onStepStart?: (stepIndex: number, sequenceLength: number) => void,
): void {
  visual.isCastingEx = true;
  visual.isAltForm = isAltForm;
  visual.exTimerFallback = 0;
  syncManagedMeshes(visual);

  if (def.ex?.exAura) {
    spawnExAura(visual, def.ex.exAura, def, effectiveFireDelay);
  }

  const anim = visual.anim;
  if (!anim) {
    visual.exTimerFallback = Math.max(effectiveFireDelay, 0.25);
    onStepStart?.(0, 1);
    return;
  }

  const clips = resolveExClipSequence(anim.clips, def, isAltForm);
  if (clips.length === 0) {
    visual.exTimerFallback = Math.max(effectiveFireDelay, 0.25);
    onStepStart?.(0, 1);
    return;
  }

  detachExListener(anim);
  const timeScale = def.ex?.animTimeScale ?? 1;
  const seq: ExSequenceState = {
    clips,
    stepIndex: 0,
    activeAction: null,
    timeScale,
    onStepStart,
    onFinished: null,
  };
  anim.exSequence = seq;
  anim.attackRemaining = 0;

  const playStep = (index: number, prevAction: THREE.AnimationAction | null): void => {
    const clip = seq.clips[index];
    const nextAction = getOrCreateAction(anim, clip);
    nextAction.reset();
    nextAction.setLoop(THREE.LoopOnce, 1);
    nextAction.clampWhenFinished = false;
    nextAction.setEffectiveTimeScale(seq.timeScale);
    nextAction.play();

    if (prevAction && prevAction !== nextAction) {
      prevAction.crossFadeTo(nextAction, EX_FADE_IN_SECONDS, false);
    } else {
      nextAction.fadeIn(EX_FADE_IN_SECONDS);
    }

    seq.stepIndex = index;
    seq.activeAction = nextAction;
    anim.activeAction = nextAction;
    anim.activeClipName = clip.name;
    anim.activeState = 'ex';
    seq.onStepStart?.(index, seq.clips.length);
  };

  const onFinished = (event: { action: THREE.AnimationAction }): void => {
    if (anim.exSequence !== seq || event.action !== seq.activeAction) return;

    if (seq.stepIndex + 1 < seq.clips.length) {
      playStep(seq.stepIndex + 1, seq.activeAction);
      return;
    }

    detachExListener(anim);
    anim.exSequence = null;
    anim.activeAction = null;
    anim.activeClipName = null;
    anim.activeState = null;
    visual.isCastingEx = false;
    syncManagedMeshes(visual);
  };

  seq.onFinished = onFinished;
  anim.mixer.addEventListener('finished', onFinished);
  playStep(0, anim.activeAction);
}

export function cancelExVisual(visual: UnitVisual): void {
  visual.isCastingEx = false;
  visual.exTimerFallback = 0;
  clearExAura(visual);
  if (visual.anim) {
    detachExListener(visual.anim);
    const seq = visual.anim.exSequence;
    if (seq) {
      if (seq.activeAction) {
        seq.activeAction.stop();
      }
      visual.anim.exSequence = null;
      visual.anim.activeAction = null;
      visual.anim.activeClipName = null;
      visual.anim.activeState = null;
    }
  }
  syncManagedMeshes(visual);
}

export function setAltFormVisual(visual: UnitVisual, isAltForm: boolean): void {
  if (visual.isAltForm === isAltForm) return;
  visual.isAltForm = isAltForm;
  syncManagedMeshes(visual);
}

export function setUnitSelfHidden(visual: UnitVisual, hidden: boolean): void {
  visual.selfHidden = hidden;
  visual.bodyGroup.visible = !hidden;
  if (hidden) {
    visual.hpBarGroup.visible = false;
    visual.stunRing.visible = false;
    clearAllNormalFx(visual);
    if (visual.exAura) {
      visual.exAura.pillar.visible = false;
      visual.exAura.slashRing.visible = false;
      visual.exAura.darkRing.visible = false;
      getExFxHandler(visual.exAura.kind).setHidden?.(visual.exAura, true);
    }
  }
}

export function billboardUnitHealthBar(
  unit: RuntimeUnit,
  cameraQuaternion: THREE.Quaternion,
): void {
  if (!unit.alive || unit.visual.selfHidden) {
    unit.visual.hpBarGroup.visible = false;
    return;
  }

  const { hpBarGroup } = unit.visual;
  if (!hpBarGroup.visible || !hpBarGroup.parent) return;

  hpBarGroup.parent.updateWorldMatrix(true, false);
  hpBarGroup.parent.getWorldQuaternion(tmpParentQuat);
  hpBarGroup.quaternion.copy(tmpParentQuat).invert().multiply(cameraQuaternion);
}

export function updateUnitVisual(
  unit: RuntimeUnit,
  dt: number,
  cameraQuaternion: THREE.Quaternion,
  isMoving: boolean,
  attackTriggered: boolean,
  inCombat = false,
): void {
  const visual = unit.visual;

  let shakeX = 0;
  let shakeZ = 0;
  if (visual.shakeTimer > 0) {
    visual.shakeTimer = Math.max(0, visual.shakeTimer - dt);
    const s = (visual.shakeTimer / 0.16) * visual.shakeIntensity;
    shakeX = (Math.random() - 0.5) * 2 * s;
    shakeZ = (Math.random() - 0.5) * 2 * s;
    if (visual.shakeTimer === 0) {
      visual.shakeIntensity = 0;
    }
  }

  if (!unit.alive) {
    visual.hpBarGroup.visible = false;
    clearExAura(visual);
    clearAllNormalFx(visual);
    return;
  }

  visual.root.position.set(unit.x, unit.y, unit.z);
  visual.root.rotation.y = unit.yaw;

  const altFormChanged = visual.isAltForm !== unit.isAltForm;
  if (altFormChanged) {
    visual.isAltForm = unit.isAltForm;
    syncManagedMeshes(visual);
  }

  if (visual.exTimerFallback > 0) {
    visual.exTimerFallback = Math.max(0, visual.exTimerFallback - dt);
    if (visual.exTimerFallback === 0) {
      cancelExVisual(visual);
    }
  }

  updateExAura(visual, dt, cameraQuaternion);

  const isStunned = unit.stunTimer > 0;
  if (isStunned) {
    notifyStunAllNormalFx(visual);
  } else if (attackTriggered && !visual.isCastingEx && unit.def.ex?.exAura) {
    getExFxHandler(unit.def.ex.exAura).onNormalAttack?.(visual, unit);
  }
  updateAllNormalFx(visual, dt, cameraQuaternion);

  visual.stunRing.visible = isStunned && !visual.selfHidden;
  if (visual.stunRing.visible) {
    visual.stunRing.rotation.z += dt * 4.5;
  }

  if (visual.anim) {
    const anim = visual.anim;
    if (isStunned) {
      anim.attackRemaining = 0;
      const stunClip = resolveClipForState(anim.clips, unit.def, 'stun', unit.isAltForm);
      if (stunClip) {
        transitionToClip(anim, stunClip, 'stun');
      }
      anim.mixer.update(dt);
    } else if (visual.isCastingEx) {
      anim.mixer.update(dt);
    } else {
      if (anim.attackRemaining > 0) {
        anim.attackRemaining = Math.max(0, anim.attackRemaining - dt);
      }

      if (attackTriggered) {
        const attackClip = resolveClipForState(anim.clips, unit.def, 'attack', unit.isAltForm);
        if (attackClip) {
          transitionToClip(anim, attackClip, 'attack', true);
        }
      }

      if (anim.attackRemaining <= 0 && anim.activeState !== 'ex') {
        if (!isMoving && inCombat) {
          const delayClip = resolveAttackDelayClip(anim.clips, unit.def, unit.isAltForm);
          if (delayClip) {
            transitionToClip(anim, delayClip, 'idle');
          } else if (altFormChanged || anim.activeState !== 'attack') {
            const idleClip = resolveClipForState(anim.clips, unit.def, 'idle', unit.isAltForm);
            if (idleClip) {
              transitionToClip(anim, idleClip, 'idle');
            }
          }
        } else {
          const targetState: AnimState = isMoving ? 'move' : 'idle';
          let targetClip = resolveClipForState(anim.clips, unit.def, targetState, unit.isAltForm);
          if (!targetClip && targetState === 'move') {
            targetClip = resolveClipForState(anim.clips, unit.def, 'idle', unit.isAltForm);
          }
          if (targetClip) {
            transitionToClip(anim, targetClip, targetState);
          }
        }
      }

      anim.mixer.update(dt);
    }
    visual.bodyGroup.position.set(shakeX, 0, shakeZ);
    visual.bodyGroup.rotation.set(0, 0, 0);
  } else {
    const speed = Math.hypot(unit.vx, unit.vz);
    if (speed > 0.2) {
      visual.walkPhase += dt * (6 + speed * 2);
    }
    const bob = speed > 0.2 ? Math.abs(Math.sin(visual.walkPhase)) * 0.12 : 0;

    let windupLean = 0;
    if (unit.pendingFire && unit.def.fireDelay > 0) {
      const denom =
        unit.pendingFire.kind === 'ex' && unit.def.ex
          ? Math.max(0.05, unit.def.ex.fireDelay / Math.max(unit.def.ex.animTimeScale ?? 1, 0.1))
          : unit.def.fireDelay;
      const progress = 1 - Math.max(0, Math.min(1, unit.pendingFire.timer / denom));
      windupLean = -Math.sin(progress * Math.PI) * 0.22;
    }

    visual.bodyGroup.position.set(shakeX, bob, shakeZ);
    visual.bodyGroup.rotation.set(windupLean, 0, 0);
  }

  unit.isCastingEx = visual.isCastingEx;

  const ratio = Math.max(0, Math.min(1, unit.hp / unit.def.maxHp));
  visual.hpBarGroup.visible = !visual.selfHidden && ratio < 1;
  visual.hpBarFill.scale.x = Math.max(0.001, ratio);
}

export function disposeUnitVisual(visual: UnitVisual): void {
  visual.disposed = true;
  visual.muzzleNodes.clear();
  clearExAura(visual);
  clearAllNormalFx(visual);
  if (visual.anim) {
    detachExListener(visual.anim);
    visual.anim.mixer.stopAllAction();
    visual.anim.mixer.uncacheRoot(visual.anim.modelRoot);
    visual.anim = null;
  }
  disposeObject3D(visual.root);
}

function createTracerGlowTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(256, 64);
  const cy = 32;

  const headGlow = ctx.createRadialGradient(204, cy, 2, 204, cy, 26);
  headGlow.addColorStop(0, 'rgba(254, 240, 138, 0.96)');
  headGlow.addColorStop(0.45, 'rgba(249, 115, 22, 0.72)');
  headGlow.addColorStop(1, 'rgba(234, 88, 12, 0)');
  ctx.fillStyle = headGlow;
  ctx.save();
  ctx.translate(204, cy);
  ctx.scale(1.6, 0.85);
  ctx.beginPath();
  ctx.arc(0, 0, 26, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const grad = ctx.createLinearGradient(6, cy, 252, cy);
  grad.addColorStop(0, 'rgba(234, 88, 12, 0)');
  grad.addColorStop(0.32, 'rgba(234, 88, 12, 0.52)');
  grad.addColorStop(0.72, 'rgba(249, 115, 22, 0.92)');
  grad.addColorStop(0.9, 'rgba(250, 204, 21, 0.96)');
  grad.addColorStop(1, 'rgba(255, 255, 240, 0)');

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(252, cy);
  ctx.quadraticCurveTo(222, cy - 16, 198, cy - 17);
  ctx.quadraticCurveTo(106, cy - 9, 8, cy - 1.5);
  ctx.lineTo(8, cy + 1.5);
  ctx.quadraticCurveTo(106, cy + 9, 198, cy + 17);
  ctx.quadraticCurveTo(222, cy + 16, 252, cy);
  ctx.closePath();
  ctx.fill();

  return finalizeTexture(canvas);
}

function createTracerCoreTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(256, 64);
  const cy = 32;

  const grad = ctx.createLinearGradient(60, cy, 248, cy);
  grad.addColorStop(0, 'rgba(254, 240, 138, 0)');
  grad.addColorStop(0.42, 'rgba(254, 240, 138, 0.85)');
  grad.addColorStop(0.8, 'rgba(255, 255, 240, 0.98)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(248, cy);
  ctx.quadraticCurveTo(220, cy - 8, 200, cy - 9);
  ctx.quadraticCurveTo(126, cy - 5, 62, cy - 1);
  ctx.lineTo(62, cy + 1);
  ctx.quadraticCurveTo(126, cy + 5, 200, cy + 9);
  ctx.quadraticCurveTo(220, cy + 8, 248, cy);
  ctx.closePath();
  ctx.fill();

  return finalizeTexture(canvas);
}

function getTracerAssets(): TracerSharedAssets {
  if (tracerAssets) return tracerAssets;

  const ribbonGeo = new THREE.PlaneGeometry(1, 1);
  ribbonGeo.translate(-0.38, 0, 0);
  ribbonGeo.rotateY(-Math.PI / 2);

  tracerAssets = {
    ribbonGeo,
    glowMat: new THREE.MeshBasicMaterial({
      map: createTracerGlowTexture(),
      transparent: true,
      opacity: 0.96,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    coreMat: new THREE.MeshBasicMaterial({
      map: createTracerCoreTexture(),
      transparent: true,
      opacity: 0.98,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  };

  return tracerAssets;
}

function createTracerVisual(radius: number, length: number): THREE.Group {
  const assets = getTracerAssets();
  const group = new THREE.Group();
  group.userData.growIn = true;
  group.scale.z = 0.22;

  const angles: readonly number[] = [0, Math.PI / 3, -Math.PI / 3];
  const glowWidth = radius * 6.4;
  const coreWidth = radius * 4.8;

  for (const rotZ of angles) {
    const glow = new THREE.Mesh(assets.ribbonGeo, assets.glowMat);
    glow.scale.set(1, glowWidth, length);
    glow.rotation.z = rotZ;
    glow.renderOrder = 1;
    glow.userData.sharedAsset = true;
    group.add(glow);

    const core = new THREE.Mesh(assets.ribbonGeo, assets.coreMat);
    core.scale.set(1, coreWidth, length);
    core.rotation.z = rotZ;
    core.renderOrder = 2;
    core.userData.sharedAsset = true;
    group.add(core);
  }

  return group;
}

export function createProjectileVisual(
  kind: 'projectile' | 'arc_aoe',
  team: Team,
  radius?: number,
  color?: number,
  length?: number,
  shape: ProjectileShape = 'default',
): THREE.Object3D {
  const palette = TEAM_PALETTES[team];
  if (kind === 'arc_aoe') {
    const r = radius ?? 0.28;
    const emissive = color ?? 0xf97316;
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(r, 12, 10),
      new THREE.MeshStandardMaterial({
        color: color !== undefined ? color : 0x1f2937,
        emissive,
        emissiveIntensity: color !== undefined ? 0.55 : 0.45,
        roughness: 0.3,
      }),
    );
    mesh.castShadow = true;
    return mesh;
  }

  const r = radius ?? 0.14;
  const c = color ?? palette.accent;

  if (shape === 'shotgun_blast') {
    return createShotgunBlastProjectileVisual(r, length ?? 0.9);
  }

  if (shape === 'dark_lance') {
    return createDarkLanceVisual(r, length ?? 3.4);
  }

  if (shape === 'tracer') {
    return createTracerVisual(r, length ?? 0.95);
  }

  if (shape === 'missile') {
    const len = length ?? 2.2;
    const group = new THREE.Group();
    const headLen = len * 0.26;
    const bodyLen = len * 0.48;
    const tailLen = len * 0.26;

    const headGeo = new THREE.ConeGeometry(r * 0.95, headLen, 8);
    headGeo.rotateX(Math.PI / 2);
    const head = new THREE.Mesh(headGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }));
    head.position.z = bodyLen * 0.5 + headLen * 0.5;
    group.add(head);

    const bodyGeo = new THREE.CylinderGeometry(r * 0.95, r * 0.72, bodyLen, 8);
    bodyGeo.rotateX(Math.PI / 2);
    const body = new THREE.Mesh(bodyGeo, new THREE.MeshBasicMaterial({ color: c }));
    group.add(body);

    const tailGeo = new THREE.ConeGeometry(r * 0.72, tailLen, 8);
    tailGeo.rotateX(-Math.PI / 2);
    const tailColor = new THREE.Color(c).lerp(new THREE.Color(0xffffff), 0.45);
    const tail = new THREE.Mesh(
      tailGeo,
      new THREE.MeshBasicMaterial({
        color: tailColor,
        transparent: true,
        opacity: 0.78,
      }),
    );
    tail.position.z = -bodyLen * 0.5 - tailLen * 0.5;
    group.add(tail);

    return group;
  }

  if (length !== undefined && length > r * 2) {
    const geo = new THREE.CapsuleGeometry(r, Math.max(0.05, length - r * 2), 6, 10);
    geo.rotateX(Math.PI / 2);
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({
        color: c,
        emissive: c,
        emissiveIntensity: 0.78,
        roughness: 0.2,
      }),
    );
    mesh.castShadow = true;
    return mesh;
  }

  if (color !== undefined || (radius !== undefined && radius > 0.2)) {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(r, 12, 10),
      new THREE.MeshStandardMaterial({
        color: c,
        emissive: c,
        emissiveIntensity: 0.65,
        roughness: 0.25,
      }),
    );
    mesh.castShadow = true;
    return mesh;
  }

  return new THREE.Mesh(
    new THREE.SphereGeometry(r, 8, 6),
    new THREE.MeshBasicMaterial({ color: c }),
  );
}

export function disposeObject3D(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    if (child.userData.sharedAsset) return;
    if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
      child.geometry.dispose();
      if (Array.isArray(child.material)) {
        for (const m of child.material) m.dispose();
      } else {
        child.material.dispose();
      }
    }
  });
}