import * as THREE from 'three';
import type { RuntimeUnit, UnitDef, UnitVisual } from '../types';
import {
  computeExAuraTotalDuration,
  computeExShotTimes,
  createSharedDummyMesh,
  finalizeTexture,
  getCoreFlashTexture,
  getSharedDiscGeo,
  makeCanvas2D,
  tmpInvParentQuat,
  tmpLocalMuzzle,
  tmpParentQuat,
  tmpWorldPos,
  type ExAuraInstance,
  type ExFxHandler,
  type MuzzleSparkParticle,
} from './shared';

// 양 발 옆 세로 반매립 크리스마스트리 불꽃 조절용 상수
const WING_ORIGIN_Z = 0.28; // 발끝 앞쪽 시작점 (+z)
const SIDE_OFFSET_X = 0.24; // 좌우 발 옆 벌어짐 간격
const SPREAD_YAW = 0.28; // 뒤(-z)로 갈수록 좌우로 퍼지는 각도 (~16°)
const CANT_ROLL = 0.26; // 쿼터뷰에서 두께가 보이도록 바깥쪽으로 기울이는 각도 (~15°)
const WING_LENGTH = 2.68; // 발끝에서 뒤(-z)로 뻗는 길이
const WING_ABOVE_HEIGHT = 1.48; // 바닥 위로 솟는 최대 높이
const WING_BELOW_DEPTH = 0.36; // 바닥 아래(y < 0)로 파묻어 틈을 막는 깊이
const FLOOR_SHARD_COUNT = 12;

// 절단 타원 원뿔 회오리 2가닥 조절용 상수 (발바닥 중심 반매립)
const CONE_ORIGIN_Z = 0.14; // 앞단 절단면 시작점 (네루 몸통 부근)
const CONE_CENTER_Y = 0.04; // 발바닥 높이 중심 (하단 절반은 바닥 아래로 매립)
const CONE_TILT_X = 0.06; // 뒤쪽(-z)으로 갈수록 살짝 들리는 각도
const CONE_LENGTH = 2.62; // 원뿔 길이
const CONE_R_START = 0.84; // 앞단 반지름 (높이 기준)
const CONE_R_END = 1.76; // 뒷단 반지름 (높이 기준)
const CONE_ELLIPSE_X = 0.62; // 좌우(X) 폭 비율 (1 = 원, 작을수록 좌우가 좁은 타원)
const CONE_MAIN_TURNS = 1.25; // 메인 1가닥 감김 수
const CONE_SUB_TURNS = 1.32; // 보조 1가닥 감김 수
const CONE_MAIN_SPIN = -13.2; // 음수 회전으로 앞->뒤 스크류 흐름
const CONE_SUB_SPIN = -10.4;

const TAIL_SECONDS = 0.36;

const TEX_W = 512;
const TEX_H = 512;
const WING_TOTAL_HEIGHT = WING_ABOVE_HEIGHT + WING_BELOW_DEPTH;
// 캔버스에서 지면(y = 0)이 위치할 세로 픽셀 좌표 (flipY 기준 하단 -> 상단)
const GROUND_Y_PX = Math.round(TEX_H * (1 - WING_BELOW_DEPTH / WING_TOTAL_HEIGHT)); // 412

interface NeruExSharedAssets {
  discGeo: THREE.PlaneGeometry;
  flameGeo: THREE.PlaneGeometry;
  sparkGeo: THREE.PlaneGeometry;
  wingGeo: THREE.PlaneGeometry;
  shardGeo: THREE.PlaneGeometry;
  coneMainGeo: THREE.BufferGeometry;
  coneSubGeo: THREE.BufferGeometry;
  floorWashTex: THREE.CanvasTexture;
  smgFlameTex: THREE.CanvasTexture;
  wingOuterTexA: THREE.CanvasTexture;
  wingOuterTexB: THREE.CanvasTexture;
  wingInnerTex: THREE.CanvasTexture;
  wingCoreTex: THREE.CanvasTexture;
  shardTex: THREE.CanvasTexture;
  coneMainInnerTex: THREE.CanvasTexture;
  coneMainOuterTex: THREE.CanvasTexture;
  coneSubInnerTex: THREE.CanvasTexture;
  coneSubOuterTex: THREE.CanvasTexture;
}

interface TreeWingInstance {
  side: -1 | 1;
  pivot: THREE.Group;
  outerMesh: THREE.Mesh;
  outerMat: THREE.MeshBasicMaterial;
  innerMesh: THREE.Mesh;
  innerMat: THREE.MeshBasicMaterial;
  coreMesh: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
}

interface FloorFlameShard {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  age: number;
  life: number;
  startX: number;
  startZ: number;
  yaw: number;
  speed: number;
  width: number;
  length: number;
  baseY: number;
}

interface NeruMuzzleRig {
  group: THREE.Group;
  flameGroup: THREE.Group;
  flameMat: THREE.MeshBasicMaterial;
  coreMesh: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  sparkMat: THREE.MeshBasicMaterial;
  sparks: MuzzleSparkParticle[];
  age: number;
  active: boolean;
  scale: number;
}

interface NeruExExtra {
  fxGroup: THREE.Group;
  wings: readonly [TreeWingInstance, TreeWingInstance];
  conePivot: THREE.Group;
  coneMainInner: THREE.Mesh;
  coneMainInnerMat: THREE.MeshBasicMaterial;
  coneMainOuter: THREE.Mesh;
  coneMainOuterMat: THREE.MeshBasicMaterial;
  coneSubInner: THREE.Mesh;
  coneSubInnerMat: THREE.MeshBasicMaterial;
  coneSubOuter: THREE.Mesh;
  coneSubOuterMat: THREE.MeshBasicMaterial;
  shards: FloorFlameShard[];
  shardsSeeded: boolean;
  rigs: readonly [NeruMuzzleRig, NeruMuzzleRig];
  shotTimes: number[];
  nextShotIdx: number;
  shotKick: number;
}

interface NeruNormalMuzzleState {
  instances: {
    rig: NeruMuzzleRig;
    delay: number;
    elapsed: number;
    fired: boolean;
    side: number;
  }[];
  nextSide: number;
}

type Pt2 = readonly [number, number];

interface SideTreeOptions {
  scaleX: number;
  scaleY: number;
  tipShift?: number;
  tierBias?: number;
}

let neruExAssets: NeruExSharedAssets | null = null;
const neruExExtrasMap = new WeakMap<THREE.Group, NeruExExtra>();
const neruNormalMuzzleMap = new WeakMap<UnitVisual, NeruNormalMuzzleState>();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * 앞쪽 절단면(u=0, z=0, rStart) -> 뒤쪽 넓은 입구(u=1, z=-length, rEnd)로 벌어지는 열린 원뿔 껍질.
 * 삼각형 감기 방향(a,b,d / b,c,d) 법선이 원뿔 축 안쪽을 향하므로:
 * - THREE.FrontSide = 안쪽 면 (주황색)
 * - THREE.BackSide  = 바깥쪽 면 (갈색)
 */
