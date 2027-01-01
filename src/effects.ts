import * as THREE from 'three';
import type { ImpactEffectKind } from './weaponProfiles';

interface EffectItem {
  object: THREE.Object3D;
  age: number;
  duration: number;
  materials: THREE.Material[];
  update: (progress: number, dt: number) => void;
}

const MAX_ACTIVE_EFFECTS = 260;

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function makeCanvas(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for effect texture');
  }
  return { canvas, ctx };
}

function configureTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createDarkStarTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(256, 256);
  const cx = 128;
  const cy = 128;

  // 외곽 마젠타 글로우
  const glow = ctx.createRadialGradient(cx, cy, 4, cx, cy, 118);
  glow.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
  glow.addColorStop(0.14, 'rgba(245, 208, 254, 0.9)');
  glow.addColorStop(0.32, 'rgba(217, 70, 239, 0.55)');
  glow.addColorStop(0.65, 'rgba(147, 51, 234, 0.14)');
  glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 256, 256);

  const drawRay = (angle: number, len: number, width: number, color: string): void => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(len, 0);
    ctx.quadraticCurveTo(len * 0.18, width * 0.55, 0, width);
    ctx.quadraticCurveTo(-len * 0.18, width * 0.55, -len, 0);
    ctx.quadraticCurveTo(-len * 0.18, -width * 0.55, 0, -width);
    ctx.quadraticCurveTo(len * 0.18, -width * 0.55, len, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  // 메인 십자 (마젠타 외곽 → 흰색 코어)
  drawRay(0, 122, 16, 'rgba(232, 121, 249, 0.85)');
  drawRay(Math.PI / 2, 122, 16, 'rgba(232, 121, 249, 0.85)');
  drawRay(Math.PI / 4, 74, 9, 'rgba(217, 70, 239, 0.72)');
  drawRay(-Math.PI / 4, 74, 9, 'rgba(217, 70, 239, 0.72)');

  drawRay(0, 102, 7.5, 'rgba(255, 255, 255, 0.96)');
  drawRay(Math.PI / 2, 102, 7.5, 'rgba(255, 255, 255, 0.96)');
  drawRay(Math.PI / 4, 52, 4, 'rgba(253, 244, 255, 0.9)');
  drawRay(-Math.PI / 4, 52, 4, 'rgba(253, 244, 255, 0.9)');

  return configureTexture(canvas);
}

function createDarkSlashRingTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(256, 256);
  const cx = 128;
  const cy = 128;

  const halo = ctx.createRadialGradient(cx, cy, 70, cx, cy, 122);
  halo.addColorStop(0, 'rgba(0, 0, 0, 0)');
  halo.addColorStop(0.38, 'rgba(192, 38, 211, 0.25)');
  halo.addColorStop(0.56, 'rgba(240, 171, 252, 0.9)');
  halo.addColorStop(0.68, 'rgba(255, 255, 255, 0.95)');
  halo.addColorStop(0.8, 'rgba(217, 70, 239, 0.55)');
  halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, 122, 0, Math.PI * 2);
  ctx.fill();

  // 날카롭게 끊기는 충격파 아크 강조
  ctx.lineCap = 'round';
  const arcs: readonly [number, number, number][] = [
    [0.15, 1.85, 8],
    [2.35, 3.85, 6],
    [4.35, 5.95, 9],
  ];
  for (const [start, end, w] of arcs) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.arc(cx, cy, 98, start, end);
    ctx.stroke();
  }

  return configureTexture(canvas);
}

function createDarkMuzzleKickTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(256, 128);
  const cy = 64;

  // 보라빛 먹물 번짐 외곽
  ctx.fillStyle = 'rgba(76, 29, 149, 0.72)';
  ctx.beginPath();
  ctx.moveTo(0, cy - 18);
  ctx.quadraticCurveTo(95, cy - 26, 252, cy);
  ctx.quadraticCurveTo(95, cy + 26, 0, cy + 18);
  ctx.closePath();
  ctx.fill();

  // 중앙 검은 가시 + 양쪽 작은 가시
  ctx.fillStyle = 'rgba(5, 1, 10, 0.98)';
  ctx.beginPath();
  ctx.moveTo(0, cy - 12);
  ctx.quadraticCurveTo(105, cy - 15, 246, cy);
  ctx.quadraticCurveTo(105, cy + 15, 0, cy + 12);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(12, cy - 10);
  ctx.quadraticCurveTo(85, cy - 42, 162, cy - 52);
  ctx.quadraticCurveTo(100, cy - 22, 26, cy - 2);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(12, cy + 10);
  ctx.quadraticCurveTo(85, cy + 42, 162, cy + 52);
  ctx.quadraticCurveTo(100, cy + 22, 26, cy + 2);
  ctx.closePath();
  ctx.fill();

  return configureTexture(canvas);
}

function createMgMuzzleConeTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(256, 128);
  const cy = 64;

  // 바깥쪽 진한 주황 화염 콘 + 총구 옆 짧은 날개
  ctx.fillStyle = 'rgba(234, 88, 12, 0.92)';
  ctx.beginPath();
  ctx.moveTo(0, cy - 36);
  ctx.quadraticCurveTo(86, cy - 26, 250, cy);
  ctx.quadraticCurveTo(86, cy + 26, 0, cy + 36);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(4, cy - 12);
  ctx.lineTo(54, cy - 58);
  ctx.lineTo(42, cy - 14);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(4, cy + 12);
  ctx.lineTo(54, cy + 58);
  ctx.lineTo(42, cy + 14);
  ctx.closePath();
  ctx.fill();

  // 중간 노랑 화염
  ctx.fillStyle = 'rgba(250, 204, 21, 0.96)';
  ctx.beginPath();
  ctx.moveTo(0, cy - 22);
  ctx.quadraticCurveTo(80, cy - 16, 224, cy);
  ctx.quadraticCurveTo(80, cy + 16, 0, cy + 22);
  ctx.closePath();
  ctx.fill();

  // 총구 중심 흰빛 코어
  ctx.fillStyle = 'rgba(255, 255, 240, 0.98)';
  ctx.beginPath();
  ctx.moveTo(0, cy - 12);
  ctx.quadraticCurveTo(56, cy - 9, 158, cy);
  ctx.quadraticCurveTo(56, cy + 9, 0, cy + 12);
  ctx.closePath();
  ctx.fill();

  return configureTexture(canvas);
}

function createMgStarTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(256, 256);
  const cx = 128;
  const cy = 128;

  const halo = ctx.createRadialGradient(cx, cy, 4, cx, cy, 108);
  halo.addColorStop(0, 'rgba(255, 255, 235, 0.98)');
  halo.addColorStop(0.24, 'rgba(250, 204, 21, 0.88)');
  halo.addColorStop(0.55, 'rgba(249, 115, 22, 0.45)');
  halo.addColorStop(1, 'rgba(249, 115, 22, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, 256, 256);

  const drawRay = (angle: number, len: number, width: number, color: string): void => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(len, 0);
    ctx.quadraticCurveTo(len * 0.2, width * 0.52, 0, width);
    ctx.quadraticCurveTo(-len * 0.2, width * 0.52, -len, 0);
    ctx.quadraticCurveTo(-len * 0.2, -width * 0.52, 0, -width);
    ctx.quadraticCurveTo(len * 0.2, -width * 0.52, len, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  drawRay(0, 114, 15, 'rgba(249, 115, 22, 0.9)');
  drawRay(Math.PI / 2, 114, 15, 'rgba(249, 115, 22, 0.9)');
  drawRay(Math.PI / 4, 62, 8, 'rgba(250, 204, 21, 0.82)');
  drawRay(-Math.PI / 4, 62, 8, 'rgba(250, 204, 21, 0.82)');

  drawRay(0, 86, 7.5, 'rgba(255, 255, 240, 0.98)');
  drawRay(Math.PI / 2, 86, 7.5, 'rgba(255, 255, 240, 0.98)');

  return configureTexture(canvas);
}

function createMgImpactBurstTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(256, 256);
  const cx = 128;
  const cy = 128;

  const drawSpiky = (
    outerRadii: readonly number[],
    innerR: number,
    color: string,
  ): void => {
    const count = outerRadii.length;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < count; i += 1) {
      const a = (i / count) * Math.PI * 2;
      const midA = ((i + 0.5) / count) * Math.PI * 2;
      const ox = cx + Math.cos(a) * outerRadii[i];
      const oy = cy + Math.sin(a) * outerRadii[i];
      const ix = cx + Math.cos(midA) * innerR;
      const iy = cy + Math.sin(midA) * innerR;
      if (i === 0) ctx.moveTo(ox, oy);
      else ctx.lineTo(ox, oy);
      ctx.lineTo(ix, iy);
    }
    ctx.closePath();
    ctx.fill();
  };

  drawSpiky([116, 72, 108, 66, 120, 76, 104, 68], 26, 'rgba(234, 88, 12, 0.94)');
  drawSpiky([92, 56, 86, 52, 94, 58, 82, 50], 18, 'rgba(250, 204, 21, 0.96)');
  drawSpiky([58, 34, 54, 30, 60, 36, 50, 32], 12, 'rgba(255, 255, 240, 0.98)');

  return configureTexture(canvas);
}

export class EffectsManager {
  private readonly scene: THREE.Scene;
  private readonly items: EffectItem[] = [];

  // Shared unit geometries (never disposed per-effect; disposed once in dispose()).
  private readonly sphereGeo = new THREE.SphereGeometry(1, 10, 8);
  private readonly ringGeo = new THREE.RingGeometry(0.72, 1.0, 28);
  private readonly discGeo = new THREE.CircleGeometry(1, 20);
  private readonly planeGeo = new THREE.PlaneGeometry(1, 1);
  private readonly spikeGeo: THREE.ConeGeometry;
  private readonly muzzleKickGeo: THREE.PlaneGeometry;
  private readonly sparkGeo = new THREE.BoxGeometry(0.055, 0.055, 0.36);
  private readonly debrisGeo = new THREE.DodecahedronGeometry(0.11, 0);

  // Lazily created shared textures for stylized anime VFX.
  private darkStarTex: THREE.CanvasTexture | null = null;
  private darkSlashRingTex: THREE.CanvasTexture | null = null;
  private darkMuzzleKickTex: THREE.CanvasTexture | null = null;
  private mgStarTex: THREE.CanvasTexture | null = null;
  private mgMuzzleConeTex: THREE.CanvasTexture | null = null;
  private mgImpactBurstTex: THREE.CanvasTexture | null = null;

  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly fallbackAxis = new THREE.Vector3(1, 0, 0);
  private readonly tmpNormal = new THREE.Vector3();
  private readonly tmpTangent = new THREE.Vector3();
  private readonly tmpBitangent = new THREE.Vector3();

  private shakeTrauma = 0;
  private readonly savedCamPos = new THREE.Vector3();
  private isShakeApplied = false;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.spikeGeo = new THREE.ConeGeometry(0.18, 1.0, 5);
    this.spikeGeo.translate(0, 0.5, 0);
    this.spikeGeo.rotateX(Math.PI / 2);

