import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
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
const tmpParentQuat = new THREE.Quaternion();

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
const failedModelPaths = new Set<string>();

// --- Shared procedural assets for Dark Magenta (Hina EX) & Dark Cyan (Shiroko*Terror EX) ---
interface DarkLanceSharedAssets {
  ribbonGeo: THREE.PlaneGeometry;
  headConeGeo: THREE.ConeGeometry;
  tailConeGeo: THREE.ConeGeometry;
  glowMat: THREE.MeshBasicMaterial;
  coreMat: THREE.MeshBasicMaterial;
  rimMat: THREE.MeshBasicMaterial;
  solidCoreMat: THREE.MeshBasicMaterial;
}

interface DarkAuraSharedAssets {
  discGeo: THREE.PlaneGeometry;
  pillarGeo: THREE.CylinderGeometry;
  inkVortexTex: THREE.CanvasTexture;
  floorGlowTex: THREE.CanvasTexture;
  pillarTex: THREE.CanvasTexture;
  slashBurstTex: THREE.CanvasTexture;
}

interface CyanAuraSharedAssets {
  discGeo: THREE.PlaneGeometry;
  shardGeos: readonly [THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry];
  inkSwirlTex: THREE.CanvasTexture;
  floorGlowTex: THREE.CanvasTexture;
  slashArcTex: THREE.CanvasTexture;
  darkArcTex: THREE.CanvasTexture;
}

interface CyanShardParticle {
  obj: THREE.Object3D;
  coreMat: THREE.MeshBasicMaterial;
  rimMat: THREE.MeshBasicMaterial | null;
  delay: number;
  life: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  baseScale: number;
  peakOpacity: number;
}

interface CyanAuraExtra {
  shardsGroup: THREE.Group;
  shards: CyanShardParticle[];
}

interface TracerSharedAssets {
  ribbonGeo: THREE.PlaneGeometry;
  glowMat: THREE.MeshBasicMaterial;
  coreMat: THREE.MeshBasicMaterial;
}

let darkLanceAssets: DarkLanceSharedAssets | null = null;
let darkAuraAssets: DarkAuraSharedAssets | null = null;
let cyanAuraAssets: CyanAuraSharedAssets | null = null;
let tracerAssets: TracerSharedAssets | null = null;

// src/types.ts 수정 없이 dark_cyan 파편 상태를 안전하게 관리
const cyanAuraExtrasMap = new WeakMap<THREE.Group, CyanAuraExtra>();