function createNeruConeShellGeometry(
  length: number,
  rStart: number,
  rEnd: number,
  flarePower: number,
  radialSegments = 48,
  heightSegments = 16,
): THREE.BufferGeometry {
  const rowStride = radialSegments + 1;
  const vertCount = (heightSegments + 1) * rowStride;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  for (let iy = 0; iy <= heightSegments; iy += 1) {
    const u = iy / heightSegments;
    const z = -length * u;
    const r = rStart + (rEnd - rStart) * u ** flarePower;

    for (let ix = 0; ix <= radialSegments; ix += 1) {
      const idx = iy * rowStride + ix;
      const frac = ix / radialSegments;
      const theta = frac * Math.PI * 2;
      positions[idx * 3] = Math.cos(theta) * r;
      positions[idx * 3 + 1] = Math.sin(theta) * r;
      positions[idx * 3 + 2] = z;

      uvs[idx * 2] = frac;
      uvs[idx * 2 + 1] = u;
    }
  }

  for (let iy = 0; iy < heightSegments; iy += 1) {
    for (let ix = 0; ix < radialSegments; ix += 1) {
      const a = iy * rowStride + ix;
      const b = a + 1;
      const c = (iy + 1) * rowStride + ix + 1;
      const d = (iy + 1) * rowStride + ix;
      indices.push(a, b, d, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * 좌우 경계를 감싸는 단일 나선 리본 밴드를 캔버스에 그린다.
 * 배경 채움 없이 선만 긋기 때문에 불투명도를 높게 유지해도 밀도가 낮다.
 * (flipY 기준: y=H가 앞쪽 z=0, y=0이 뒤쪽 z=-length)
 */
function drawWrappedHelixBand(
  ctx: CanvasRenderingContext2D,
  width: number,
  xBase: number,
  yBottom: number,
  yTop: number,
  turns: number,
  maxHalfH: number,
  yOffset: number,
  wobbleAmp: number,
  taperPower: number,
  fill: string | CanvasGradient,
  steps = 72,
): void {
  const dx = turns * width;
  const wrapCount = Math.ceil(turns) + 1;

  ctx.fillStyle = fill;
  for (let k = -wrapCount; k <= 1; k += 1) {
    const xShift = k * width;
    const upper: [number, number][] = [];
    const lower: [number, number][] = [];

    for (let i = 0; i <= steps; i += 1) {
      const s = i / steps;
      const x = xBase + xShift + dx * s + Math.sin(s * Math.PI * 2) * wobbleAmp;
      const yCenter = yBottom + (yTop - yBottom) * s + yOffset * Math.sin(s * Math.PI);
      const h = Math.sin(s ** 0.72 * Math.PI) ** taperPower * maxHalfH;
      upper.push([x, yCenter - h]);
      lower.push([x, yCenter + h]);
    }

    ctx.beginPath();
    ctx.moveTo(upper[0][0], upper[0][1]);
    for (let i = 1; i < upper.length; i += 1) ctx.lineTo(upper[i][0], upper[i][1]);
    for (let i = lower.length - 1; i >= 0; i -= 1) ctx.lineTo(lower[i][0], lower[i][1]);
    ctx.closePath();
    ctx.fill();
  }
}

function drawWrappedHelixSpark(
  ctx: CanvasRenderingContext2D,
  width: number,
  xCenter: number,
  yCenter: number,
  rx: number,
  ry: number,
  fill: string,
): void {
  ctx.fillStyle = fill;
  for (const offset of [-width, 0, width]) {
    const cx = xCenter + offset;
    ctx.beginPath();
    ctx.moveTo(cx - rx, yCenter);
    ctx.lineTo(cx, yCenter - ry);
    ctx.lineTo(cx + rx, yCenter);
    ctx.lineTo(cx, yCenter + ry);
    ctx.closePath();
    ctx.fill();
  }
}

/**
 * 메인 회오리 1가닥 텍스처.
 * 안쪽(isOuter=false): 선명한 주황/황금/백황.
 * 바깥쪽(isOuter=true): 동일한 실루엣의 따뜻한 짙은 갈색~밤색.
 */
function createNeruConeMainTexture(isOuter: boolean): THREE.CanvasTexture {
  const W = 1024;
  const H = 512;
  const { canvas, ctx } = makeCanvas2D(W, H);
  const yBot = H - 24;
  const yTop = 24;

  const edgeGrad = ctx.createLinearGradient(0, yBot, 0, yTop);
  const bodyGrad = ctx.createLinearGradient(0, yBot, 0, yTop);
  const midGrad = ctx.createLinearGradient(0, yBot, 0, yTop);
  let highlightColor: string;
  let trailColor: string;
  let sparkColors: readonly [string, string, string];

  if (isOuter) {
    edgeGrad.addColorStop(0, 'rgba(84, 38, 15, 0.94)');
    edgeGrad.addColorStop(0.55, 'rgba(68, 30, 12, 0.96)');
    edgeGrad.addColorStop(1, 'rgba(58, 25, 10, 0.9)');

    bodyGrad.addColorStop(0, 'rgba(136, 66, 26, 0.98)');
    bodyGrad.addColorStop(0.32, 'rgba(118, 56, 22, 0.98)');
    bodyGrad.addColorStop(0.78, 'rgba(92, 42, 16, 0.96)');
    bodyGrad.addColorStop(1, 'rgba(82, 36, 14, 0.92)');

    midGrad.addColorStop(0, 'rgba(162, 84, 34, 0.97)');
    midGrad.addColorStop(0.45, 'rgba(144, 72, 28, 0.96)');
    midGrad.addColorStop(0.85, 'rgba(116, 54, 21, 0.94)');
    midGrad.addColorStop(1, 'rgba(96, 44, 17, 0.9)');

    highlightColor = 'rgba(176, 98, 42, 0.9)';
    trailColor = 'rgba(88, 38, 15, 0.9)';
    sparkColors = [
      'rgba(156, 80, 32, 0.94)',
      'rgba(112, 50, 20, 0.94)',
      'rgba(168, 92, 38, 0.92)',
    ];
  } else {
    edgeGrad.addColorStop(0, 'rgba(194, 65, 12, 0.92)');
    edgeGrad.addColorStop(0.55, 'rgba(154, 52, 18, 0.94)');
    edgeGrad.addColorStop(1, 'rgba(124, 45, 18, 0.88)');

    bodyGrad.addColorStop(0, 'rgba(253, 224, 71, 0.98)');
    bodyGrad.addColorStop(0.32, 'rgba(249, 115, 22, 0.98)');
    bodyGrad.addColorStop(0.78, 'rgba(234, 88, 12, 0.96)');
    bodyGrad.addColorStop(1, 'rgba(234, 88, 12, 0.9)');

    midGrad.addColorStop(0, 'rgba(255, 251, 235, 0.99)');
    midGrad.addColorStop(0.45, 'rgba(254, 240, 138, 0.98)');
    midGrad.addColorStop(0.85, 'rgba(251, 191, 36, 0.95)');
    midGrad.addColorStop(1, 'rgba(249, 115, 22, 0.9)');

    highlightColor = 'rgba(255, 253, 240, 0.98)';
    trailColor = 'rgba(194, 65, 12, 0.9)';
    sparkColors = [
      'rgba(253, 224, 71, 0.95)',
      'rgba(249, 115, 22, 0.95)',
      'rgba(255, 251, 235, 0.95)',
    ];
  }

  drawWrappedHelixBand(ctx, W, 0, yBot, yTop, CONE_MAIN_TURNS, 24, 4, 16, 0.68, edgeGrad);
  drawWrappedHelixBand(ctx, W, 0, yBot, yTop, CONE_MAIN_TURNS, 19, -1, 16, 0.7, bodyGrad);
  drawWrappedHelixBand(ctx, W, 0, yBot, yTop, CONE_MAIN_TURNS, 12, -3, 16, 0.72, midGrad);
  drawWrappedHelixBand(
    ctx,
    W,
    0,
    yBot - 8,
    yTop + 18,
    CONE_MAIN_TURNS * 0.96,
    5.8,
    -4.5,
    15,
    0.78,
    highlightColor,
  );
  drawWrappedHelixBand(
    ctx,
    W,
    54,
    yBot - 48,
    yTop + 34,
    CONE_MAIN_TURNS * 0.88,
    4.5,
    24,
    18,
    0.84,
    trailColor,
  );

  drawWrappedHelixSpark(ctx, W, (0.72 * W) % W, 198, 22, 5.5, sparkColors[0]);
  drawWrappedHelixSpark(ctx, W, (0.98 * W) % W, 118, 28, 6.2, sparkColors[1]);
  drawWrappedHelixSpark(ctx, W, (1.16 * W) % W, 62, 18, 4.5, sparkColors[2]);

  const tex = finalizeTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * 보조 회오리 1가닥 텍스처.
 * 안쪽(isOuter=false): 경쾌한 주황/황금/백황.
 * 바깥쪽(isOuter=true): 동일한 실루엣의 따뜻한 갈색~밤색.
 */
function createNeruConeSubTexture(isOuter: boolean): THREE.CanvasTexture {
  const W = 1024;
  const H = 512;
  const { canvas, ctx } = makeCanvas2D(W, H);
  const yBot = H - 30;
  const yTop = 26;

  const outerGrad = ctx.createLinearGradient(0, yBot, 0, yTop);
  let bodyColor: string;
  let coreColor: string;
  let sparkColors: readonly [string, string];

  if (isOuter) {
    outerGrad.addColorStop(0, 'rgba(104, 48, 19, 0.94)');
    outerGrad.addColorStop(0.55, 'rgba(84, 38, 15, 0.95)');
    outerGrad.addColorStop(1, 'rgba(68, 30, 12, 0.9)');
    bodyColor = 'rgba(138, 68, 26, 0.97)';
    coreColor = 'rgba(170, 92, 38, 0.92)';
    sparkColors = ['rgba(156, 82, 34, 0.92)', 'rgba(116, 54, 21, 0.92)'];
  } else {
    outerGrad.addColorStop(0, 'rgba(249, 115, 22, 0.92)');
    outerGrad.addColorStop(0.55, 'rgba(234, 88, 12, 0.94)');
    outerGrad.addColorStop(1, 'rgba(194, 65, 12, 0.88)');
    bodyColor = 'rgba(253, 224, 71, 0.97)';
    coreColor = 'rgba(255, 253, 240, 0.97)';
    sparkColors = ['rgba(254, 240, 138, 0.94)', 'rgba(251, 146, 60, 0.94)'];
  }

  drawWrappedHelixBand(ctx, W, 0, yBot, yTop, CONE_SUB_TURNS, 15.5, 2, -14, 0.72, outerGrad);
  drawWrappedHelixBand(ctx, W, 0, yBot, yTop, CONE_SUB_TURNS, 10.5, 0, -14, 0.74, bodyColor);
  drawWrappedHelixBand(
    ctx,
    W,
    0,
    yBot - 10,
    yTop + 20,
    CONE_SUB_TURNS * 0.95,
    4.2,
    -1.5,
    -13,
    0.82,
    coreColor,
  );

  drawWrappedHelixSpark(ctx, W, (0.64 * W) % W, 224, 20, 4.5, sparkColors[0]);
  drawWrappedHelixSpark(ctx, W, (1.08 * W) % W, 86, 22, 4.8, sparkColors[1]);

  const tex = finalizeTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * 512x512 캔버스 좌표계:
 * - x: 0(앞쪽 발끝, z=0) -> 512(뒤쪽 넓은 밑단, z=-WING_LENGTH)
 * - y: 0(위쪽 끝, y=+WING_ABOVE_HEIGHT) -> GROUND_Y_PX(지면 y=0) -> 512(매립 구간 y=-WING_BELOW_DEPTH)
 */
function buildSidewaysTreePolygon(opts: SideTreeOptions): Pt2[] {
  const xOrigin = 14;
  const sx = opts.scaleX;
  const sy = opts.scaleY;
  const shift = opts.tipShift ?? 0;
  const bias = opts.tierBias ?? 0;

  const mapPt = (xFromOrigin: number, yFromGround: number): Pt2 => [
    clamp(xOrigin + xFromOrigin * sx, 4, TEX_W - 4),
    clamp(GROUND_Y_PX - yFromGround * sy, 4, TEX_H - 2),
  ];

  return [
    mapPt(0, -56),
    mapPt(10, 18),
    mapPt(122 + bias * 6, 118 + shift),
    mapPt(92, 66),
    mapPt(250 - bias * 8, 224 - shift),
    mapPt(186, 134),
    mapPt(380 + bias * 10, 326 + shift * 0.8),
    mapPt(298, 206),
    mapPt(484, 392 - bias * 6),
    mapPt(396, 268 + shift * 0.6),
    mapPt(488, 232 - shift),
    mapPt(372, 152),
    mapPt(478, 118 + bias * 8),
    mapPt(388, 48 - shift * 0.5),
    mapPt(484, -8),
    mapPt(448, -96),
  ];
}

function drawPolygon(
  ctx: CanvasRenderingContext2D,
  pts: readonly Pt2[],
  fill: string | CanvasGradient,
): void {
  if (pts.length === 0) return;
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) {
    ctx.lineTo(pts[i][0], pts[i][1]);
  }
  ctx.closePath();
  ctx.fill();
}

function drawAngledStreak(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  halfWStart: number,
  halfWEnd: number,
  fill: string,
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const invLen = 1 / Math.max(1e-4, Math.hypot(dx, dy));
  const nx = -dy * invLen;
  const ny = dx * invLen;

  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(x0 + nx * halfWStart, y0 + ny * halfWStart);
  ctx.lineTo(x1 + nx * halfWEnd, y1 + ny * halfWEnd);
  ctx.lineTo(x1 - nx * halfWEnd, y1 - ny * halfWEnd);
  ctx.lineTo(x0 - nx * halfWStart, y0 - ny * halfWStart);
  ctx.closePath();
  ctx.fill();
}

function carveDiagonalSplit(
  ctx: CanvasRenderingContext2D,
  xTip: number,
  yTip: number,
  xRearTop: number,
  yRearTop: number,
  xRearBot: number,
  yRearBot: number,
): void {
  ctx.fillStyle = 'rgba(0, 0, 0, 0.92)';
  ctx.beginPath();
  ctx.moveTo(xTip, yTip);
  ctx.lineTo(xRearTop, yRearTop);
  ctx.lineTo(xRearBot, yRearBot);
  ctx.closePath();
  ctx.fill();
}

function createWingOuterTexture(variant: 0 | 1): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(TEX_W, TEX_H);
  const sign = variant === 0 ? 1 : -1;

  const outerPoly = buildSidewaysTreePolygon({
    scaleX: 1.0,
    scaleY: 1.0,
    tipShift: sign * 10,
    tierBias: sign,
  });

  const outerGrad = ctx.createLinearGradient(12, GROUND_Y_PX, 498, 40);
  outerGrad.addColorStop(0, 'rgba(255, 251, 235, 0.98)');
  outerGrad.addColorStop(0.24, 'rgba(253, 224, 71, 0.96)');
  outerGrad.addColorStop(0.62, 'rgba(249, 115, 22, 0.96)');
  outerGrad.addColorStop(0.9, 'rgba(217, 70, 14, 0.9)');
  outerGrad.addColorStop(1, 'rgba(194, 65, 12, 0)');
  drawPolygon(ctx, outerPoly, outerGrad);

  const midPoly = buildSidewaysTreePolygon({
    scaleX: 0.88,
    scaleY: 0.86,
    tipShift: -sign * 7,
    tierBias: -sign * 0.6,
  });
  const midGrad = ctx.createLinearGradient(14, GROUND_Y_PX, 440, 96);
  midGrad.addColorStop(0, 'rgba(255, 255, 240, 0.98)');
  midGrad.addColorStop(0.36, 'rgba(254, 240, 138, 0.96)');
  midGrad.addColorStop(0.76, 'rgba(251, 191, 36, 0.92)');
  midGrad.addColorStop(1, 'rgba(249, 115, 22, 0)');
  drawPolygon(ctx, midPoly, midGrad);

  if (variant === 0) {
    drawAngledStreak(ctx, 130, GROUND_Y_PX - 12, 480, 44, 16, 4, 'rgba(194, 65, 12, 0.86)');
    drawAngledStreak(ctx, 178, GROUND_Y_PX + 10, 488, 172, 13, 3.5, 'rgba(180, 58, 14, 0.82)');
    drawAngledStreak(ctx, 74, GROUND_Y_PX - 26, 264, 196, 9, 2, 'rgba(234, 88, 12, 0.85)');
  } else {
    drawAngledStreak(ctx, 146, GROUND_Y_PX - 8, 486, 62, 15, 4, 'rgba(180, 58, 14, 0.84)');
    drawAngledStreak(ctx, 206, GROUND_Y_PX + 6, 492, 212, 12, 3, 'rgba(194, 65, 12, 0.82)');
    drawAngledStreak(ctx, 90, GROUND_Y_PX - 32, 314, 158, 8.5, 2, 'rgba(234, 88, 12, 0.84)');
  }

  ctx.globalCompositeOperation = 'destination-out';
  if (variant === 0) {
    carveDiagonalSplit(ctx, 272, 214, 512, 128, 512, 186);
    carveDiagonalSplit(ctx, 318, GROUND_Y_PX - 118, 512, 276, 512, 336);
  } else {
    carveDiagonalSplit(ctx, 256, 228, 512, 148, 512, 204);
    carveDiagonalSplit(ctx, 304, GROUND_Y_PX - 134, 512, 256, 512, 312);
  }
  ctx.globalCompositeOperation = 'source-over';

  ctx.globalCompositeOperation = 'destination-in';
  const fadeX = ctx.createLinearGradient(0, 0, TEX_W, 0);
  fadeX.addColorStop(0, 'rgba(255, 255, 255, 0)');
  fadeX.addColorStop(0.03, 'rgba(255, 255, 255, 1)');
  fadeX.addColorStop(0.84, 'rgba(255, 255, 255, 1)');
  fadeX.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = fadeX;
  ctx.fillRect(0, 0, TEX_W, TEX_H);
  ctx.globalCompositeOperation = 'source-over';

  return finalizeTexture(canvas);
}

function createWingInnerTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(TEX_W, TEX_H);

  const innerPoly = buildSidewaysTreePolygon({
    scaleX: 0.82,
    scaleY: 0.82,
    tipShift: 6,
    tierBias: 0.5,
  });

  const g = ctx.createLinearGradient(12, GROUND_Y_PX, 412, 108);
  g.addColorStop(0, 'rgba(255, 255, 245, 1)');
  g.addColorStop(0.32, 'rgba(254, 240, 138, 0.98)');
  g.addColorStop(0.72, 'rgba(253, 224, 71, 0.92)');
  g.addColorStop(1, 'rgba(251, 191, 36, 0)');
  drawPolygon(ctx, innerPoly, g);

  ctx.globalCompositeOperation = 'destination-out';
  carveDiagonalSplit(ctx, 252, 248, 460, 178, 460, 224);
  carveDiagonalSplit(ctx, 286, GROUND_Y_PX - 92, 460, 294, 460, 342);
  ctx.globalCompositeOperation = 'source-over';

  return finalizeTexture(canvas);
}

function createWingCoreTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(TEX_W, TEX_H);

  const corePoly = buildSidewaysTreePolygon({
    scaleX: 0.54,
    scaleY: 0.62,
    tipShift: -4,
    tierBias: 0,
  });

  const g = ctx.createLinearGradient(12, GROUND_Y_PX, 296, 172);
  g.addColorStop(0, 'rgba(255, 255, 255, 1)');
  g.addColorStop(0.42, 'rgba(255, 251, 232, 0.94)');
  g.addColorStop(0.8, 'rgba(254, 240, 138, 0.52)');
  g.addColorStop(1, 'rgba(253, 224, 71, 0)');
  drawPolygon(ctx, corePoly, g);

  const footGlow = ctx.createRadialGradient(54, GROUND_Y_PX - 18, 6, 64, GROUND_Y_PX - 18, 128);
  footGlow.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
  footGlow.addColorStop(0.45, 'rgba(254, 249, 195, 0.5)');
  footGlow.addColorStop(1, 'rgba(254, 240, 138, 0)');
  ctx.fillStyle = footGlow;
  ctx.fillRect(0, 240, 220, 272);

  return finalizeTexture(canvas);
}

function createFlameShardTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(64, 160);
  const g = ctx.createLinearGradient(32, 152, 32, 8);
  g.addColorStop(0, 'rgba(255, 251, 235, 0.95)');
  g.addColorStop(0.28, 'rgba(253, 224, 71, 0.98)');
  g.addColorStop(0.68, 'rgba(249, 115, 22, 0.92)');
  g.addColorStop(1, 'rgba(234, 88, 12, 0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(32, 150);
  ctx.lineTo(54, 108);
  ctx.lineTo(32, 6);
  ctx.lineTo(10, 108);
  ctx.closePath();
  ctx.fill();
  return finalizeTexture(canvas);
}

function createNeruFloorWashTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(256, 256);
  const g = ctx.createRadialGradient(128, 128, 8, 128, 128, 120);
  g.addColorStop(0, 'rgba(254, 240, 138, 0.44)');
  g.addColorStop(0.4, 'rgba(251, 146, 60, 0.3)');
  g.addColorStop(0.75, 'rgba(234, 88, 12, 0.1)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  return finalizeTexture(canvas);
}

function createSmgFlameConeTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(512, 160);
  const cy = 80;

  const drawLayer = (
    length: number,
    spread: number,
    fill: string | CanvasGradient,
    pts: readonly [number, number, number][],
  ): void => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(10, cy - 8);
    for (const [xf, yf, isValley] of pts) {
      const px = 10 + length * xf;
      const py = cy + spread * yf;
      if (isValley > 0) ctx.lineTo(px, py);
      else ctx.quadraticCurveTo(px * 0.7 + 10 * 0.3, cy + spread * yf * 0.55, px, py);
    }
    ctx.lineTo(10, cy + 8);
    ctx.closePath();
    ctx.fill();
  };

  const outerGrad = ctx.createLinearGradient(10, cy, 496, cy);
  outerGrad.addColorStop(0, 'rgba(255, 247, 204, 0.98)');
  outerGrad.addColorStop(0.26, 'rgba(249, 115, 22, 0.98)');
  outerGrad.addColorStop(0.74, 'rgba(234, 88, 12, 0.9)');
  outerGrad.addColorStop(1, 'rgba(194, 65, 12, 0)');
  drawLayer(488, 76, outerGrad, [
    [0.24, -0.58, 0],
    [0.64, -0.82, 0],
    [0.44, -0.34, 1],
    [0.98, -0.22, 0],
    [0.68, -0.02, 1],
    [1.0, 0.14, 0],
    [0.62, 0.24, 1],
    [0.88, 0.76, 0],
    [0.42, 0.44, 1],
    [0.22, 0.62, 0],
  ]);

  const coreGrad = ctx.createLinearGradient(10, cy, 360, cy);
  coreGrad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  coreGrad.addColorStop(0.4, 'rgba(254, 240, 138, 0.98)');
  coreGrad.addColorStop(0.82, 'rgba(251, 146, 60, 0.72)');
  coreGrad.addColorStop(1, 'rgba(249, 115, 22, 0)');
  drawLayer(348, 48, coreGrad, [
    [0.36, -0.52, 0],
    [0.88, -0.38, 0],
    [0.62, -0.04, 1],
    [1.0, 0.06, 0],
    [0.62, 0.18, 1],
    [0.84, 0.5, 0],
    [0.34, 0.42, 1],
  ]);

  ctx.strokeStyle = 'rgba(254, 249, 195, 0.96)';
  ctx.lineCap = 'round';
  ctx.lineWidth = 3.4;
  ctx.beginPath();
  ctx.moveTo(76, cy - 4);
  ctx.lineTo(502, cy - 15);
  ctx.moveTo(74, cy + 6);
  ctx.lineTo(494, cy + 19);
  ctx.stroke();

  return finalizeTexture(canvas);
}

