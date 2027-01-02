import * as THREE from 'three';
import type { RuntimeUnit, UnitDef, UnitVisual } from '../types';

export const tmpParentQuat = new THREE.Quaternion();
export const tmpInvParentQuat = new THREE.Quaternion();
export const tmpWorldPos = new THREE.Vector3();
export const tmpLocalMuzzle = new THREE.Vector3();

export type ExAuraInstance = NonNullable<UnitVisual['exAura']>;

export interface MuzzleSparkParticle {
  mesh: THREE.Mesh;
  yawOffset: number;
  pitchOffset: number;
  speed: number;
  startZ: number;
  len: number;
}

export interface ExFxHandler {
  tailSeconds: number;
  spawnAura: (visual: UnitVisual, def: UnitDef, effectiveFireDelay: number) => ExAuraInstance;
  updateAura: (
    visual: UnitVisual,
    aura: ExAuraInstance,
    dt: number,
    cameraQuaternion: THREE.Quaternion,
  ) => void;
  clearAuraExtra: (group: THREE.Group) => void;
  setHidden?: (aura: ExAuraInstance, hidden: boolean) => void;
  onNormalAttack?: (visual: UnitVisual, unit: RuntimeUnit) => void;
  onStun?: (visual: UnitVisual) => void;
  updateNormalFx?: (
    visual: UnitVisual,
    dt: number,
    cameraQuaternion: THREE.Quaternion,
  ) => void;
  clearNormalFx?: (visual: UnitVisual) => void;
}

let sharedDiscGeo: THREE.PlaneGeometry | null = null;
let sharedCoreFlashTex: THREE.CanvasTexture | null = null;

export function makeCanvas2D(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for visual texture');
  }
  return { canvas, ctx };
}

export function finalizeTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function drawBrushArcOnCtx(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  startAngle: number,
  sweep: number,
  rStart: number,
  rEnd: number,
  maxThick: number,
  color: string,
  power = 0.72,
  steps = 36,
): void {
  const outer: [number, number][] = [];
  const inner: [number, number][] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const a = startAngle + sweep * t;
    const r = rStart + (rEnd - rStart) * t;
    const w = Math.sin(t * Math.PI) ** power * maxThick;
    outer.push([cx + Math.cos(a) * (r + w * 0.62), cy + Math.sin(a) * (r + w * 0.62)]);
    inner.push([cx + Math.cos(a) * (r - w * 0.38), cy + Math.sin(a) * (r - w * 0.38)]);
  }

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(outer[0][0], outer[0][1]);
  for (let i = 1; i < outer.length; i += 1) ctx.lineTo(outer[i][0], outer[i][1]);
  for (let i = inner.length - 1; i >= 0; i -= 1) ctx.lineTo(inner[i][0], inner[i][1]);
  ctx.closePath();
  ctx.fill();
}

export function getSharedDiscGeo(): THREE.PlaneGeometry {
  if (!sharedDiscGeo) {
    sharedDiscGeo = new THREE.PlaneGeometry(1, 1);
  }
  return sharedDiscGeo;
}

export function createSharedDummyMesh(
  group: THREE.Group,
  discGeo: THREE.PlaneGeometry,
): { mat: THREE.MeshBasicMaterial; mesh: THREE.Mesh } {
  const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const mesh = new THREE.Mesh(discGeo, mat);
  mesh.visible = false;
  mesh.userData.sharedAsset = true;
  group.add(mesh);
  return { mat, mesh };
}

export function getCoreFlashTexture(): THREE.CanvasTexture {
  if (sharedCoreFlashTex) return sharedCoreFlashTex;

  const { canvas, ctx } = makeCanvas2D(256, 256);
  const cx = 128;
  const cy = 128;

  const halo = ctx.createRadialGradient(cx, cy, 4, cx, cy, 114);
  halo.addColorStop(0, 'rgba(255, 255, 255, 1)');
  halo.addColorStop(0.28, 'rgba(254, 240, 138, 0.94)');
  halo.addColorStop(0.58, 'rgba(249, 115, 22, 0.52)');
  halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, 114, 0, Math.PI * 2);
  ctx.fill();

  const spikes = 7;
  ctx.fillStyle = 'rgba(255, 251, 235, 0.96)';
  ctx.beginPath();
  for (let i = 0; i < spikes * 2; i += 1) {
    const a = (i / (spikes * 2)) * Math.PI * 2 + 0.15;
    const r = i % 2 === 0 ? (i % 4 === 0 ? 114 : 88) : 26;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();

  sharedCoreFlashTex = finalizeTexture(canvas);
  return sharedCoreFlashTex;
}

export function resolveLocalMuzzlePos(
  visual: UnitVisual,
  fallbackY: number,
  fallbackZ: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  const node = visual.muzzleNodes.get('fire_01');
  if (node) {
    visual.root.updateMatrixWorld(true);
    node.getWorldPosition(tmpWorldPos);
    visual.root.worldToLocal(tmpWorldPos);
    if (
      Number.isFinite(tmpWorldPos.x) &&
      Number.isFinite(tmpWorldPos.y) &&
      Number.isFinite(tmpWorldPos.z) &&
      tmpWorldPos.length() < 2.8 &&
      tmpWorldPos.y > 0.2 &&
      tmpWorldPos.z > 0.1
    ) {
      out.copy(tmpWorldPos);
      return out;
    }
  }
  out.set(0, fallbackY, fallbackZ);
  return out;
}

export function computeExShotTimes(def: UnitDef, effectiveFireDelay: number): number[] {
  const fd = Math.max(0.15, effectiveFireDelay);
  const ex = def.ex;
  if (!ex) return [fd];
  const totalShots = Math.max(1, ex.burstCount ?? 1);
  const times: number[] = [fd];
  let acc = fd;
  for (let i = 1; i < totalShots; i += 1) {
    let interval: number;
    if (ex.burstIntervals && ex.burstIntervals.length > 0) {
      const idx = Math.min(i - 1, ex.burstIntervals.length - 1);
      interval = Math.max(0.01, ex.burstIntervals[idx]);
    } else {
      interval = Math.max(0.01, ex.burstInterval ?? 0.55);
    }
    acc += interval;
    times.push(acc);
  }
  return times;
}

export function computeExAuraTotalDuration(
  def: UnitDef,
  effectiveFireDelay: number,
  tailSeconds: number,
): number {
  const ex = def.ex;
  if (!ex) return effectiveFireDelay + 0.5;
  const totalShots = Math.max(1, ex.burstCount ?? 1);
  let burstDuration = 0;
  if (totalShots > 1) {
    if (ex.burstIntervals && ex.burstIntervals.length > 0) {
      for (let i = 0; i < totalShots - 1; i += 1) {
        const idx = Math.min(i, ex.burstIntervals.length - 1);
        burstDuration += Math.max(0.01, ex.burstIntervals[idx]);
      }
    } else {
      burstDuration = (totalShots - 1) * Math.max(0.01, ex.burstInterval ?? 0.08);
    }
  }
  return effectiveFireDelay + burstDuration + tailSeconds;
}