function makeCanvas2D(width: number, height: number): {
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

function finalizeTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function drawBrushArcOnCtx(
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

function createDarkLanceGlowTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(512, 128);
  const cy = 64;

  const headGlow = ctx.createRadialGradient(392, cy, 4, 392, cy, 64);
  headGlow.addColorStop(0, 'rgba(245, 208, 254, 0.92)');
  headGlow.addColorStop(0.32, 'rgba(217, 70, 239, 0.72)');
  headGlow.addColorStop(0.7, 'rgba(147, 51, 234, 0.25)');
  headGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = headGlow;
  ctx.save();
  ctx.translate(392, cy);
  ctx.scale(1.8, 0.9);
  ctx.beginPath();
  ctx.arc(0, 0, 64, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const grad = ctx.createLinearGradient(8, cy, 504, cy);
  grad.addColorStop(0, 'rgba(126, 34, 206, 0)');
  grad.addColorStop(0.28, 'rgba(168, 85, 247, 0.45)');
  grad.addColorStop(0.66, 'rgba(217, 70, 239, 0.88)');
  grad.addColorStop(0.86, 'rgba(240, 171, 252, 0.95)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(506, cy);
  ctx.quadraticCurveTo(445, cy - 34, 385, cy - 42);
  ctx.quadraticCurveTo(210, cy - 28, 12, cy - 4);
  ctx.lineTo(12, cy + 4);
  ctx.quadraticCurveTo(210, cy + 28, 385, cy + 42);
  ctx.quadraticCurveTo(445, cy + 34, 506, cy);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = 'rgba(232, 121, 249, 0.72)';
  ctx.beginPath();
  ctx.moveTo(432, cy - 10);
  ctx.quadraticCurveTo(356, cy - 52, 276, cy - 58);
  ctx.quadraticCurveTo(324, cy - 28, 360, cy - 10);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(432, cy + 10);
  ctx.quadraticCurveTo(356, cy + 52, 276, cy + 58);
  ctx.quadraticCurveTo(324, cy + 28, 360, cy + 10);
  ctx.closePath();
  ctx.fill();

  return finalizeTexture(canvas);
}

function createDarkLanceCoreTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(512, 128);
  const cy = 64;

  ctx.fillStyle = 'rgba(59, 7, 100, 0.85)';
  ctx.beginPath();
  ctx.moveTo(500, cy);
  ctx.quadraticCurveTo(450, cy - 20, 404, cy - 26);
  ctx.quadraticCurveTo(225, cy - 16, 20, cy - 2);
  ctx.lineTo(20, cy + 2);
  ctx.quadraticCurveTo(225, cy + 16, 404, cy + 26);
  ctx.quadraticCurveTo(450, cy + 20, 500, cy);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#05010a';
  ctx.beginPath();
  ctx.moveTo(494, cy);
  ctx.quadraticCurveTo(446, cy - 16, 404, cy - 20);
  ctx.quadraticCurveTo(232, cy - 12, 34, cy - 1.5);
  ctx.lineTo(34, cy + 1.5);
  ctx.quadraticCurveTo(232, cy + 12, 404, cy + 20);
  ctx.quadraticCurveTo(446, cy + 16, 494, cy);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(395, cy - 14);
  ctx.quadraticCurveTo(328, cy - 34, 248, cy - 38);
  ctx.quadraticCurveTo(298, cy - 18, 336, cy - 8);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(395, cy + 14);
  ctx.quadraticCurveTo(328, cy + 34, 248, cy + 38);
  ctx.quadraticCurveTo(298, cy + 18, 336, cy + 8);
  ctx.closePath();
  ctx.fill();

  return finalizeTexture(canvas);
}

function createDarkLanceRimTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(512, 64);
  const cy = 32;
  const grad = ctx.createLinearGradient(250, cy, 504, cy);
  grad.addColorStop(0, 'rgba(240, 171, 252, 0)');
  grad.addColorStop(0.55, 'rgba(240, 171, 252, 0.85)');
  grad.addColorStop(0.88, 'rgba(255, 255, 255, 0.96)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');

  ctx.strokeStyle = grad;
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(270, cy - 8);
  ctx.quadraticCurveTo(408, cy - 16, 498, cy);
  ctx.quadraticCurveTo(408, cy + 16, 270, cy + 8);
  ctx.stroke();

  return finalizeTexture(canvas);
}

function createDarkInkVortexTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(512, 512);
  const cx = 256;
  const cy = 256;

  drawBrushArcOnCtx(ctx, cx, cy, 0.2, 2.75, 114, 168, 36, 'rgba(46, 16, 101, 0.72)');
  drawBrushArcOnCtx(ctx, cx, cy, 2.15, 2.6, 120, 174, 34, 'rgba(46, 16, 101, 0.7)');
  drawBrushArcOnCtx(ctx, cx, cy, 4.2, 2.45, 112, 164, 30, 'rgba(46, 16, 101, 0.68)');

  drawBrushArcOnCtx(ctx, cx, cy, 0.05, 2.85, 112, 162, 28, 'rgba(5, 1, 10, 0.96)');
  drawBrushArcOnCtx(ctx, cx, cy, 2.05, 2.75, 118, 170, 26, 'rgba(5, 1, 10, 0.95)');
  drawBrushArcOnCtx(ctx, cx, cy, 4.15, 2.55, 110, 158, 24, 'rgba(5, 1, 10, 0.94)');
  drawBrushArcOnCtx(ctx, cx, cy, 1.1, 1.9, 148, 206, 15, 'rgba(5, 1, 10, 0.92)');
  drawBrushArcOnCtx(ctx, cx, cy, 4.5, 1.85, 152, 212, 14, 'rgba(5, 1, 10, 0.92)');

  const spikes = 12;
  for (let i = 0; i < spikes; i += 1) {
    const a = (i / spikes) * Math.PI * 2 + (i % 2) * 0.14;
    const baseR = 148 + (i % 3) * 14;
    const tipR = baseR + 46 + (i % 4) * 14;
    const tipA = a + 0.34;
    ctx.fillStyle = 'rgba(5, 1, 10, 0.94)';
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a - 0.045) * baseR, cy + Math.sin(a - 0.045) * baseR);
    ctx.quadraticCurveTo(
      cx + Math.cos(a + 0.18) * ((baseR + tipR) * 0.52),
      cy + Math.sin(a + 0.18) * ((baseR + tipR) * 0.52),
      cx + Math.cos(tipA) * tipR,
      cy + Math.sin(tipA) * tipR,
    );
    ctx.quadraticCurveTo(
      cx + Math.cos(a + 0.14) * ((baseR + tipR) * 0.5),
      cy + Math.sin(a + 0.14) * ((baseR + tipR) * 0.5),
      cx + Math.cos(a + 0.045) * baseR,
      cy + Math.sin(a + 0.045) * baseR,
    );
    ctx.closePath();
    ctx.fill();

    const dr = tipR + 8 + (i % 2) * 9;
    const da = tipA + 0.06;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(da) * dr, cy + Math.sin(da) * dr, 3 + (i % 3) * 1.4, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.globalCompositeOperation = 'destination-out';
  const cutout = ctx.createRadialGradient(cx, cy, 42, cx, cy, 98);
  cutout.addColorStop(0, 'rgba(0, 0, 0, 1)');
  cutout.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = cutout;
  ctx.beginPath();
  ctx.arc(cx, cy, 98, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';

  return finalizeTexture(canvas);
}

function createDarkFloorGlowTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(256, 256);
  const g = ctx.createRadialGradient(128, 128, 18, 128, 128, 122);
  g.addColorStop(0, 'rgba(245, 208, 254, 0.35)');
  g.addColorStop(0.46, 'rgba(232, 121, 249, 0.92)');
  g.addColorStop(0.68, 'rgba(192, 38, 211, 0.56)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  return finalizeTexture(canvas);
}

function createDarkPillarTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(512, 256);

  const baseGrad = ctx.createLinearGradient(0, 256, 0, 0);
  baseGrad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
  baseGrad.addColorStop(0.18, 'rgba(244, 114, 182, 0.85)');
  baseGrad.addColorStop(0.48, 'rgba(217, 70, 239, 0.42)');
  baseGrad.addColorStop(0.92, 'rgba(168, 85, 247, 0.04)');
  baseGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, 512, 256);

  const streakCount = 18;
  for (let i = 0; i < streakCount; i += 1) {
    const x = (i / streakCount) * 512;
    const width = 10 + (i % 3) * 7;
    const topY = 14 + ((i * 37) % 88);
    const sg = ctx.createLinearGradient(x, 256, x, topY);
    sg.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
    sg.addColorStop(0.32, 'rgba(240, 171, 252, 0.72)');
    sg.addColorStop(0.75, 'rgba(217, 70, 239, 0.35)');
    sg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = sg;

    for (const offset of [-512, 0, 512]) {
      ctx.beginPath();
      ctx.moveTo(x + offset - width * 0.5, 256);
      ctx.lineTo(x + offset - width * 0.14, topY);
      ctx.lineTo(x + offset + width * 0.14, topY);
      ctx.lineTo(x + offset + width * 0.5, 256);
      ctx.closePath();
      ctx.fill();
    }
  }

  const tex = finalizeTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function createDarkSlashBurstTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(256, 256);
  const cx = 128;
  const cy = 128;

  const halo = ctx.createRadialGradient(cx, cy, 48, cx, cy, 122);
  halo.addColorStop(0, 'rgba(0, 0, 0, 0)');
  halo.addColorStop(0.45, 'rgba(232, 121, 249, 0.42)');
  halo.addColorStop(0.68, 'rgba(255, 255, 255, 0.96)');
  halo.addColorStop(0.84, 'rgba(217, 70, 239, 0.65)');
  halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, 122, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.lineCap = 'round';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(cx, cy, 94, 0.25, 2.8);
  ctx.stroke();
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.arc(cx, cy, 98, 3.25, 5.75);
  ctx.stroke();

  return finalizeTexture(canvas);
}