function getNeruExAssets(): NeruExSharedAssets {
  if (neruExAssets) return neruExAssets;

  const flameGeo = new THREE.PlaneGeometry(1, 1);
  flameGeo.translate(0.5, 0, 0);
  flameGeo.rotateY(-Math.PI / 2);

  const sparkGeo = new THREE.PlaneGeometry(1, 0.048);
  sparkGeo.translate(0.5, 0, 0);
  sparkGeo.rotateY(-Math.PI / 2);

  const wingGeo = new THREE.PlaneGeometry(WING_LENGTH, WING_TOTAL_HEIGHT);
  wingGeo.rotateY(Math.PI / 2);
  wingGeo.translate(0, (WING_ABOVE_HEIGHT - WING_BELOW_DEPTH) / 2, -WING_LENGTH / 2);

  const shardGeo = new THREE.PlaneGeometry(1, 1);
  shardGeo.rotateX(-Math.PI / 2);

  neruExAssets = {
    discGeo: getSharedDiscGeo(),
    flameGeo,
    sparkGeo,
    wingGeo,
    shardGeo,
    coneMainGeo: createNeruConeShellGeometry(CONE_LENGTH, CONE_R_START, CONE_R_END, 0.88),
    coneSubGeo: createNeruConeShellGeometry(
      CONE_LENGTH + 0.18,
      CONE_R_START + 0.08,
      CONE_R_END + 0.14,
      0.86,
    ),
    floorWashTex: createNeruFloorWashTexture(),
    smgFlameTex: createSmgFlameConeTexture(),
    wingOuterTexA: createWingOuterTexture(0),
    wingOuterTexB: createWingOuterTexture(1),
    wingInnerTex: createWingInnerTexture(),
    wingCoreTex: createWingCoreTexture(),
    shardTex: createFlameShardTexture(),
    coneMainInnerTex: createNeruConeMainTexture(false),
    coneMainOuterTex: createNeruConeMainTexture(true),
    coneSubInnerTex: createNeruConeSubTexture(false),
    coneSubOuterTex: createNeruConeSubTexture(true),
  };

  return neruExAssets;
}