    // Tail anchored at z=0, tip pointing to +Z.
    this.muzzleKickGeo = new THREE.PlaneGeometry(1, 1);
    this.muzzleKickGeo.translate(0.5, 0, 0);
    this.muzzleKickGeo.rotateY(-Math.PI / 2);
  }

  public spawnMuzzleFlash(
    x: number,
    y: number,
    z: number,
    dirX: number,
    dirY: number,
    dirZ: number,
    color = 0xfef08a,
    scale = 1,
    effectStyle?: ImpactEffectKind,
  ): void {
    const s = Math.max(0.25, scale);
    const len = Math.hypot(dirX, dirY, dirZ) || 1;
    const nx = dirX / len;
    const ny = dirY / len;
    const nz = dirZ / len;

    if (effectStyle === 'dark_magenta') {
      this.spawnDarkMagentaMuzzleFlash(x, y, z, nx, ny, nz, color, s);
      return;
    }

    if (effectStyle === 'mg_spark') {
      this.spawnMgMuzzleFlash(x, y, z, nx, ny, nz, s);
      return;
    }

    const group = new THREE.Group();
    group.position.set(x, y, z);
    group.lookAt(x + nx, y + ny, z + nz);

    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const spikeMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const core = new THREE.Mesh(this.sphereGeo, coreMat);
    core.scale.setScalar(0.16 * s);
    group.add(core);

    const forwardSpike = new THREE.Mesh(this.spikeGeo, spikeMat);
    forwardSpike.scale.set(0.62 * s, 0.62 * s, 0.65 * s);
    group.add(forwardSpike);

    const sideRotations: readonly [number, number][] = [
      [0, Math.PI / 2],
      [0, -Math.PI / 2],
      [-Math.PI / 2, 0],
      [Math.PI / 2, 0],
    ];
    for (const [rx, ry] of sideRotations) {
      const spike = new THREE.Mesh(this.spikeGeo, spikeMat);
      spike.rotation.set(rx, ry, 0);
      spike.scale.set(0.42 * s, 0.42 * s, 0.36 * s);
      group.add(spike);
    }

    this.add(group, 0.08, [coreMat, spikeMat], (t) => {
      const pop = t < 0.25 ? 0.8 + (t / 0.25) * 0.45 : 1.25 - ((t - 0.25) / 0.75) * 0.85;
      group.scale.setScalar(Math.max(0.05, pop));
      const fade = (1 - t) * (1 - t);
      coreMat.opacity = 0.95 * fade;
      spikeMat.opacity = 0.88 * fade;
    });

    // Subtle muzzle smoke puff.
    const puffMat = new THREE.MeshBasicMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
    });
    const puff = new THREE.Mesh(this.sphereGeo, puffMat);
    const px = x + nx * 0.16 * s;
    const py = y + ny * 0.16 * s;
    const pz = z + nz * 0.16 * s;
    puff.position.set(px, py, pz);
    puff.scale.setScalar(0.1 * s);

    this.add(puff, 0.22, [puffMat], (t) => {
      const e = easeOutCubic(t);
      puff.position.set(
        px + nx * 0.35 * s * e,
        py + ny * 0.35 * s * e + 0.22 * e,
        pz + nz * 0.35 * s * e,
      );
      puff.scale.setScalar((0.1 + 0.22 * e) * s);
      puffMat.opacity = 0.32 * (1 - t);
    });
  }

  public spawnImpact(
    kind: ImpactEffectKind,
    x: number,
    y: number,
    z: number,
    normalX: number,
    normalY: number,
    normalZ: number,
    color = 0xfef08a,
    size = 1,
  ): void {
    const s = Math.max(0.3, size);
    if (kind === 'explosion') {
      this.spawnExplosion(x, y, z, Math.max(1.2, s * 1.5), color);
      return;
    }

    if (kind === 'flame') {
      const count = 4;
      for (let i = 0; i < count; i += 1) {
        const puffMat = new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? color : 0xfb923c,
          transparent: true,
          opacity: 0.65,
          depthWrite: false,
        });
        const puff = new THREE.Mesh(this.sphereGeo, puffMat);
        const ox = (Math.random() - 0.5) * 0.55 * s;
        const oz = (Math.random() - 0.5) * 0.55 * s;
        const rise = (0.7 + Math.random() * 0.9) * s;
        const startScale = (0.18 + Math.random() * 0.14) * s;
        const endScale = (0.48 + Math.random() * 0.28) * s;
        puff.position.set(x + ox, y, z + oz);
        this.add(puff, 0.32 + Math.random() * 0.14, [puffMat], (t) => {
          const e = easeOutCubic(t);
          puff.position.set(x + ox * (1 + e * 0.8), y + rise * e, z + oz * (1 + e * 0.8));
          puff.scale.setScalar(startScale + (endScale - startScale) * e);
          puffMat.opacity = 0.65 * (1 - t);
        });
      }
      return;
    }

    const nLen = Math.hypot(normalX, normalY, normalZ);
    const nx = nLen > 1e-4 ? normalX / nLen : 0;
    const ny = nLen > 1e-4 ? normalY / nLen : 1;
    const nz = nLen > 1e-4 ? normalZ / nLen : 0;

    if (kind === 'dark_magenta') {
      this.spawnDarkMagentaImpact(x, y, z, nx, ny, nz, color, s);
      return;
    }

    if (kind === 'mg_spark') {
      this.spawnMgImpact(x, y, z, nx, ny, nz, s);
      return;
    }

    // Brief core flash.
    const flashMat = new THREE.MeshBasicMaterial({
      color: kind === 'beam' ? 0xffffff : color,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const flash = new THREE.Mesh(this.sphereGeo, flashMat);
    flash.position.set(x, y, z);
    this.add(flash, kind === 'beam' ? 0.13 : 0.085, [flashMat], (t) => {
      const e = easeOutCubic(t);
      flash.scale.setScalar((0.14 + 0.28 * e) * s);
      flashMat.opacity = 0.92 * (1 - t);
    });

    if (kind === 'beam') {
      const ringMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(this.ringGeo, ringMat);
      ring.position.set(x, y, z);
      ring.lookAt(x + nx, y + ny, z + nz);
      this.add(ring, 0.24, [ringMat], (t) => {
        const e = easeOutCubic(t);
        ring.scale.setScalar((0.18 + 0.95 * e) * s);
        ringMat.opacity = 0.9 * (1 - t);
      });
      this.spawnSparks(x, y, z, nx, ny, nz, color, s, 6, 1.35);
      return;
    }

    this.spawnSparks(x, y, z, nx, ny, nz, color, s, 5, 1.0);
  }

  public spawnExplosion(
    x: number,
    y: number,
    z: number,
    maxRadius: number,
    color = 0xf97316,
    duration = 0.44,
  ): void {
    const r = Math.max(0.45, maxRadius);
    const nearGround = y < 2.4;

    // 1. Hot white flash core.
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xfffbeb,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const core = new THREE.Mesh(this.sphereGeo, coreMat);
    core.position.set(x, y, z);
    this.add(core, 0.14, [coreMat], (t) => {
      const e = easeOutCubic(t);
      core.scale.setScalar(r * (0.12 + 0.42 * e));
      coreMat.opacity = 0.95 * (1 - t);
    });

    // 2. Expanding fireball shell.
    const ballMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.82,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const ball = new THREE.Mesh(this.sphereGeo, ballMat);
    ball.position.set(x, y, z);
    this.add(ball, duration, [ballMat], (t) => {
      const e = easeOutCubic(t);
      ball.scale.setScalar(r * (0.2 + 0.72 * e));
      ballMat.opacity = 0.82 * (1 - t * t);
    });

    // 3. Shockwave ring along the floor (or explosion height if airborne).
    const ringMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.86,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(this.ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(x, nearGround ? 0.08 : y, z);
    this.add(ring, duration * 0.92, [ringMat], (t) => {
      const e = easeOutCubic(t);
      ring.scale.setScalar(r * (0.18 + 1.08 * e));
      ringMat.opacity = 0.86 * (1 - t);
    });

    // 4. Temporary ground scorch disc.
    if (nearGround) {
      const scorchMat = new THREE.MeshBasicMaterial({
        color: 0x1e293b,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
      });
      const scorch = new THREE.Mesh(this.discGeo, scorchMat);
      scorch.rotation.x = -Math.PI / 2;
      scorch.position.set(x, 0.045, z);
      scorch.scale.setScalar(r * 0.78);
      this.add(scorch, Math.min(1.8, 0.85 + r * 0.14), [scorchMat], (t) => {
        scorchMat.opacity = t < 0.35 ? 0.34 : 0.34 * (1 - (t - 0.35) / 0.65);
      });
    }

    // 5. Rising smoke puffs.
    const smokeCount = r >= 2.2 ? 5 : 3;
    for (let i = 0; i < smokeCount; i += 1) {
      const smokeColor = i % 2 === 0 ? 0x475569 : 0x64748b;
      const smokeMat = new THREE.MeshBasicMaterial({
        color: smokeColor,
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
      });
      const puff = new THREE.Mesh(this.sphereGeo, smokeMat);
      const angle = (i / smokeCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.6;
      const drift = r * (0.28 + Math.random() * 0.35);
      const rise = r * (0.45 + Math.random() * 0.45);
      const startScale = r * 0.16;
      const endScale = r * (0.36 + Math.random() * 0.18);
      const dirX = Math.cos(angle);
      const dirZ = Math.sin(angle);
      puff.position.set(x, y, z);
      this.add(puff, duration * (1.4 + Math.random() * 0.45), [smokeMat], (t) => {
        const e = easeOutCubic(t);
        puff.position.set(x + dirX * drift * e, y + rise * e, z + dirZ * drift * e);
        puff.scale.setScalar(startScale + (endScale - startScale) * e);
        smokeMat.opacity = 0.52 * (1 - t);
      });
    }

    // 6. Flying debris & hot streaks with gravity + single ground bounce.
    const pieceCount = Math.min(14, Math.max(6, Math.round(r * 2.6)));
    const baseSpeed = 4.2 + Math.sqrt(r) * 2.4;
    for (let i = 0; i < pieceCount; i += 1) {
      const isStreak = i % 2 === 0;
      const mat = new THREE.MeshBasicMaterial({
        color: isStreak ? color : 0x334155,
        transparent: true,
        opacity: 0.95,
        blending: isStreak ? THREE.AdditiveBlending : THREE.NormalBlending,
        depthWrite: !isStreak,
      });
      const mesh = new THREE.Mesh(isStreak ? this.sparkGeo : this.debrisGeo, mat);
      const angle = Math.random() * Math.PI * 2;
      const speed = baseSpeed * (0.55 + Math.random() * 0.7);
      let vx = Math.cos(angle) * speed;
      let vy = (0.55 + Math.random() * 0.85) * speed * 0.8;
      let vz = Math.sin(angle) * speed;
      let px = x;
      let py = Math.max(0.12, y);
      let pz = z;
      const rx = (Math.random() - 0.5) * 14;
      const ry = (Math.random() - 0.5) * 14;
      const pieceScale = isStreak ? 0.9 + Math.min(1.1, r * 0.16) : 0.75 + Math.random() * 0.75;
      mesh.position.set(px, py, pz);
      mesh.scale.setScalar(pieceScale);

      this.add(mesh, 0.45 + Math.random() * 0.35, [mat], (t, dt) => {
        vy -= 20 * dt;
        px += vx * dt;
        py += vy * dt;
        pz += vz * dt;
        if (py < 0.08) {
          py = 0.08;
          if (vy < -1.0) {
            vy = -vy * 0.4;
            vx *= 0.65;
            vz *= 0.65;
          } else {
            vy = 0;
          }
        }
        mesh.position.set(px, py, pz);
        if (isStreak) {
          mesh.lookAt(px + vx, py + vy, pz + vz);
        } else {
          mesh.rotation.x += rx * dt;
          mesh.rotation.y += ry * dt;
        }
        mesh.scale.setScalar(Math.max(0.05, pieceScale * (1 - t * 0.85)));
        mat.opacity = 0.95 * (1 - t);
      });
    }
  }

  public addCameraShake(
    originX: number,
    originY: number,
    originZ: number,
    intensity: number,
    cameraPos: THREE.Vector3,
  ): void {
    const dist = Math.hypot(
      originX - cameraPos.x,
      originY - cameraPos.y,
      originZ - cameraPos.z,
    );
    const falloff = Math.max(0, 1 - dist / 52);
    if (falloff <= 0) return;
    this.shakeTrauma = Math.min(1, this.shakeTrauma + intensity * falloff);
  }

  public updateShake(realDt: number): void {
    if (this.shakeTrauma > 0) {
      this.shakeTrauma = Math.max(0, this.shakeTrauma - realDt * 2.4);
    }
  }

  public applyCameraShake(camera: THREE.Camera): void {
    if (this.shakeTrauma <= 1e-4) return;
    this.savedCamPos.copy(camera.position);
    const amp = this.shakeTrauma * this.shakeTrauma * 0.52;
    camera.position.x += (Math.random() - 0.5) * 2 * amp;
    camera.position.y = Math.max(0.25, camera.position.y + (Math.random() - 0.5) * 2 * amp);
    camera.position.z += (Math.random() - 0.5) * 2 * amp;
    this.isShakeApplied = true;
  }

  public restoreCameraShake(camera: THREE.Camera): void {
    if (!this.isShakeApplied) return;
    camera.position.copy(this.savedCamPos);
    this.isShakeApplied = false;
  }

  public update(dt: number): void {
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      const item = this.items[i];
      item.age += dt;
      if (item.age >= item.duration) {
        this.removeAt(i);
        continue;
      }
      item.update(item.age / item.duration, dt);
    }
  }

  public clear(): void {
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      this.removeAt(i);
    }
    this.shakeTrauma = 0;
    this.isShakeApplied = false;
  }

  public dispose(): void {
    this.clear();
    this.sphereGeo.dispose();
    this.ringGeo.dispose();
    this.discGeo.dispose();
    this.planeGeo.dispose();
    this.spikeGeo.dispose();
    this.muzzleKickGeo.dispose();
    this.sparkGeo.dispose();
    this.debrisGeo.dispose();
    this.darkStarTex?.dispose();
    this.darkSlashRingTex?.dispose();
    this.darkMuzzleKickTex?.dispose();
    this.darkStarTex = null;
    this.darkSlashRingTex = null;
    this.darkMuzzleKickTex = null;
    this.mgStarTex?.dispose();
    this.mgMuzzleConeTex?.dispose();
    this.mgImpactBurstTex?.dispose();
    this.mgStarTex = null;
    this.mgMuzzleConeTex = null;
    this.mgImpactBurstTex = null;
  }

  private getDarkStarTex(): THREE.CanvasTexture {
    if (!this.darkStarTex) this.darkStarTex = createDarkStarTexture();
    return this.darkStarTex;
  }

  private getDarkSlashRingTex(): THREE.CanvasTexture {
    if (!this.darkSlashRingTex) this.darkSlashRingTex = createDarkSlashRingTexture();
    return this.darkSlashRingTex;
  }

  private getDarkMuzzleKickTex(): THREE.CanvasTexture {
    if (!this.darkMuzzleKickTex) this.darkMuzzleKickTex = createDarkMuzzleKickTexture();
    return this.darkMuzzleKickTex;
  }

  private getMgStarTex(): THREE.CanvasTexture {
    if (!this.mgStarTex) this.mgStarTex = createMgStarTexture();
    return this.mgStarTex;
  }

  private getMgMuzzleConeTex(): THREE.CanvasTexture {
    if (!this.mgMuzzleConeTex) this.mgMuzzleConeTex = createMgMuzzleConeTexture();
    return this.mgMuzzleConeTex;
  }

  private getMgImpactBurstTex(): THREE.CanvasTexture {
    if (!this.mgImpactBurstTex) this.mgImpactBurstTex = createMgImpactBurstTexture();
    return this.mgImpactBurstTex;
  }

  private spawnMgMuzzleFlash(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    s: number,
  ): void {
    // 1. 총구 앞쪽으로 길게 뻗는 주황-노랑 화염 콘 (연기 구슬 없이 깔끔하게)
    const coneGroup = new THREE.Group();
    coneGroup.position.set(x, y, z);
    coneGroup.lookAt(x + nx, y + ny, z + nz);
    coneGroup.rotateZ(Math.random() * Math.PI);

    const coneMat = new THREE.MeshBasicMaterial({
      map: this.getMgMuzzleConeTex(),
      transparent: true,
      opacity: 0.96,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const coneA = new THREE.Mesh(this.muzzleKickGeo, coneMat);
    const coneB = new THREE.Mesh(this.muzzleKickGeo, coneMat);
    coneB.rotation.z = Math.PI / 2;
    coneA.renderOrder = 2;
    coneB.renderOrder = 2;
    coneGroup.add(coneA, coneB);

    const baseWidth = 0.48 * s;
    const baseLen = 0.65 * s;
    coneA.scale.set(1, baseWidth, baseLen * 0.78);
    coneB.scale.set(1, baseWidth, baseLen * 0.78);

    this.add(coneGroup, 0.065, [coneMat], (t) => {
      const e = easeOutCubic(t);
      const w = baseWidth * (1 - t * 0.45);
      const len = baseLen * (0.78 + 0.56 * e);
      coneA.scale.set(1, w, len);
      coneB.scale.set(1, w, len);
      coneMat.opacity = 0.96 * (1 - t * t);
    });

    // 2. 총구 끝 짧은 십자 섬광
    const starMat = new THREE.SpriteMaterial({
      map: this.getMgStarTex(),
      transparent: true,
      opacity: 0.98,
      depthWrite: false,
      rotation: Math.random() * Math.PI,
    });
    const star = new THREE.Sprite(starMat);
    star.position.set(x + nx * 0.04 * s, y + ny * 0.04 * s, z + nz * 0.04 * s);
    star.renderOrder = 3;
    const starSize = 0.78 * s;
    star.scale.setScalar(starSize);

    this.add(star, 0.06, [starMat], (t) => {
      const pop = t < 0.3 ? 0.78 + (t / 0.3) * 0.42 : 1.2 - ((t - 0.3) / 0.7) * 0.75;
      star.scale.setScalar(Math.max(0.08, starSize * pop));
      starMat.opacity = 0.98 * (1 - t * t);
    });
  }

  private spawnMgImpact(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    s: number,
  ): void {
    // 1. 날카로운 주황-노랑 방사형 피격 섬광
    const burstMat = new THREE.SpriteMaterial({
      map: this.getMgImpactBurstTex(),
      transparent: true,
      opacity: 0.98,
      depthWrite: false,
      rotation: Math.random() * Math.PI,
    });
    const burst = new THREE.Sprite(burstMat);
    burst.position.set(x, y, z);
    burst.renderOrder = 4;
    const burstSize = 0.85 * s;
    burst.scale.setScalar(burstSize * 0.45);

    this.add(burst, 0.095, [burstMat], (t) => {
      const e = easeOutCubic(t);
      burst.scale.setScalar(burstSize * (0.45 + 0.7 * e));
      burstMat.opacity = 0.98 * (1 - t * t);
    });

    // 2. 짧은 불꽃 파편 4개
    this.tmpNormal.set(nx, ny, nz).normalize();
    const upRef = Math.abs(this.tmpNormal.y) < 0.9 ? this.worldUp : this.fallbackAxis;
    this.tmpTangent.crossVectors(this.tmpNormal, upRef).normalize();
    this.tmpBitangent.crossVectors(this.tmpNormal, this.tmpTangent).normalize();

    for (let i = 0; i < 4; i += 1) {
      const isWhite = i === 0;
      const mat = new THREE.MeshBasicMaterial({
        color: isWhite ? 0xffffff : i % 2 === 1 ? 0xf97316 : 0xfacc15,
        transparent: true,
        opacity: 0.96,
        blending: isWhite ? THREE.AdditiveBlending : THREE.NormalBlending,
        depthWrite: false,
      });
      const spark = new THREE.Mesh(this.sparkGeo, mat);
      spark.renderOrder = 4;
      const phi = Math.random() * Math.PI * 2;
      const spread = 0.45 + Math.random() * 0.9;
      const speed = (3.8 + Math.random() * 3.6) * Math.sqrt(s);

      const dirX =
        this.tmpNormal.x +
        (this.tmpTangent.x * Math.cos(phi) + this.tmpBitangent.x * Math.sin(phi)) * spread;
      const dirY =
        this.tmpNormal.y +
        (this.tmpTangent.y * Math.cos(phi) + this.tmpBitangent.y * Math.sin(phi)) * spread;
      const dirZ =
        this.tmpNormal.z +
        (this.tmpTangent.z * Math.cos(phi) + this.tmpBitangent.z * Math.sin(phi)) * spread;
      const dLen = Math.hypot(dirX, dirY, dirZ) || 1;

      let vx = (dirX / dLen) * speed;
      let vy = (dirY / dLen) * speed;
      let vz = (dirZ / dLen) * speed;
      let px = x;
      let py = y;
      let pz = z;
      const wScale = 0.42 * s;
      const lScale = 1.05 * s;
      spark.position.set(px, py, pz);

      this.add(spark, 0.11 + Math.random() * 0.06, [mat], (t, dt) => {
        vy -= 14 * dt;
        px += vx * dt;
        py += vy * dt;
        pz += vz * dt;
        spark.position.set(px, py, pz);
        spark.lookAt(px + vx, py + vy, pz + vz);
        spark.scale.set(
          wScale * (1 - t * 0.65),
          wScale * (1 - t * 0.65),
          lScale * (1 - t * 0.55),
        );
        mat.opacity = 0.96 * (1 - t);
      });
    }
  }

  private spawnDarkMagentaMuzzleFlash(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    color: number,
    s: number,
  ): void {
    // 1. 카메라 정면을 향하는 흰-마젠타 성형 플래시
    const starMat = new THREE.SpriteMaterial({
      map: this.getDarkStarTex(),
      color: 0xffffff,
      transparent: true,
      opacity: 0.98,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      rotation: Math.random() * Math.PI,
    });
    const star = new THREE.Sprite(starMat);
    star.position.set(x, y, z);
    star.renderOrder = 3;
    const baseStarSize = 1.45 * s;
    star.scale.setScalar(baseStarSize);
    this.add(star, 0.095, [starMat], (t) => {
      const pop = t < 0.28 ? 0.78 + (t / 0.28) * 0.62 : 1.4 - ((t - 0.28) / 0.72) * 0.85;
      star.scale.setScalar(Math.max(0.15, baseStarSize * pop));
      starMat.opacity = 0.98 * (1 - t * t);
    });

    // 2. 총구 진행 방향의 날카로운 충격파 링
    const ringMat = new THREE.MeshBasicMaterial({
      map: this.getDarkSlashRingTex(),
      color,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(this.planeGeo, ringMat);
    ring.position.set(x + nx * 0.14 * s, y + ny * 0.14 * s, z + nz * 0.14 * s);
    ring.lookAt(x + nx * 2, y + ny * 2, z + nz * 2);
    ring.rotateZ(Math.random() * Math.PI * 2);
    ring.renderOrder = 2;
    this.add(ring, 0.135, [ringMat], (t) => {
      const e = easeOutCubic(t);
      ring.scale.setScalar((0.35 + 1.05 * e) * s);
      ringMat.opacity = 0.92 * (1 - t);
    });

    // 3. 총구에서 앞으로 뻗는 칠흑색 먹물 가시 (교차 평면)
    const kickGroup = new THREE.Group();
    kickGroup.position.set(x, y, z);
    kickGroup.lookAt(x + nx, y + ny, z + nz);
    const kickMat = new THREE.MeshBasicMaterial({
      map: this.getDarkMuzzleKickTex(),
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const kickA = new THREE.Mesh(this.muzzleKickGeo, kickMat);
    const kickB = new THREE.Mesh(this.muzzleKickGeo, kickMat);
    kickB.rotation.z = Math.PI / 2;
    kickA.renderOrder = 2;
    kickB.renderOrder = 2;
    kickGroup.add(kickA, kickB);
    kickGroup.scale.set(0.55 * s, 0.55 * s, 1.35 * s);
    this.add(kickGroup, 0.08, [kickMat], (t) => {
      const e = easeOutCubic(t);
      kickGroup.scale.set(0.5 * s * (1 - t * 0.4), 0.5 * s * (1 - t * 0.4), (0.8 + 0.95 * e) * s);
      kickMat.opacity = 0.95 * (1 - t * t);
    });

    // 4. 어두운 보라색 잔연
    const puffMat = new THREE.MeshBasicMaterial({
      color: 0x3b0764,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    });
    const puff = new THREE.Mesh(this.sphereGeo, puffMat);
    const px = x + nx * 0.2 * s;
    const py = y + ny * 0.2 * s;
    const pz = z + nz * 0.2 * s;
    puff.position.set(px, py, pz);
    puff.scale.setScalar(0.14 * s);
    this.add(puff, 0.2, [puffMat], (t) => {
      const e = easeOutCubic(t);
      puff.position.set(
        px + nx * 0.35 * s * e,
        py + ny * 0.35 * s * e + 0.22 * e,
        pz + nz * 0.35 * s * e,
      );
      puff.scale.setScalar((0.14 + 0.28 * e) * s);
      puffMat.opacity = 0.24 * (1 - t);
    });
  }

  private spawnDarkMagentaImpact(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    color: number,
    s: number,
  ): void {
    // 1. 날카로운 흰-핫핑크 X자 십자 섬광
    const angle = Math.random() * Math.PI;
    const slashMat = new THREE.SpriteMaterial({
      map: this.getDarkStarTex(),
      color: 0xffffff,
      transparent: true,
      opacity: 0.98,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      rotation: angle,
    });
    const slash = new THREE.Sprite(slashMat);
    slash.position.set(x, y, z);
    slash.renderOrder = 4;
    const startSize = 1.45 * s;
    slash.scale.setScalar(startSize * 0.5);
    this.add(slash, 0.125, [slashMat], (t) => {
      const e = easeOutCubic(t);
      slash.scale.setScalar(startSize * (0.55 + 0.72 * e));
      slashMat.opacity = 0.98 * (1 - t * t);
    });

    // 2. 짧은 보라색 충격파 고리
    const ringMat = new THREE.MeshBasicMaterial({
      map: this.getDarkSlashRingTex(),
      color,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(this.planeGeo, ringMat);
    ring.position.set(x, y, z);
    ring.lookAt(x + nx, y + ny, z + nz);
    ring.rotateZ(Math.random() * Math.PI * 2);
    ring.renderOrder = 3;
    this.add(ring, 0.18, [ringMat], (t) => {
      const e = easeOutCubic(t);
      ring.scale.setScalar((0.25 + 0.95 * e) * s);
      ringMat.opacity = 0.85 * (1 - t);
    });

    // 3. 검은색 먹물 바늘 파편 + 마젠타/흰색 스파크 혼합
    this.tmpNormal.set(nx, ny, nz).normalize();
    const upRef = Math.abs(this.tmpNormal.y) < 0.9 ? this.worldUp : this.fallbackAxis;
    this.tmpTangent.crossVectors(this.tmpNormal, upRef).normalize();
    this.tmpBitangent.crossVectors(this.tmpNormal, this.tmpTangent).normalize();

    const total = 8;
    for (let i = 0; i < total; i += 1) {
      const isDark = i < 3;
      const mat = new THREE.MeshBasicMaterial({
        color: isDark ? 0x07020f : i === 3 ? 0xffffff : color,
        transparent: true,
        opacity: isDark ? 0.96 : 0.95,
        blending: isDark ? THREE.NormalBlending : THREE.AdditiveBlending,
        depthWrite: false,
      });
      const spark = new THREE.Mesh(this.sparkGeo, mat);
      spark.renderOrder = isDark ? 3 : 4;
      const phi = Math.random() * Math.PI * 2;
      const spread = 0.55 + Math.random() * 0.95;
      const speed = (4.2 + Math.random() * 4.4) * Math.sqrt(s);

      const dirX =
        this.tmpNormal.x +
        (this.tmpTangent.x * Math.cos(phi) + this.tmpBitangent.x * Math.sin(phi)) * spread;
      const dirY =
        this.tmpNormal.y +
        (this.tmpTangent.y * Math.cos(phi) + this.tmpBitangent.y * Math.sin(phi)) * spread;
      const dirZ =
        this.tmpNormal.z +
        (this.tmpTangent.z * Math.cos(phi) + this.tmpBitangent.z * Math.sin(phi)) * spread;
      const dLen = Math.hypot(dirX, dirY, dirZ) || 1;

      let vx = (dirX / dLen) * speed;
      let vy = (dirY / dLen) * speed;
      let vz = (dirZ / dLen) * speed;
      let px = x;
      let py = y;
      let pz = z;
      const baseScale = (isDark ? 0.95 : 0.72) * s;
      spark.position.set(px, py, pz);

      this.add(spark, 0.16 + Math.random() * 0.08, [mat], (t, dt) => {
        vy -= 12 * dt;
        px += vx * dt;
        py += vy * dt;
        pz += vz * dt;
        spark.position.set(px, py, pz);
        spark.lookAt(px + vx, py + vy, pz + vz);
        spark.scale.set(
          baseScale * 0.75 * (1 - t * 0.6),
          baseScale * 0.75 * (1 - t * 0.6),
          baseScale * (1.5 - t * 0.8),
        );
        mat.opacity = 0.95 * (1 - t);
      });
    }
  }

  private spawnSparks(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    color: number,
    size: number,
    count: number,
    speedScale: number,
  ): void {
    this.tmpNormal.set(nx, ny, nz).normalize();
    const upRef = Math.abs(this.tmpNormal.y) < 0.9 ? this.worldUp : this.fallbackAxis;
    this.tmpTangent.crossVectors(this.tmpNormal, upRef).normalize();
    this.tmpBitangent.crossVectors(this.tmpNormal, this.tmpTangent).normalize();

    for (let i = 0; i < count; i += 1) {
      const mat = new THREE.MeshBasicMaterial({
        color: i === 0 ? 0xffffff : color,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const spark = new THREE.Mesh(this.sparkGeo, mat);
      const phi = Math.random() * Math.PI * 2;
      const spread = 0.35 + Math.random() * 0.85;
      const speed = (3.4 + Math.random() * 3.8) * speedScale * Math.sqrt(size);

      const dirX =
        this.tmpNormal.x +
        (this.tmpTangent.x * Math.cos(phi) + this.tmpBitangent.x * Math.sin(phi)) * spread;
      const dirY =
        this.tmpNormal.y +
        (this.tmpTangent.y * Math.cos(phi) + this.tmpBitangent.y * Math.sin(phi)) * spread;
      const dirZ =
        this.tmpNormal.z +
        (this.tmpTangent.z * Math.cos(phi) + this.tmpBitangent.z * Math.sin(phi)) * spread;
      const dLen = Math.hypot(dirX, dirY, dirZ) || 1;

      let vx = (dirX / dLen) * speed;
      let vy = (dirY / dLen) * speed;
      let vz = (dirZ / dLen) * speed;
      let px = x;
      let py = y;
      let pz = z;
      const sScale = 0.65 * size;
      spark.position.set(px, py, pz);
      spark.scale.setScalar(sScale);

      this.add(spark, 0.16 + Math.random() * 0.1, [mat], (t, dt) => {
        vy -= 14 * dt;
        px += vx * dt;
        py += vy * dt;
        pz += vz * dt;
        spark.position.set(px, py, pz);
        spark.lookAt(px + vx, py + vy, pz + vz);
        spark.scale.set(sScale * (1 - t * 0.6), sScale * (1 - t * 0.6), sScale * (1 - t * 0.5));
        mat.opacity = 0.95 * (1 - t);
      });
    }
  }

  private add(
    object: THREE.Object3D,
    duration: number,
    materials: THREE.Material[],
    update: (progress: number, dt: number) => void,
  ): void {
    if (this.items.length >= MAX_ACTIVE_EFFECTS) {
      this.removeAt(0);
    }
    this.scene.add(object);
    this.items.push({ object, age: 0, duration, materials, update });
  }

  private removeAt(index: number): void {
    const [item] = this.items.splice(index, 1);
    this.scene.remove(item.object);
    for (const mat of item.materials) {
      mat.dispose();
    }
  }
}