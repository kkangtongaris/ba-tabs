import * as THREE from 'three';
import type { UnitDef, UnitVisual } from '../types';
import {
  computeExAuraTotalDuration,
  drawBrushArcOnCtx,
  finalizeTexture,
  getSharedDiscGeo,
  makeCanvas2D,
  type ExAuraInstance,
  type ExFxHandler,
} from './shared';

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

let cyanAuraAssets: CyanAuraSharedAssets | null = null;
const cyanAuraExtrasMap = new WeakMap<THREE.Group, CyanAuraExtra>();

function createCyanShardGeoA(): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const vertices = new Float32Array([
    0.0, 0.56, 0.0,
    -0.24, -0.04, 0.0,
    0.18, 0.08, 0.0,
    0.02, 0.04, 0.045,
    -0.02, 0.04, -0.045,
    -0.06, -0.34, 0.0,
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
  const geo = new THREE.BufferGeometry();
  const vertices = new Float32Array([
    -0.32, -0.22, 0.025,
    0.36, -0.08, 0.025,
    -0.04, 0.34, 0.025,
    -0.32, -0.22, -0.025,
    0.36, -0.08, -0.025,
    -0.04, 0.34, -0.025,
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
  const geo = new THREE.BufferGeometry();
  const vertices = new Float32Array([
    -0.18, -0.32, 0.02,
    0.26, -0.14, 0.02,
    0.14, 0.32, 0.02,
    -0.24, 0.12, 0.02,
    -0.18, -0.32, -0.02,
    0.26, -0.14, -0.02,
    0.14, 0.32, -0.02,
    -0.24, 0.12, -0.02,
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

function getCyanAuraAssets(): CyanAuraSharedAssets {
  if (cyanAuraAssets) return cyanAuraAssets;

  cyanAuraAssets = {
    discGeo: getSharedDiscGeo(),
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

  for (let i = 0; i < 6; i += 1) {
    spawnShard(i, 6, 1, true);
  }
  for (let i = 0; i < 12; i += 1) {
    spawnShard(i, 12, 1, false);
  }
  for (let i = 0; i < 10; i += 1) {
    spawnShard(i, 10, 2, false);
  }

  return { shardsGroup, shards };
}

const TAIL_SECONDS = 0.35;

export const shirokoTerrorFxHandler: ExFxHandler = {
  tailSeconds: TAIL_SECONDS,

  spawnAura(visual: UnitVisual, def: UnitDef, effectiveFireDelay: number): ExAuraInstance {
    const cAssets = getCyanAuraAssets();
    const group = new THREE.Group();
    group.userData.sharedAsset = true;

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

    const pillarMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const pillar = new THREE.Mesh(cAssets.discGeo, pillarMat);
    pillar.visible = false;
    pillar.userData.sharedAsset = true;
    group.add(pillar);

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

    const extra = buildCyanShatterShards(cAssets);
    extra.shardsGroup.visible = !visual.selfHidden;
    group.add(extra.shardsGroup);
    cyanAuraExtrasMap.set(group, extra);

    visual.root.add(group);
    return {
      kind: 'dark_cyan',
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
      totalDuration: Math.max(1.15, computeExAuraTotalDuration(def, effectiveFireDelay, TAIL_SECONDS)),
    };
  },

  updateAura(visual: UnitVisual, aura: ExAuraInstance, dt: number): void {
    const t = aura.elapsed;
    const total = aura.totalDuration;
    const hideBodyFx = visual.selfHidden;

    const burstDur = Math.min(1.05, Math.max(0.75, total * 0.65));
    const fadeOutStart = Math.max(burstDur * 0.85, total - 0.45);
    const outro =
      t > fadeOutStart ? Math.min(1, (t - fadeOutStart) / Math.max(0.05, total - fadeOutStart)) : 0;

    const intro = Math.min(1, t / 0.14);
    const introEase = 1 - (1 - intro) * (1 - intro) * (1 - intro);
    const inkShrink = t > burstDur * 0.72 ? Math.min(1, (t - burstDur * 0.72) / 0.35) : 0;
    const inkScale = (0.85 + introEase * 2.25 - inkShrink * 0.55) * (1 + outro * 0.14);
    aura.inkDisc.scale.setScalar(Math.max(1.2, inkScale));
    aura.inkDisc.rotation.z -= dt * (t < burstDur ? 2.6 : 1.0);
    aura.inkMat.opacity = (t < fadeOutStart ? 0.92 : 0.92 * (1 - outro)) * (0.2 + intro * 0.8);

    const glowIntro = Math.min(1, t / 0.09);
    const glowDecay = Math.min(1, Math.max(0, (t - 0.12) / (burstDur * 0.58)));
    const glowScale = 1.55 + glowIntro * 1.95 + glowDecay * 0.4 + Math.sin(t * 10) * 0.08;
    aura.floorGlow.scale.setScalar(glowScale * (1 + outro * 0.08));
    aura.floorGlow.rotation.z += dt * 1.4;
    const baseGlowAlpha = 0.2 + (1 - glowDecay) * 0.76;
    aura.floorGlowMat.opacity = Math.min(1, baseGlowAlpha) * (1 - outro);

    aura.pillar.visible = false;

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

    const extra = cyanAuraExtrasMap.get(aura.group);
    if (!extra) return;

    extra.shardsGroup.visible = !hideBodyFx;
    if (hideBodyFx) return;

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
  },

  clearAuraExtra(group: THREE.Group): void {
    const cyanExtra = cyanAuraExtrasMap.get(group);
    if (!cyanExtra) return;
    for (const shard of cyanExtra.shards) {
      shard.coreMat.dispose();
      shard.rimMat?.dispose();
    }
    cyanAuraExtrasMap.delete(group);
  },

  setHidden(aura: ExAuraInstance, hidden: boolean): void {
    const cyanExtra = cyanAuraExtrasMap.get(aura.group);
    if (cyanExtra) {
      cyanExtra.shardsGroup.visible = !hidden;
    }
  },
};