function createTreeWing(nAssets: NeruExSharedAssets, side: -1 | 1): TreeWingInstance {
  const pivot = new THREE.Group();
  pivot.position.set(side * SIDE_OFFSET_X, 0, WING_ORIGIN_Z);
  pivot.rotation.order = 'YXZ';
  pivot.rotation.y = -side * SPREAD_YAW;
  pivot.rotation.z = -side * CANT_ROLL;
  pivot.userData.sharedAsset = true;

  const outerMat = new THREE.MeshBasicMaterial({
    map: side === -1 ? nAssets.wingOuterTexA : nAssets.wingOuterTexB,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const outerMesh = new THREE.Mesh(nAssets.wingGeo, outerMat);
  outerMesh.renderOrder = 1;
  outerMesh.visible = false;
  outerMesh.userData.sharedAsset = true;
  pivot.add(outerMesh);

  const innerMat = new THREE.MeshBasicMaterial({
    map: nAssets.wingInnerTex,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const innerMesh = new THREE.Mesh(nAssets.wingGeo, innerMat);
  innerMesh.position.x = side * 0.025;
  innerMesh.renderOrder = 2;
  innerMesh.visible = false;
  innerMesh.userData.sharedAsset = true;
  pivot.add(innerMesh);

  const coreMat = new THREE.MeshBasicMaterial({
    map: nAssets.wingCoreTex,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const coreMesh = new THREE.Mesh(nAssets.wingGeo, coreMat);
  coreMesh.position.x = side * 0.05;
  coreMesh.renderOrder = 3;
  coreMesh.visible = false;
  coreMesh.userData.sharedAsset = true;
  pivot.add(coreMesh);

  return {
    side,
    pivot,
    outerMesh,
    outerMat,
    innerMesh,
    innerMat,
    coreMesh,
    coreMat,
  };
}

export function resolveNeruMuzzleLocalPos(
  visual: UnitVisual,
  sideIndex: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  visual.root.updateMatrixWorld(true);

  const readValidLocal = (node: THREE.Object3D): THREE.Vector3 | null => {
    node.getWorldPosition(tmpWorldPos);
    visual.root.worldToLocal(tmpWorldPos);
    if (
      Number.isFinite(tmpWorldPos.x) &&
      Number.isFinite(tmpWorldPos.y) &&
      Number.isFinite(tmpWorldPos.z) &&
      tmpWorldPos.length() < 2.8 &&
      tmpWorldPos.y > 0.15 &&
      tmpWorldPos.z > 0.05
    ) {
      return tmpWorldPos.clone();
    }
    return null;
  };

  // 1) 등록된 모든 총구 노드 중 좌(min x) / 우(max x) 후보 수집
  let leftPos: THREE.Vector3 | null = null;
  let rightPos: THREE.Vector3 | null = null;
  for (const node of visual.muzzleNodes.values()) {
    const pos = readValidLocal(node);
    if (!pos) continue;
    if (!leftPos || pos.x < leftPos.x) leftPos = pos;
    if (!rightPos || pos.x > rightPos.x) rightPos = pos;
  }

  // 서로 다른 두 총구가 확인되면(좌우 간격 0.08 이상) 양쪽에 정확히 배정
  if (leftPos && rightPos && rightPos.x - leftPos.x >= 0.08) {
    out.copy(sideIndex === 0 ? leftPos : rightPos);
    return out;
  }

  // 2) 총구 노드가 1개뿐이면 X축 반전으로 반대쪽 총구에 대칭 배치
  if (leftPos) {
    out.copy(leftPos);
    const halfSpan = Math.abs(leftPos.x) >= 0.08 ? Math.abs(leftPos.x) : 0.22;
    out.x = sideIndex === 0 ? -halfSpan : halfSpan;
    return out;
  }

  // 3) 총구 노드가 없을 때 기본 좌/우 위치
  out.set(sideIndex === 0 ? -0.22 : 0.22, 0.72, 0.56);
  return out;
}

function createNeruMuzzleRig(nAssets: NeruExSharedAssets, isEx: boolean): NeruMuzzleRig {
  const group = new THREE.Group();
  group.visible = false;
  group.userData.sharedAsset = true;

  const flameGroup = new THREE.Group();
  flameGroup.userData.sharedAsset = true;
  const flameMat = new THREE.MeshBasicMaterial({
    map: nAssets.smgFlameTex,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const angles: readonly number[] = [0, Math.PI / 3, -Math.PI / 3];
  for (const rotZ of angles) {
    const plane = new THREE.Mesh(nAssets.flameGeo, flameMat);
    plane.rotation.z = rotZ;
    plane.renderOrder = 4;
    plane.userData.sharedAsset = true;
    flameGroup.add(plane);
  }
  group.add(flameGroup);

  const coreMat = new THREE.MeshBasicMaterial({
    map: getCoreFlashTexture(),
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const coreMesh = new THREE.Mesh(nAssets.discGeo, coreMat);
  coreMesh.renderOrder = 5;
  coreMesh.userData.sharedAsset = true;
  group.add(coreMesh);

  const sparkMat = new THREE.MeshBasicMaterial({
    color: 0xfde047,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const sparks: MuzzleSparkParticle[] = [];
  const sparkCount = isEx ? 5 : 2;
  for (let i = 0; i < sparkCount; i += 1) {
    const mesh = new THREE.Mesh(nAssets.sparkGeo, sparkMat);
    mesh.renderOrder = 4;
    mesh.userData.sharedAsset = true;
    group.add(mesh);
    const t = i / (sparkCount - 1) - 0.5;
    sparks.push({
      mesh,
      yawOffset: t * (isEx ? 0.34 : 0.24) + (Math.random() - 0.5) * 0.08,
      pitchOffset: (Math.random() - 0.5) * 0.16,
      speed: (isEx ? 12.5 : 6.0) + Math.random() * 3.0,
      startZ: isEx ? 0.28 : 0.16,
      len: (isEx ? 1.15 : 0.42) + Math.random() * (isEx ? 0.48 : 0.2),
    });
  }

  return {
    group,
    flameGroup,
    flameMat,
    coreMesh,
    coreMat,
    sparkMat,
    sparks,
    age: 0,
    active: false,
    scale: 1,
  };
}

function disposeNeruMuzzleRig(rig: NeruMuzzleRig): void {
  rig.flameMat.dispose();
  rig.coreMat.dispose();
  rig.sparkMat.dispose();
}

function updateNeruMuzzleRig(
  rig: NeruMuzzleRig,
  dt: number,
  cameraQuaternion: THREE.Quaternion,
  invParentQuat: THREE.Quaternion,
  isEx: boolean,
): boolean {
  if (!rig.active) {
    rig.group.visible = false;
    return false;
  }

  rig.age += dt;
  const dur = isEx ? 0.14 : 0.11;
  if (rig.age >= dur) {
    rig.active = false;
    rig.group.visible = false;
    return false;
  }

  rig.group.visible = true;
  const u = rig.age / dur;
  const sc = rig.scale;

  const lenBase = isEx ? 2.15 : 0.96;
  const widthBase = isEx ? 0.72 : 0.44;
  rig.flameGroup.scale.set(
    widthBase * sc * (0.85 + (1 - u) * 0.38),
    widthBase * sc * (0.85 + (1 - u) * 0.38),
    lenBase * sc * (0.66 + Math.min(1, u * 2.8) * 0.46),
  );
  rig.flameMat.opacity = u < 0.2 ? 0.98 : Math.max(0, 1 - (u - 0.2) / 0.8);

  const coreDur = isEx ? 0.085 : 0.06;
  if (rig.age <= coreDur) {
    const cu = rig.age / coreDur;
    rig.coreMesh.visible = true;
    rig.coreMesh.quaternion.copy(invParentQuat).multiply(cameraQuaternion);
    rig.coreMesh.rotateZ(cu * 1.1);
    rig.coreMesh.scale.setScalar((isEx ? 0.88 : 0.5) * sc * (0.72 + (1 - cu) * 0.45));
    rig.coreMat.opacity = Math.max(0, 1 - cu * cu);
  } else {
    rig.coreMesh.visible = false;
  }

  rig.sparkMat.opacity = Math.max(0, (1 - u) * 0.95);
  for (const sp of rig.sparks) {
    sp.mesh.visible = true;
    const dist = (sp.startZ + sp.speed * rig.age) * sc;
    sp.mesh.position.set(
      Math.sin(sp.yawOffset) * dist,
      Math.sin(sp.pitchOffset) * dist,
      Math.cos(sp.yawOffset) * Math.cos(sp.pitchOffset) * dist,
    );
    sp.mesh.rotation.set(-sp.pitchOffset, sp.yawOffset, 0);
    sp.mesh.scale.set(1, (isEx ? 1.1 : 0.8) * sc, sp.len * sc * (1 - u * 0.42));
  }

  return true;
}

function respawnFloorShard(shard: FloorFlameShard, index: number, initialProgress = 0): void {
  const side: -1 | 1 = index % 2 === 0 ? -1 : 1;
  shard.startX = side * (SIDE_OFFSET_X + 0.02 + Math.random() * 0.16);
  shard.startZ = WING_ORIGIN_Z - 0.08 - Math.random() * 0.24;
  shard.yaw = side * (0.14 + Math.random() * 0.26);
  shard.speed = 6.2 + Math.random() * 4.4;
  shard.life = 0.16 + Math.random() * 0.14;
  shard.age = shard.life * initialProgress;
  shard.width = 0.14 + Math.random() * 0.14;
  shard.length = 0.36 + Math.random() * 0.36;
  shard.baseY = 0.045 + Math.random() * 0.06;
  shard.active = true;
}

function spawnNeruNormalMuzzleFx(visual: UnitVisual, scale = 0.72, delay = 0): void {
  if (visual.disposed || visual.selfHidden) return;
  const nAssets = getNeruExAssets();
  const rig = createNeruMuzzleRig(nAssets, false);
  rig.scale = scale;
  visual.root.add(rig.group);

  let state = neruNormalMuzzleMap.get(visual);
  if (!state) {
    state = { instances: [], nextSide: 0 };
    neruNormalMuzzleMap.set(visual, state);
  }
  const side = state.nextSide;
  state.nextSide = (state.nextSide + 1) % 2;
  state.instances.push({ rig, delay: Math.max(0, delay), elapsed: 0, fired: false, side });
}

function clearNeruNormalMuzzleFx(visual: UnitVisual): void {
  const state = neruNormalMuzzleMap.get(visual);
  if (!state) return;
  for (const inst of state.instances) {
    visual.root.remove(inst.rig.group);
    disposeNeruMuzzleRig(inst.rig);
  }
  state.instances.length = 0;
  neruNormalMuzzleMap.delete(visual);
}

function updateNeruNormalMuzzleFx(
  visual: UnitVisual,
  dt: number,
  cameraQuaternion: THREE.Quaternion,
): void {
  const state = neruNormalMuzzleMap.get(visual);
  if (!state || state.instances.length === 0) return;

  visual.root.updateMatrixWorld(true);
  visual.root.getWorldQuaternion(tmpParentQuat);
  tmpInvParentQuat.copy(tmpParentQuat).invert();

  for (let i = state.instances.length - 1; i >= 0; i -= 1) {
    const inst = state.instances[i];
    inst.elapsed += dt;

    let stepDt = dt;
    if (!inst.fired) {
      if (inst.elapsed < inst.delay) continue;
      inst.fired = true;
      resolveNeruMuzzleLocalPos(visual, inst.side, tmpLocalMuzzle);
      inst.rig.group.position.copy(tmpLocalMuzzle);
      inst.rig.flameGroup.rotation.z = (Math.random() - 0.5) * 0.6;
      inst.rig.active = true;
      inst.rig.age = 0;
      stepDt = 0;
    }

    const alive = updateNeruMuzzleRig(inst.rig, stepDt, cameraQuaternion, tmpInvParentQuat, false);
    if (!alive) {
      visual.root.remove(inst.rig.group);
      disposeNeruMuzzleRig(inst.rig);
      state.instances.splice(i, 1);
    }
  }
}

export const neruFxHandler: ExFxHandler = {
  tailSeconds: TAIL_SECONDS,

  spawnAura(visual: UnitVisual, def: UnitDef, effectiveFireDelay: number): ExAuraInstance {
    const nAssets = getNeruExAssets();
    const group = new THREE.Group();
    group.userData.sharedAsset = true;

    const dInk = createSharedDummyMesh(group, nAssets.discGeo);
    const dPillar = createSharedDummyMesh(group, nAssets.discGeo);
    const dSlash = createSharedDummyMesh(group, nAssets.discGeo);
    const dDark = createSharedDummyMesh(group, nAssets.discGeo);

    const floorGlowMat = new THREE.MeshBasicMaterial({
      map: nAssets.floorWashTex,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const floorGlow = new THREE.Mesh(nAssets.discGeo, floorGlowMat);
    floorGlow.rotation.x = -Math.PI / 2;
    floorGlow.position.set(0, 0.025, -0.78);
    floorGlow.renderOrder = 0;
    floorGlow.userData.sharedAsset = true;
    group.add(floorGlow);

    const fxGroup = new THREE.Group();
    fxGroup.visible = !visual.selfHidden;
    fxGroup.userData.sharedAsset = true;
    group.add(fxGroup);

    const leftWing = createTreeWing(nAssets, -1);
    const rightWing = createTreeWing(nAssets, 1);
    fxGroup.add(leftWing.pivot);
    fxGroup.add(rightWing.pivot);

    // 발바닥 중심 반매립 절단 타원 원뿔 회오리 피벗
    const conePivot = new THREE.Group();
    conePivot.position.set(0, CONE_CENTER_Y, CONE_ORIGIN_Z);
    conePivot.rotation.x = CONE_TILT_X;
    conePivot.scale.set(CONE_ELLIPSE_X, 1, 1);
    conePivot.userData.sharedAsset = true;
    fxGroup.add(conePivot);

    // 렌더 순서: sub 안쪽(3) -> main 안쪽(3) -> main 바깥쪽(4) -> sub 바깥쪽(4)
    const coneSubInnerMat = new THREE.MeshBasicMaterial({
      map: nAssets.coneSubInnerTex,
      transparent: true,
      opacity: 0,
      side: THREE.FrontSide, // 원뿔 안쪽 (주황)
      depthWrite: false,
    });
    const coneSubInner = new THREE.Mesh(nAssets.coneSubGeo, coneSubInnerMat);
    coneSubInner.rotation.z = 0.4 + Math.PI;
    coneSubInner.renderOrder = 3;
    coneSubInner.visible = false;
    coneSubInner.userData.sharedAsset = true;
    conePivot.add(coneSubInner);

    const coneMainInnerMat = new THREE.MeshBasicMaterial({
      map: nAssets.coneMainInnerTex,
      transparent: true,
      opacity: 0,
      side: THREE.FrontSide, // 원뿔 안쪽 (주황)
      depthWrite: false,
    });
    const coneMainInner = new THREE.Mesh(nAssets.coneMainGeo, coneMainInnerMat);
    coneMainInner.rotation.z = 0.4;
    coneMainInner.renderOrder = 3;
    coneMainInner.visible = false;
    coneMainInner.userData.sharedAsset = true;
    conePivot.add(coneMainInner);

    const coneMainOuterMat = new THREE.MeshBasicMaterial({
      map: nAssets.coneMainOuterTex,
      transparent: true,
      opacity: 0,
      side: THREE.BackSide, // 원뿔 바깥쪽 (갈색)
      depthWrite: false,
    });
    const coneMainOuter = new THREE.Mesh(nAssets.coneMainGeo, coneMainOuterMat);
    coneMainOuter.rotation.z = 0.4;
    coneMainOuter.renderOrder = 4;
    coneMainOuter.visible = false;
    coneMainOuter.userData.sharedAsset = true;
    conePivot.add(coneMainOuter);

    const coneSubOuterMat = new THREE.MeshBasicMaterial({
      map: nAssets.coneSubOuterTex,
      transparent: true,
      opacity: 0,
      side: THREE.BackSide, // 원뿔 바깥쪽 (갈색)
      depthWrite: false,
    });
    const coneSubOuter = new THREE.Mesh(nAssets.coneSubGeo, coneSubOuterMat);
    coneSubOuter.rotation.z = 0.4 + Math.PI;
    coneSubOuter.renderOrder = 4;
    coneSubOuter.visible = false;
    coneSubOuter.userData.sharedAsset = true;
    conePivot.add(coneSubOuter);

    const shards: FloorFlameShard[] = [];
    for (let i = 0; i < FLOOR_SHARD_COUNT; i += 1) {
      const mat = new THREE.MeshBasicMaterial({
        map: nAssets.shardTex,
        color: i % 3 === 0 ? 0xfef08a : i % 3 === 1 ? 0xfbbf24 : 0xf97316,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(nAssets.shardGeo, mat);
      mesh.renderOrder = 3;
      mesh.visible = false;
      mesh.userData.sharedAsset = true;
      fxGroup.add(mesh);
      shards.push({
        mesh,
        mat,
        active: false,
        age: 0,
        life: 0.2,
        startX: 0,
        startZ: 0,
        yaw: 0,
        speed: 7,
        width: 0.16,
        length: 0.4,
        baseY: 0.05,
      });
    }

    const leftRig = createNeruMuzzleRig(nAssets, true);
    const rightRig = createNeruMuzzleRig(nAssets, true);
    fxGroup.add(leftRig.group);
    fxGroup.add(rightRig.group);

    neruExExtrasMap.set(group, {
      fxGroup,
      wings: [leftWing, rightWing],
      conePivot,
      coneMainInner,
      coneMainInnerMat,
      coneMainOuter,
      coneMainOuterMat,
      coneSubInner,
      coneSubInnerMat,
      coneSubOuter,
      coneSubOuterMat,
      shards,
      shardsSeeded: false,
      rigs: [leftRig, rightRig],
      shotTimes: computeExShotTimes(def, effectiveFireDelay),
      nextShotIdx: 0,
      shotKick: 0,
    });

    visual.root.add(group);
    return {
      kind: 'neru_ex',
      group,
      inkDisc: dInk.mesh,
      floorGlow,
      pillar: dPillar.mesh,
      slashRing: dSlash.mesh,
      darkRing: dDark.mesh,
      inkMat: dInk.mat,
      floorGlowMat,
      pillarMat: dPillar.mat,
      slashRingMat: dSlash.mat,
      darkRingMat: dDark.mat,
      elapsed: 0,
      fireDelay: Math.max(0.15, effectiveFireDelay),
      totalDuration: computeExAuraTotalDuration(def, effectiveFireDelay, TAIL_SECONDS),
    };
  },

  updateAura(
    visual: UnitVisual,
    aura: ExAuraInstance,
    dt: number,
    cameraQuaternion: THREE.Quaternion,
  ): void {
    const extra = neruExExtrasMap.get(aura.group);
    if (!extra) return;

    const t = aura.elapsed;
    const fd = aura.fireDelay;
    const hideBodyFx = visual.selfHidden;

    if (hideBodyFx) {
      aura.floorGlow.visible = false;
      extra.fxGroup.visible = false;
      return;
    }

    const lastShotTime =
      extra.shotTimes.length > 0 ? extra.shotTimes[extra.shotTimes.length - 1] : fd;
    const barrageEnd = Math.max(fd + 0.1, lastShotTime);
    const elapsedAfterEnd = Math.max(0, t - barrageEnd);

    const flameActive = t >= fd;
    const intro = flameActive ? Math.min(1, (t - fd) / 0.11) : 0;
    const introEase = 1 - (1 - intro) ** 3;
    const fadeOut = t > barrageEnd ? Math.max(0, 1 - elapsedAfterEnd / 0.22) : 1;

    extra.shotKick = Math.max(0, extra.shotKick - dt * 11.5);
    const kick = extra.shotKick;

    // 1) 바닥 반사광
    if (flameActive && fadeOut > 0.01) {
      aura.floorGlow.visible = true;
      aura.floorGlow.position.set(0, 0.025, -0.78);
      const gw = (1 + kick * 0.12 + Math.sin(t * 24) * 0.05) * (0.65 + introEase * 0.35);
      aura.floorGlow.scale.set(2.45 * gw, 2.75 * gw, 1);
      aura.floorGlowMat.opacity = (0.3 + kick * 0.12) * introEase * fadeOut;
    } else {
      aura.floorGlow.visible = false;
    }

    extra.fxGroup.visible = true;

    // 2) 양 발 옆 세로 반매립 크리스마스트리 불꽃 (2갈래)
    if (flameActive && fadeOut > 0.01) {
      const tailStretch = t > barrageEnd ? 1 + Math.min(0.22, elapsedAfterEnd * 0.9) : 1;
      const tailSquashY = t > barrageEnd ? Math.max(0.74, 1 - elapsedAfterEnd * 0.9) : 1;

      for (const wing of extra.wings) {
        const phaseOffset = wing.side === -1 ? 0 : 1.15;
        const flickA = 0.5 + 0.5 * Math.sin(t * 36 + phaseOffset);
        const flickB = 0.5 + 0.5 * Math.cos(t * 42 + 0.9 + phaseOffset);

        const baseScaleY = (0.48 + introEase * 0.52) * (1 + kick * 0.1) * tailSquashY;
        const baseScaleZ = (0.38 + introEase * 0.62) * (1 + kick * 0.15) * tailStretch;

        wing.pivot.rotation.y = -wing.side * (SPREAD_YAW + flickA * 0.035 + kick * 0.03);
        wing.pivot.rotation.z = -wing.side * (CANT_ROLL + flickB * 0.03);

        wing.outerMesh.visible = true;
        wing.outerMesh.scale.set(
          1,
          baseScaleY * (0.94 + flickA * 0.1),
          baseScaleZ * (0.95 + flickB * 0.09),
        );
        wing.outerMat.opacity = (0.8 + flickA * 0.18) * introEase * fadeOut;

        wing.innerMesh.visible = true;
        wing.innerMesh.scale.set(
          1,
          baseScaleY * (0.93 + flickB * 0.1 + kick * 0.05),
          baseScaleZ * (0.94 + flickA * 0.09 + kick * 0.06),
        );
        wing.innerMat.opacity = (0.84 + flickB * 0.14) * introEase * fadeOut;

        wing.coreMesh.visible = true;
        wing.coreMesh.scale.set(
          1,
          baseScaleY * (0.9 + kick * 0.14 + Math.sin(t * 48 + phaseOffset) * 0.05),
          baseScaleZ * (0.9 + kick * 0.16 + Math.cos(t * 44 + phaseOffset) * 0.05),
        );
        wing.coreMat.opacity = Math.min(
          1,
          (0.76 + kick * 0.22 + flickA * 0.1) * introEase * fadeOut,
        );
      }
    } else {
      for (const wing of extra.wings) {
        wing.outerMesh.visible = false;
        wing.innerMesh.visible = false;
        wing.coreMesh.visible = false;
      }
    }

    // 3) 절단 타원 원뿔 회오리 2가닥 (안쪽: 주황 / 바깥쪽: 갈색)
    const coneFadeOut = t > barrageEnd ? Math.max(0, 1 - elapsedAfterEnd / 0.26) : 1;
    if (flameActive && coneFadeOut > 0.01) {
      const coneSnapIn = Math.min(1, (t - fd) / 0.06);
      const coneTailStretch = t > barrageEnd ? 1 + Math.min(0.24, elapsedAfterEnd * 0.9) : 1;
      const coneSpinMult = t > barrageEnd ? Math.max(0.25, 1 - elapsedAfterEnd * 2.4) : 1;

      const radialScale = (0.78 + introEase * 0.22) * (1 + kick * 0.06);
      const lengthScale = (0.45 + introEase * 0.55) * (1 + kick * 0.08) * coneTailStretch;
      extra.conePivot.scale.set(radialScale * CONE_ELLIPSE_X, radialScale, lengthScale);

      const mainZ = extra.coneMainInner.rotation.z + CONE_MAIN_SPIN * coneSpinMult * dt;
      extra.coneMainInner.visible = true;
      extra.coneMainInner.rotation.z = mainZ;
      extra.coneMainInnerMat.opacity = 0.96 * coneSnapIn * coneFadeOut;

      extra.coneMainOuter.visible = true;
      extra.coneMainOuter.rotation.z = mainZ;
      extra.coneMainOuterMat.opacity = 0.95 * coneSnapIn * coneFadeOut;

      const subZ = extra.coneSubInner.rotation.z + CONE_SUB_SPIN * coneSpinMult * dt;
      extra.coneSubInner.visible = true;
      extra.coneSubInner.rotation.z = subZ;
      extra.coneSubInnerMat.opacity = 0.93 * coneSnapIn * coneFadeOut;

      extra.coneSubOuter.visible = true;
      extra.coneSubOuter.rotation.z = subZ;
      extra.coneSubOuterMat.opacity = 0.92 * coneSnapIn * coneFadeOut;
    } else {
      extra.coneMainInner.visible = false;
      extra.coneMainOuter.visible = false;
      extra.coneSubInner.visible = false;
      extra.coneSubOuter.visible = false;
    }

    // 4) 양 발 옆 바닥을 스치며 뒤로 튀는 불꽃 파편
    if (flameActive && !extra.shardsSeeded) {
      extra.shardsSeeded = true;
      for (let i = 0; i < extra.shards.length; i += 1) {
        respawnFloorShard(extra.shards[i], i, i / extra.shards.length);
      }
    }

    for (let i = 0; i < extra.shards.length; i += 1) {
      const shard = extra.shards[i];
      if (!shard.active) {
        shard.mesh.visible = false;
        continue;
      }

      shard.age += dt;
      if (shard.age >= shard.life) {
        if (flameActive && t <= barrageEnd) {
          respawnFloorShard(shard, i, 0);
        } else {
          shard.active = false;
          shard.mesh.visible = false;
          continue;
        }
      }

      const u = shard.age / shard.life;
      const dist = shard.speed * shard.age;
      shard.mesh.visible = true;
      shard.mesh.position.set(
        shard.startX + Math.sin(shard.yaw) * dist,
        shard.baseY,
        shard.startZ - Math.cos(shard.yaw) * dist,
      );
      shard.mesh.rotation.y = -shard.yaw;
      shard.mesh.scale.set(shard.width * (1 - u * 0.55), 1, shard.length * (0.85 + u * 0.45));
      shard.mat.opacity = Math.min(1, u * 6) * (1 - u) * 0.94;
    }

    // 5) 총구 화염 & 예광 스파크
    visual.root.updateMatrixWorld(true);
    extra.fxGroup.getWorldQuaternion(tmpParentQuat);
    tmpInvParentQuat.copy(tmpParentQuat).invert();

    while (extra.nextShotIdx < extra.shotTimes.length && t >= extra.shotTimes[extra.nextShotIdx]) {
      const side = extra.nextShotIdx % 2;
      const rig = extra.rigs[side];
      resolveNeruMuzzleLocalPos(visual, side, tmpLocalMuzzle);
      rig.group.position.copy(tmpLocalMuzzle);
      rig.active = true;
      rig.age = 0;
      rig.scale =
        extra.nextShotIdx === extra.shotTimes.length - 1 ? 1.32 : 0.92 + Math.random() * 0.34;
      rig.flameGroup.rotation.z = (Math.random() - 0.5) * 0.65;
      extra.shotKick = 1.0;
      extra.nextShotIdx += 1;
    }

    updateNeruMuzzleRig(extra.rigs[0], dt, cameraQuaternion, tmpInvParentQuat, true);
    updateNeruMuzzleRig(extra.rigs[1], dt, cameraQuaternion, tmpInvParentQuat, true);
  },

  clearAuraExtra(group: THREE.Group): void {
    const neruExtra = neruExExtrasMap.get(group);
    if (!neruExtra) return;
    for (const wing of neruExtra.wings) {
      wing.outerMat.dispose();
      wing.innerMat.dispose();
      wing.coreMat.dispose();
    }
    neruExtra.coneMainInnerMat.dispose();
    neruExtra.coneMainOuterMat.dispose();
    neruExtra.coneSubInnerMat.dispose();
    neruExtra.coneSubOuterMat.dispose();
    for (const shard of neruExtra.shards) {
      shard.mat.dispose();
    }
    disposeNeruMuzzleRig(neruExtra.rigs[0]);
    disposeNeruMuzzleRig(neruExtra.rigs[1]);
    neruExExtrasMap.delete(group);
  },

  setHidden(aura: ExAuraInstance, hidden: boolean): void {
    const neruExtra = neruExExtrasMap.get(aura.group);
    if (neruExtra) {
      neruExtra.fxGroup.visible = !hidden;
    }
    if (hidden) {
      aura.floorGlow.visible = false;
    }
  },

  onNormalAttack(visual: UnitVisual, unit: RuntimeUnit): void {
    const delay =
      unit.pendingFire && unit.pendingFire.kind !== 'ex'
        ? Math.max(0, unit.pendingFire.timer)
        : 0;
    spawnNeruNormalMuzzleFx(visual, 0.72, delay);
  },

  onStun(visual: UnitVisual): void {
    const neruState = neruNormalMuzzleMap.get(visual);
    if (!neruState) return;
    for (let i = neruState.instances.length - 1; i >= 0; i -= 1) {
      if (!neruState.instances[i].fired) {
        visual.root.remove(neruState.instances[i].rig.group);
        disposeNeruMuzzleRig(neruState.instances[i].rig);
        neruState.instances.splice(i, 1);
      }
    }
  },

  updateNormalFx: updateNeruNormalMuzzleFx,
  clearNormalFx: clearNeruNormalMuzzleFx,
};