// --- Shiroko*Terror EX ("화력 강화") 전용 텍스처 & 각진 파편 지오메트리 (영상 00:07.500 ~ 00:08.500) ---

function createCyanShardGeoA(): THREE.BufferGeometry {
  // 길고 날카로운 비대칭 단검/유리 가시 조각
  const geo = new THREE.BufferGeometry();
  const vertices = new Float32Array([
    0.0, 0.56, 0.0, // 0 top tip
    -0.24, -0.04, 0.0, // 1 left
    0.18, 0.08, 0.0, // 2 right
    0.02, 0.04, 0.045, // 3 front ridge
    -0.02, 0.04, -0.045, // 4 back ridge
    -0.06, -0.34, 0.0, // 5 bottom tip
  ]);
  const indices = [
    0, 1, 3,
    0, 3, 2,
    0, 2, 4,
    0, 4, 1,
    5, 3, 1,
    5, 2, 3,
    5, 4, 2,
    5, 1, 4,
  ];
  geo.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createCyanShardGeoB(): THREE.BufferGeometry {
  // 깨진 비대칭 삼각형 결정/유리 조각 (얇은 3D 쐐기형)
  const geo = new THREE.BufferGeometry();
  const vertices = new Float32Array([
    -0.32, -0.22, 0.025, // 0 front A
    0.36, -0.08, 0.025, // 1 front B
    -0.04, 0.34, 0.025, // 2 front C
    -0.32, -0.22, -0.025, // 3 back A
    0.36, -0.08, -0.025, // 4 back B
    -0.04, 0.34, -0.025, // 5 back C
  ]);
  const indices = [
    0, 1, 2,
    3, 5, 4,
    0, 3, 4,
    0, 4, 1,
    1, 4, 5,
    1, 5, 2,
    2, 5, 3,
    2, 3, 0,
  ];
  geo.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createCyanShardGeoC(): THREE.BufferGeometry {
  // 각진 비대칭 사각형 파편 조각
  const geo = new THREE.BufferGeometry();
  const vertices = new Float32Array([
    -0.18, -0.32, 0.02, // 0 front
    0.26, -0.14, 0.02, // 1 front
    0.14, 0.32, 0.02, // 2 front
    -0.24, 0.12, 0.02, // 3 front
    -0.18, -0.32, -0.02, // 4 back
    0.26, -0.14, -0.02, // 5 back
    0.14, 0.32, -0.02, // 6 back
    -0.24, 0.12, -0.02, // 7 back
  ]);
  const indices = [
    0, 1, 2,
    0, 2, 3,
    4, 6, 5,
    4, 7, 6,
    0, 4, 5,
    0, 5, 1,
    1, 5, 6,
    1, 6, 2,
    2, 6, 7,
    2, 7, 3,
    3, 7, 4,
    3, 4, 0,
  ];
  geo.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createCyanInkSwirlTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(512, 512);
  const cx = 256;
  const cy = 256;

  drawBrushArcOnCtx(ctx, cx, cy, 0.1, 2.6, 108, 174, 40, 'rgba(8, 47, 73, 0.68)', 0.68);
  drawBrushArcOnCtx(ctx, cx, cy, 2.25, 2.5, 112, 180, 38, 'rgba(12, 74, 110, 0.62)', 0.72);
  drawBrushArcOnCtx(ctx, cx, cy, 4.35, 2.35, 104, 168, 34, 'rgba(8, 47, 73, 0.68)', 0.7);

  drawBrushArcOnCtx(ctx, cx, cy, 0.0, 2.7, 106, 168, 32, 'rgba(4, 7, 15, 0.96)', 0.68);
  drawBrushArcOnCtx(ctx, cx, cy, 2.1, 2.65, 112, 176, 28, 'rgba(3, 6, 14, 0.95)', 0.7);
  drawBrushArcOnCtx(ctx, cx, cy, 4.2, 2.45, 102, 162, 26, 'rgba(4, 7, 15, 0.94)', 0.7);
  drawBrushArcOnCtx(ctx, cx, cy, 1.05, 1.85, 152, 212, 16, 'rgba(4, 7, 15, 0.9)', 0.76);
  drawBrushArcOnCtx(ctx, cx, cy, 4.45, 1.8, 156, 216, 14, 'rgba(4, 7, 15, 0.9)', 0.76);

  const spikes = 14;
  for (let i = 0; i < spikes; i += 1) {
    const a = (i / spikes) * Math.PI * 2 + (i % 2) * 0.12;
    const baseR = 136 + (i % 3) * 16;
    const tipR = baseR + 48 + (i % 4) * 14;
    const tipA = a + 0.38;
    ctx.fillStyle = i % 3 === 0 ? 'rgba(8, 47, 73, 0.84)' : 'rgba(3, 6, 14, 0.95)';
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a - 0.055) * baseR, cy + Math.sin(a - 0.055) * baseR);
    ctx.quadraticCurveTo(
      cx + Math.cos(a + 0.22) * ((baseR + tipR) * 0.54),
      cy + Math.sin(a + 0.22) * ((baseR + tipR) * 0.54),
      cx + Math.cos(tipA) * tipR,
      cy + Math.sin(tipA) * tipR,
    );
    ctx.quadraticCurveTo(
      cx + Math.cos(a + 0.15) * ((baseR + tipR) * 0.5),
      cy + Math.sin(a + 0.15) * ((baseR + tipR) * 0.5),
      cx + Math.cos(a + 0.055) * baseR,
      cy + Math.sin(a + 0.055) * baseR,
    );
    ctx.closePath();
    ctx.fill();

    const dr = tipR + 8 + (i % 3) * 7;
    const da = tipA + 0.06;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(da) * dr, cy + Math.sin(da) * dr, 2.8 + (i % 3) * 1.6, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.globalCompositeOperation = 'destination-out';
  const cutout = ctx.createRadialGradient(cx, cy, 34, cx, cy, 86);
  cutout.addColorStop(0, 'rgba(0, 0, 0, 1)');
  cutout.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = cutout;
  ctx.beginPath();
  ctx.arc(cx, cy, 86, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';

  return finalizeTexture(canvas);
}

function createCyanFloorGlowTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(256, 256);
  const cx = 128;
  const cy = 128;

  const g = ctx.createRadialGradient(cx, cy, 12, cx, cy, 122);
  g.addColorStop(0, 'rgba(240, 249, 255, 0.25)');
  g.addColorStop(0.42, 'rgba(224, 242, 254, 0.9)');
  g.addColorStop(0.62, 'rgba(56, 189, 248, 0.88)');
  g.addColorStop(0.8, 'rgba(2, 132, 199, 0.42)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);

  drawBrushArcOnCtx(ctx, cx, cy, 0.4, 2.2, 68, 88, 12, 'rgba(240, 249, 255, 0.68)', 0.8, 28);
  drawBrushArcOnCtx(ctx, cx, cy, 3.5, 2.2, 70, 90, 11, 'rgba(186, 230, 253, 0.62)', 0.8, 28);

  return finalizeTexture(canvas);
}

function createCyanSlashArcTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(512, 512);
  const cx = 256;
  const cy = 256;

  drawBrushArcOnCtx(ctx, cx, cy, 0.15, 2.35, 148, 174, 34, 'rgba(14, 165, 233, 0.56)', 0.72);
  drawBrushArcOnCtx(ctx, cx, cy, 3.28, 2.35, 148, 174, 34, 'rgba(14, 165, 233, 0.56)', 0.72);

  drawBrushArcOnCtx(ctx, cx, cy, 0.25, 2.2, 152, 176, 18, 'rgba(56, 189, 248, 0.94)', 0.7);
  drawBrushArcOnCtx(ctx, cx, cy, 3.38, 2.2, 152, 176, 18, 'rgba(56, 189, 248, 0.94)', 0.7);

  drawBrushArcOnCtx(ctx, cx, cy, 0.4, 1.95, 155, 178, 8, 'rgba(240, 249, 255, 0.98)', 0.68);
  drawBrushArcOnCtx(ctx, cx, cy, 3.55, 1.95, 155, 178, 8, 'rgba(240, 249, 255, 0.98)', 0.68);

  drawBrushArcOnCtx(ctx, cx, cy, 1.05, 1.9, 126, 148, 12, 'rgba(254, 240, 138, 0.86)', 0.76);
  drawBrushArcOnCtx(ctx, cx, cy, 4.18, 1.9, 126, 148, 12, 'rgba(254, 240, 138, 0.86)', 0.76);
  drawBrushArcOnCtx(ctx, cx, cy, 1.25, 1.55, 128, 148, 5, 'rgba(255, 255, 255, 0.92)', 0.76);
  drawBrushArcOnCtx(ctx, cx, cy, 4.38, 1.55, 128, 148, 5, 'rgba(255, 255, 255, 0.92)', 0.76);

  return finalizeTexture(canvas);
}

function createCyanDarkArcTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(512, 512);
  const cx = 256;
  const cy = 256;

  drawBrushArcOnCtx(ctx, cx, cy, 0.55, 2.55, 144, 184, 34, 'rgba(8, 47, 73, 0.72)', 0.7);
  drawBrushArcOnCtx(ctx, cx, cy, 3.68, 2.5, 146, 188, 34, 'rgba(8, 47, 73, 0.72)', 0.7);

  drawBrushArcOnCtx(ctx, cx, cy, 0.45, 2.65, 140, 180, 24, 'rgba(3, 6, 14, 0.96)', 0.66);
  drawBrushArcOnCtx(ctx, cx, cy, 3.58, 2.6, 142, 184, 24, 'rgba(3, 6, 14, 0.96)', 0.66);
  drawBrushArcOnCtx(ctx, cx, cy, 2.1, 1.25, 168, 206, 12, 'rgba(4, 7, 15, 0.9)', 0.74);
  drawBrushArcOnCtx(ctx, cx, cy, 5.2, 1.25, 168, 206, 12, 'rgba(4, 7, 15, 0.9)', 0.74);

  const drops = [
    [0.25, 198, 4.2],
    [1.8, 206, 3.4],
    [3.35, 202, 4.5],
    [4.95, 210, 3.2],
    [2.65, 214, 2.6],
    [5.8, 212, 2.8],
  ];
  ctx.fillStyle = 'rgba(3, 6, 14, 0.92)';
  for (const [angle, rad, size] of drops) {
    ctx.beginPath();
    ctx.arc(cx + Math.cos(angle) * rad, cy + Math.sin(angle) * rad, size, 0, Math.PI * 2);
    ctx.fill();
  }

  return finalizeTexture(canvas);
}

