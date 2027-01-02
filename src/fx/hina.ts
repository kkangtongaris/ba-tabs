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

let darkLanceAssets: DarkLanceSharedAssets | null = null;
let darkAuraAssets: DarkAuraSharedAssets | null = null;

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
    discGeo: getSharedDiscGeo(),
    pillarGeo: new THREE.CylinderGeometry(1.12, 1.32, 3.0, 28, 1, true),
    inkVortexTex: createDarkInkVortexTexture(),
    floorGlowTex: createDarkFloorGlowTexture(),
    pillarTex: createDarkPillarTexture(),
    slashBurstTex: createDarkSlashBurstTexture(),
  };

  return darkAuraAssets;
}

export function createDarkLanceVisual(radius: number, length: number): THREE.Group {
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

const TAIL_SECONDS = 0.35;

export const hinaFxHandler: ExFxHandler = {
  tailSeconds: TAIL_SECONDS,

  spawnAura(visual: UnitVisual, def: UnitDef, effectiveFireDelay: number): ExAuraInstance {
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
    return {
      kind: 'dark_magenta',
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
      totalDuration: computeExAuraTotalDuration(def, effectiveFireDelay, TAIL_SECONDS),
    };
  },

  updateAura(visual: UnitVisual, aura: ExAuraInstance, dt: number): void {
    const t = aura.elapsed;
    const fd = aura.fireDelay;
    const total = aura.totalDuration;
    const hideBodyFx = visual.selfHidden;

    const intro = Math.min(1, t / 0.2);
    const introEase = 1 - (1 - intro) * (1 - intro) * (1 - intro);
    const fadeOutStart = Math.max(fd, total - 0.35);
    const outro =
      t > fadeOutStart ? Math.min(1, (t - fadeOutStart) / Math.max(0.05, total - fadeOutStart)) : 0;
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
  },

  clearAuraExtra() {},
};