function getDarkLanceAssets(): DarkLanceSharedAssets {
  if (darkLanceAssets) return darkLanceAssets;

  const ribbonGeo = new THREE.PlaneGeometry(1, 1);
  ribbonGeo.translate(-0.32, 0, 0);
  ribbonGeo.rotateY(-Math.PI / 2);

  const headConeGeo = new THREE.ConeGeometry(0.56, 0.24, 6);
  headConeGeo.rotateX(Math.PI / 2);
  headConeGeo.translate(0, 0, 0.04);

  const tailConeGeo = new THREE.ConeGeometry(0.56, 0.68, 6);
  tailConeGeo.rotateX(-Math.PI / 2);
  tailConeGeo.translate(0, 0, -0.42);

  darkLanceAssets = {
    ribbonGeo,
    headConeGeo,
    tailConeGeo,
    glowMat: new THREE.MeshBasicMaterial({
      map: createDarkLanceGlowTexture(),
      transparent: true,
      opacity: 0.96,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
    coreMat: new THREE.MeshBasicMaterial({
      map: createDarkLanceCoreTexture(),
      transparent: true,
      opacity: 0.98,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    rimMat: new THREE.MeshBasicMaterial({
      map: createDarkLanceRimTexture(),
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
    solidCoreMat: new THREE.MeshBasicMaterial({
      color: 0x05010a,
    }),
  };

  return darkLanceAssets;
}

function getDarkAuraAssets(): DarkAuraSharedAssets {
  if (darkAuraAssets) return darkAuraAssets;

  darkAuraAssets = {
    discGeo: new THREE.PlaneGeometry(1, 1),
    pillarGeo: new THREE.CylinderGeometry(1.12, 1.32, 3.0, 28, 1, true),
    inkVortexTex: createDarkInkVortexTexture(),
    floorGlowTex: createDarkFloorGlowTexture(),
    pillarTex: createDarkPillarTexture(),
    slashBurstTex: createDarkSlashBurstTexture(),
  };

  return darkAuraAssets;
}

function getCyanAuraAssets(): CyanAuraSharedAssets {
  if (cyanAuraAssets) return cyanAuraAssets;

  cyanAuraAssets = {
    discGeo: new THREE.PlaneGeometry(1, 1),
    shardGeos: [createCyanShardGeoA(), createCyanShardGeoB(), createCyanShardGeoC()],
    inkSwirlTex: createCyanInkSwirlTexture(),
    floorGlowTex: createCyanFloorGlowTexture(),
    slashArcTex: createCyanSlashArcTexture(),
    darkArcTex: createCyanDarkArcTexture(),
  };

  return cyanAuraAssets;
}

function buildCyanShatterShards(cAssets: CyanAuraSharedAssets): CyanAuraExtra {
  const shardsGroup = new THREE.Group();
  shardsGroup.userData.sharedAsset = true;
  const shards: CyanShardParticle[] = [];

  const singlePalette = [0x050914, 0x0b1730, 0x0ea5e9, 0x38bdf8, 0xbae6fd, 0xe0f2fe];

  const spawnShard = (
    index: number,
    totalInWave: number,
    wave: 1 | 2,
    heroRimmed: boolean,
  ): void => {
    const geo = cAssets.shardGeos[Math.floor(Math.random() * cAssets.shardGeos.length)];
    const angle =
      (index / totalInWave) * Math.PI * 2 + (Math.random() - 0.5) * (Math.PI / totalInWave) * 1.1;
    const startR = wave === 1 ? 0.34 + Math.random() * 0.42 : 0.42 + Math.random() * 0.5;
    const x = Math.cos(angle) * startR;
    const z = Math.sin(angle) * startR;
    const y = wave === 1 ? 0.32 + Math.random() * 0.85 : 0.48 + Math.random() * 0.88;

    const speed =
      wave === 1
        ? (heroRimmed ? 3.8 : 3.2) + Math.random() * 2.8
        : 3.9 + Math.random() * 3.1;
    const vy = wave === 1 ? 1.6 + Math.random() * 2.6 : 1.9 + Math.random() * 2.8;

    const baseScale = heroRimmed
      ? 0.42 + Math.random() * 0.2
      : wave === 1
        ? 0.24 + Math.random() * 0.24
        : 0.14 + Math.random() * 0.18;

    let obj: THREE.Object3D;
    let coreMat: THREE.MeshBasicMaterial;
    let rimMat: THREE.MeshBasicMaterial | null = null;

    if (heroRimmed) {
      const pair = new THREE.Group();
      pair.userData.sharedAsset = true;

      rimMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const rimMesh = new THREE.Mesh(geo, rimMat);
      rimMesh.scale.set(1.26, 1.22, 1.35);
      rimMesh.renderOrder = 3;
      rimMesh.userData.sharedAsset = true;
      pair.add(rimMesh);

      coreMat = new THREE.MeshBasicMaterial({
        color: 0x050914,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const coreMesh = new THREE.Mesh(geo, coreMat);
      coreMesh.renderOrder = 4;
      coreMesh.userData.sharedAsset = true;
      pair.add(coreMesh);

      obj = pair;
    } else {
      const color = singlePalette[Math.floor(Math.random() * singlePalette.length)];
      coreMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, coreMat);
      mesh.renderOrder = color === 0x050914 || color === 0x0b1730 ? 4 : 3;
      mesh.userData.sharedAsset = true;
      obj = mesh;
    }

    obj.position.set(x, y, z);
    obj.rotation.set(
      Math.random() * Math.PI * 2,
      Math.random() * Math.PI * 2,
      Math.random() * Math.PI * 2,
    );
    obj.visible = false;
    shardsGroup.add(obj);

    shards.push({
      obj,
      coreMat,
      rimMat,
      delay: wave === 1 ? Math.random() * 0.06 : 0.12 + Math.random() * 0.1,
      life: wave === 1 ? 0.56 + Math.random() * 0.3 : 0.42 + Math.random() * 0.26,
      x,
      y,
      z,
      vx: Math.cos(angle) * speed,
      vy,
      vz: Math.sin(angle) * speed,
      rx: (Math.random() - 0.5) * 14,
      ry: (Math.random() - 0.5) * 14,
      rz: (Math.random() - 0.5) * 14,
      baseScale,
      peakOpacity: heroRimmed ? 0.96 : 0.92,
    });
  };

  // 1차 폭발: 검은 코어 + 시안 테두리 2중 히어로 파편 6개
  for (let i = 0; i < 6; i += 1) {
    spawnShard(i, 6, 1, true);
  }
  // 1차 폭발: 각진 검은색/시안/아이스 화이트 조각 12개
  for (let i = 0; i < 12; i += 1) {
    spawnShard(i, 12, 1, false);
  }
  // 2차 잔여 폭발: 더 작고 빠르게 튀는 파편 10개
  for (let i = 0; i < 10; i += 1) {
    spawnShard(i, 10, 2, false);
  }

  return { shardsGroup, shards };
}

function computeExAuraTotalDuration(def: UnitDef, effectiveFireDelay: number): number {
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
  return effectiveFireDelay + burstDuration + 0.35;
}

function clearExAura(visual: UnitVisual): void {
  const aura = visual.exAura;
  if (!aura) return;

  const extra = cyanAuraExtrasMap.get(aura.group);
  if (extra) {
    for (const shard of extra.shards) {
      shard.coreMat.dispose();
      shard.rimMat?.dispose();
    }
    cyanAuraExtrasMap.delete(aura.group);
  }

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

  if (kind === 'dark_cyan') {
    const cAssets = getCyanAuraAssets();
    const group = new THREE.Group();
    group.userData.sharedAsset = true;

    // 1. 발밑 칠흑색 먹물·연기 소용돌이 (NormalBlending)
    const inkMat = new THREE.MeshBasicMaterial({
      map: cAssets.inkSwirlTex,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const inkDisc = new THREE.Mesh(cAssets.discGeo, inkMat);
    inkDisc.rotation.x = -Math.PI / 2;
    inkDisc.position.y = 0.055;
    inkDisc.renderOrder = 1;
    inkDisc.userData.sharedAsset = true;
    group.add(inkDisc);

    // 2. 발밑 아이스 시안 광채 (AdditiveBlending)
    const floorGlowMat = new THREE.MeshBasicMaterial({
      map: cAssets.floorGlowTex,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const floorGlow = new THREE.Mesh(cAssets.discGeo, floorGlowMat);
    floorGlow.rotation.x = -Math.PI / 2;
    floorGlow.position.y = 0.042;
    floorGlow.renderOrder = 0;
    floorGlow.userData.sharedAsset = true;
    group.add(floorGlow);

    // 3. 불꽃 장막 제거 (src/types.ts 호환용 숨김 더미 메쉬)
    const pillarMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const pillar = new THREE.Mesh(cAssets.discGeo, pillarMat);
    pillar.visible = false;
    pillar.userData.sharedAsset = true;
    group.add(pillar);

    // 4. 기울어진 시안-화이트 + 골드-크림 버프 회전 아크 (AdditiveBlending)
    const slashRingMat = new THREE.MeshBasicMaterial({
      map: cAssets.slashArcTex,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const slashRing = new THREE.Mesh(cAssets.discGeo, slashRingMat);
    slashRing.rotation.x = -Math.PI / 2 + 0.24;
    slashRing.position.y = 0.68;
    slashRing.renderOrder = 4;
    slashRing.visible = false;
    slashRing.userData.sharedAsset = true;
    group.add(slashRing);

    // 5. 반대 방향으로 회전하는 기울어진 칠흑색 먹물 발톱 아크 (NormalBlending)
    const darkRingMat = new THREE.MeshBasicMaterial({
      map: cAssets.darkArcTex,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const darkRing = new THREE.Mesh(cAssets.discGeo, darkRingMat);
    darkRing.rotation.x = -Math.PI / 2 - 0.28;
    darkRing.position.y = 0.62;
    darkRing.renderOrder = 3;
    darkRing.visible = false;
    darkRing.userData.sharedAsset = true;
    group.add(darkRing);

    // 6. 각진 깨진 파편 버스트 (영상 00:07.833 ~ 00:08.500)
    const extra = buildCyanShatterShards(cAssets);
    extra.shardsGroup.visible = !visual.selfHidden;
    group.add(extra.shardsGroup);
    cyanAuraExtrasMap.set(group, extra);

    visual.root.add(group);
    visual.exAura = {
      kind,
      group,
      inkDisc,
      floorGlow,
      pillar,
      slashRing,
      darkRing,
      inkMat,
      floorGlowMat,
      pillarMat,
      slashRingMat,
      darkRingMat,
      elapsed: 0,
      fireDelay: Math.max(0.25, effectiveFireDelay),
      totalDuration: Math.max(1.15, computeExAuraTotalDuration(def, effectiveFireDelay)),
    };
    return;
  }

  const assets = getDarkAuraAssets();
  const group = new THREE.Group();
  group.userData.sharedAsset = true;

  const inkMat = new THREE.MeshBasicMaterial({
    map: assets.inkVortexTex,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const inkDisc = new THREE.Mesh(assets.discGeo, inkMat);
  inkDisc.rotation.x = -Math.PI / 2;
  inkDisc.position.y = 0.055;
  inkDisc.renderOrder = 1;
  inkDisc.userData.sharedAsset = true;
  group.add(inkDisc);

  const floorGlowMat = new THREE.MeshBasicMaterial({
    map: assets.floorGlowTex,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const floorGlow = new THREE.Mesh(assets.discGeo, floorGlowMat);
  floorGlow.rotation.x = -Math.PI / 2;
  floorGlow.position.y = 0.042;
  floorGlow.renderOrder = 0;
  floorGlow.userData.sharedAsset = true;
  group.add(floorGlow);

  const pillarMat = new THREE.MeshBasicMaterial({
    map: assets.pillarTex,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const pillar = new THREE.Mesh(assets.pillarGeo, pillarMat);
  pillar.position.y = 1.48;
  pillar.renderOrder = 2;
  pillar.visible = false;
  pillar.userData.sharedAsset = true;
  group.add(pillar);

  const slashRingMat = new THREE.MeshBasicMaterial({
    map: assets.slashBurstTex,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const slashRing = new THREE.Mesh(assets.discGeo, slashRingMat);
  slashRing.rotation.x = -Math.PI / 2 + 0.14;
  slashRing.position.y = 0.65;
  slashRing.renderOrder = 3;
  slashRing.visible = false;
  slashRing.userData.sharedAsset = true;
  group.add(slashRing);

  const darkRingMat = new THREE.MeshBasicMaterial({
    map: assets.inkVortexTex,
    color: 0x3b0764,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const darkRing = new THREE.Mesh(assets.discGeo, darkRingMat);
  darkRing.rotation.x = -Math.PI / 2 + 0.34;
  darkRing.position.y = 0.72;
  darkRing.renderOrder = 2;
  darkRing.visible = false;
  darkRing.userData.sharedAsset = true;
  group.add(darkRing);

  visual.root.add(group);
  visual.exAura = {
    kind,
    group,
    inkDisc,
    floorGlow,
    pillar,
    slashRing,
    darkRing,
    inkMat,
    floorGlowMat,
    pillarMat,
    slashRingMat,
    darkRingMat,
    elapsed: 0,
    fireDelay: Math.max(0.25, effectiveFireDelay),
    totalDuration: computeExAuraTotalDuration(def, effectiveFireDelay),
  };
}

function updateExAura(visual: UnitVisual, dt: number): void {
  const aura = visual.exAura;
  if (!aura) return;

  aura.elapsed += dt;
  const t = aura.elapsed;
  const fd = aura.fireDelay;
  const total = aura.totalDuration;

  if (t >= total) {
    clearExAura(visual);
    return;
  }

  const hideBodyFx = visual.selfHidden;

  // --- 시로코*테러 EX (dark_cyan) 전용 타이밍: 00:07.500 ~ 00:08.500 ---
  if (aura.kind === 'dark_cyan') {
    const burstDur = Math.min(1.05, Math.max(0.75, total * 0.65));
    const fadeOutStart = Math.max(burstDur * 0.85, total - 0.45);
    const outro =
      t > fadeOutStart ? Math.min(1, (t - fadeOutStart) / Math.max(0.05, total - fadeOutStart)) : 0;

    // 1. 발밑 칠흑색 먹물·연기 소용돌이
    const intro = Math.min(1, t / 0.14);
    const introEase = 1 - (1 - intro) * (1 - intro) * (1 - intro);
    const inkShrink = t > burstDur * 0.72 ? Math.min(1, (t - burstDur * 0.72) / 0.35) : 0;
    const inkScale = (0.85 + introEase * 2.25 - inkShrink * 0.55) * (1 + outro * 0.14);
    aura.inkDisc.scale.setScalar(Math.max(1.2, inkScale));
    aura.inkDisc.rotation.z -= dt * (t < burstDur ? 2.6 : 1.0);
    aura.inkMat.opacity = (t < fadeOutStart ? 0.92 : 0.92 * (1 - outro)) * (0.2 + intro * 0.8);

    // 2. 발밑 아이스 시안 광채
    const glowIntro = Math.min(1, t / 0.09);
    const glowDecay = Math.min(1, Math.max(0, (t - 0.12) / (burstDur * 0.58)));
    const glowScale = 1.55 + glowIntro * 1.95 + glowDecay * 0.4 + Math.sin(t * 10) * 0.08;
    aura.floorGlow.scale.setScalar(glowScale * (1 + outro * 0.08));
    aura.floorGlow.rotation.z += dt * 1.4;
    const baseGlowAlpha = 0.2 + (1 - glowDecay) * 0.76;
    aura.floorGlowMat.opacity = Math.min(1, baseGlowAlpha) * (1 - outro);

    // 3. 불꽃 장막 제거됨
    aura.pillar.visible = false;

    // 4. 기울어진 시안-화이트 + 골드-크림 버프 회전 아크
    const sStart = burstDur * 0.12;
    const sEnd = burstDur * 0.86;
    if (!hideBodyFx && t >= sStart && t <= sEnd) {
      const u = (t - sStart) / Math.max(0.05, sEnd - sStart);
      const ease = 1 - (1 - u) * (1 - u);
      aura.slashRing.visible = true;
      aura.slashRing.rotation.z += dt * 6.4;
      aura.slashRing.scale.setScalar(1.6 + ease * 1.9);
      aura.slashRingMat.opacity = (1 - u) * Math.min(1, u * 5.0) * 0.96;
    } else {
      aura.slashRing.visible = false;
    }

    // 5. 반대 방향으로 휘감는 칠흑색 먹물 발톱 아크
    const dStart = burstDur * 0.08;
    const dEnd = burstDur * 0.92;
    if (!hideBodyFx && t >= dStart && t <= dEnd) {
      const u = (t - dStart) / Math.max(0.05, dEnd - dStart);
      const env = Math.sin(u ** 0.75 * Math.PI);
      aura.darkRing.visible = true;
      aura.darkRing.rotation.z -= dt * 5.2;
      aura.darkRing.scale.setScalar(1.9 + u * 1.7);
      aura.darkRingMat.opacity = env * 0.92;
    } else {
      aura.darkRing.visible = false;
    }

    // 6. 각진 깨진 파편 물리 업데이트
    const extra = cyanAuraExtrasMap.get(aura.group);
    if (extra) {
      extra.shardsGroup.visible = !hideBodyFx;
      if (!hideBodyFx) {
        const linearDrag = Math.exp(-3.4 * dt);
        const spinDrag = Math.exp(-1.9 * dt);
        for (const p of extra.shards) {
          if (t < p.delay) {
            p.obj.visible = false;
            continue;
          }
          const age = t - p.delay;
          if (age >= p.life) {
            p.obj.visible = false;
            continue;
          }

          p.obj.visible = true;
          p.vy -= 5.8 * dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.z += p.vz * dt;
          p.vx *= linearDrag;
          p.vz *= linearDrag;

          if (p.y < 0.08) {
            p.y = 0.08;
            p.vy = Math.abs(p.vy) * 0.32;
            p.vx *= 0.76;
            p.vz *= 0.76;
            p.rx *= 0.78;
            p.ry *= 0.78;
            p.rz *= 0.78;
          }

          p.obj.position.set(p.x, p.y, p.z);
          p.obj.rotation.x += p.rx * dt;
          p.obj.rotation.y += p.ry * dt;
          p.obj.rotation.z += p.rz * dt;
          p.rx *= spinDrag;
          p.ry *= spinDrag;
          p.rz *= spinDrag;

          const u = age / p.life;
          const popScale = age < 0.06 ? 0.4 + (age / 0.06) * 0.6 : 1;
          const shrink = u > 0.65 ? Math.max(0.12, 1 - ((u - 0.65) / 0.35) * 0.88) : 1;
          p.obj.scale.setScalar(p.baseScale * popScale * shrink);

          const fade = u < 0.12 ? u / 0.12 : u > 0.58 ? 1 - (u - 0.58) / 0.42 : 1;
          const alpha = Math.max(0, fade * p.peakOpacity);
          p.coreMat.opacity = alpha;
          if (p.rimMat) {
            p.rimMat.opacity = alpha * 0.94;
          }
        }
      }
    }
    return;
  }

  // --- 히나 EX (dark_magenta) 기존 타이밍 유지 ---
  const intro = Math.min(1, t / 0.2);
  const introEase = 1 - (1 - intro) * (1 - intro) * (1 - intro);
  const fadeOutStart = Math.max(fd, total - 0.35);
  const outro = t > fadeOutStart ? Math.min(1, (t - fadeOutStart) / Math.max(0.05, total - fadeOutStart)) : 0;
  const inkScale = (0.7 + introEase * 3.45) * (1 + outro * 0.28);
  aura.inkDisc.scale.setScalar(inkScale);
  aura.inkDisc.rotation.z -= dt * (t < fd ? 2.75 : 1.95);
  aura.inkMat.opacity = (t < fadeOutStart ? 0.96 : 0.96 * (1 - outro)) * (intro * 0.9 + 0.1);

  const glowScale = 3.9 + Math.sin(t * 9) * 0.18 + (t < fd ? 0.55 : 0);
  aura.floorGlow.scale.setScalar(glowScale * (1 + outro * 0.15));
  let glowAlpha = 0.34 + Math.sin(t * 11) * 0.06;
  if (t < fd) {
    const burst = Math.sin(Math.min(1, Math.max(0, (t - fd * 0.18) / (fd * 0.8))) * Math.PI);
    glowAlpha = Math.max(glowAlpha, 0.25 + burst * 0.72);
  }
  aura.floorGlowMat.opacity = glowAlpha * (1 - outro);

  const pStart = fd * 0.32;
  const pEnd = fd * 1.06;
  if (!hideBodyFx && t >= pStart && t <= pEnd) {
    const u = (t - pStart) / (pEnd - pStart);
    const env = Math.sin(u * Math.PI);
    aura.pillar.visible = true;
    aura.pillar.rotation.y += dt * 3.2;
    const widthScale = 0.78 + Math.sin(u * Math.PI * 0.9) * 0.36;
    const heightScale = 0.45 + env * 0.9;
    aura.pillar.scale.set(widthScale, heightScale, widthScale);
    aura.pillar.position.y = 1.48 * heightScale;
    aura.pillarMat.opacity = env * 0.92;
  } else {
    aura.pillar.visible = false;
  }

  const sStart = fd * 0.3;
  const sEnd = fd * 0.84;
  if (!hideBodyFx && t >= sStart && t <= sEnd) {
    const u = (t - sStart) / (sEnd - sStart);
    const ease = 1 - (1 - u) * (1 - u);
    aura.slashRing.visible = true;
    aura.slashRing.rotation.z += dt * 5.4;
    aura.slashRing.scale.setScalar(1.4 + ease * 3.3);
    aura.slashRingMat.opacity = (1 - u) * Math.min(1, u * 4.5) * 0.96;
  } else {
    aura.slashRing.visible = false;
  }

  const dStart = fd * 0.38;
  const dEnd = fd * 1.1;
  if (!hideBodyFx && t >= dStart && t <= dEnd) {
    const u = (t - dStart) / (dEnd - dStart);
    const env = Math.sin(u * Math.PI);
    aura.darkRing.visible = true;
    aura.darkRing.rotation.z -= dt * 4.6;
    aura.darkRing.scale.setScalar(2.6 + env * 1.65);
    aura.darkRingMat.opacity = env * 0.86;
  } else {
    aura.darkRing.visible = false;
  }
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
    if (node.name && /fire|muzzle/i.test(node.name) && !(node instanceof THREE.Mesh)) {
      if (!muzzleNodes.has(node.name)) {
        muzzleNodes.set(node.name, node);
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
    if (visual.exAura) {
      visual.exAura.pillar.visible = false;
      visual.exAura.slashRing.visible = false;
      visual.exAura.darkRing.visible = false;
      const extra = cyanAuraExtrasMap.get(visual.exAura.group);
      if (extra) {
        extra.shardsGroup.visible = false;
      }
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
  _cameraQuaternion: THREE.Quaternion,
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

  updateExAura(visual, dt);

  const isStunned = unit.stunTimer > 0;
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

function createDarkLanceVisual(radius: number, length: number): THREE.Group {
  const assets = getDarkLanceAssets();
  const group = new THREE.Group();
  group.userData.growIn = true;
  group.scale.z = 0.22;

  const angles: readonly number[] = [0, Math.PI / 3, -Math.PI / 3];
  const glowWidth = radius * 5.8;
  const coreWidth = radius * 2.5;
  const rimWidth = radius * 2.8;

  for (const rotZ of angles) {
    const glow = new THREE.Mesh(assets.ribbonGeo, assets.glowMat);
    glow.scale.set(glowWidth, glowWidth, length);
    glow.rotation.z = rotZ;
    glow.renderOrder = 1;
    glow.userData.sharedAsset = true;
    group.add(glow);

    const core = new THREE.Mesh(assets.ribbonGeo, assets.coreMat);
    core.scale.set(coreWidth, coreWidth, length);
    core.rotation.z = rotZ;
    core.renderOrder = 2;
    core.userData.sharedAsset = true;
    group.add(core);

    const rim = new THREE.Mesh(assets.ribbonGeo, assets.rimMat);
    rim.scale.set(rimWidth, rimWidth, length);
    rim.rotation.z = rotZ;
    rim.renderOrder = 3;
    rim.userData.sharedAsset = true;
    group.add(rim);
  }

  const head = new THREE.Mesh(assets.headConeGeo, assets.solidCoreMat);
  head.scale.set(radius, radius, length);
  head.renderOrder = 2;
  head.userData.sharedAsset = true;
  group.add(head);

  const tail = new THREE.Mesh(assets.tailConeGeo, assets.solidCoreMat);
  tail.scale.set(radius, radius, length);
  tail.renderOrder = 2;
  tail.userData.sharedAsset = true;
  group.add(tail);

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