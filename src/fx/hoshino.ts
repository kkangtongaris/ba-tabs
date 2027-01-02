import * as THREE from 'three';
import type { RuntimeUnit, UnitDef, UnitVisual } from '../types';
import {
  computeExAuraTotalDuration,
  computeExShotTimes,
  createSharedDummyMesh,
  drawBrushArcOnCtx,
  finalizeTexture,
  getCoreFlashTexture,
  getSharedDiscGeo,
  makeCanvas2D,
  resolveLocalMuzzlePos,
  tmpInvParentQuat,
  tmpLocalMuzzle,
  tmpParentQuat,
  type ExAuraInstance,
  type ExFxHandler,
  type MuzzleSparkParticle,
} from './shared';

interface HoshinoFxSharedAssets {
  discGeo: THREE.PlaneGeometry;
  flameGeo: THREE.PlaneGeometry;
  sparkGeo: THREE.PlaneGeometry;
  flameConeTex: THREE.CanvasTexture;
  coreFlashTex: THREE.CanvasTexture;
  smokePuffTex: THREE.CanvasTexture;
  smokeWispTex: THREE.CanvasTexture;
}

interface HoshinoSmokeParticle {
  puffMesh: THREE.Mesh;
  wispMesh: THREE.Mesh;
  puffMat: THREE.MeshBasicMaterial;
  wispMat: THREE.MeshBasicMaterial;
  delay: number;
  life: number;
  x0: number;
  y0: number;
  z0: number;
  vx: number;
  vy: number;
  vz: number;
  baseScale: number;
  rotZ: number;
  spinZ: number;
}

interface HoshinoBlastInstance {
  group: THREE.Group;
  flameGroup: THREE.Group;
  flameMat: THREE.MeshBasicMaterial;
  coreMesh: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  sparkMat: THREE.MeshBasicMaterial;
  sparks: MuzzleSparkParticle[];
  smokes: HoshinoSmokeParticle[];
  triggerTime: number;
  fired: boolean;
  scale: number;
  duration: number;
  isEx: boolean;
}

interface HoshinoExExtra {
  fxGroup: THREE.Group;
  blasts: HoshinoBlastInstance[];
}

interface ShotgunMuzzleState {
  instances: {
    blast: HoshinoBlastInstance;
    elapsed: number;
  }[];
}

interface ShotgunPelletSharedAssets {
  ribbonGeo: THREE.PlaneGeometry;
  glowMat: THREE.MeshBasicMaterial;
  coreMat: THREE.MeshBasicMaterial;
}

let hoshinoFxAssets: HoshinoFxSharedAssets | null = null;
let shotgunPelletAssets: ShotgunPelletSharedAssets | null = null;
const hoshinoExExtrasMap = new WeakMap<THREE.Group, HoshinoExExtra>();
const shotgunMuzzleMap = new WeakMap<UnitVisual, ShotgunMuzzleState>();

function createShotgunFlameConeTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(512, 256);
  const cy = 128;

  const drawSpikyLayer = (
    length: number,
    spread: number,
    fill: string | CanvasGradient,
    tongues: readonly [number, number, number][],
  ): void => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(12, cy - 10);
    for (const [xFrac, yFrac, isValley] of tongues) {
      const px = 12 + length * xFrac;
      const py = cy + spread * yFrac;
      if (isValley > 0) {
        ctx.lineTo(px, py);
      } else {
        ctx.quadraticCurveTo(px * 0.72 + 12 * 0.28, cy + spread * yFrac * 0.56, px, py);
      }
    }
    ctx.lineTo(12, cy + 10);
    ctx.closePath();
    ctx.fill();
  };

  const outerGrad = ctx.createLinearGradient(12, cy, 486, cy);
  outerGrad.addColorStop(0, 'rgba(255, 237, 179, 0.96)');
  outerGrad.addColorStop(0.24, 'rgba(249, 115, 22, 0.98)');
  outerGrad.addColorStop(0.68, 'rgba(220, 62, 18, 0.95)');
  outerGrad.addColorStop(1, 'rgba(154, 52, 18, 0.65)');
  drawSpikyLayer(468, 120, outerGrad, [
    [0.28, -0.58, 0],
    [0.52, -0.88, 0],
    [0.44, -0.52, 1],
    [0.86, -0.8, 0],
    [0.64, -0.34, 1],
    [0.98, -0.32, 0],
    [0.74, -0.06, 1],
    [1.0, 0.08, 0],
    [0.72, 0.26, 1],
    [0.94, 0.48, 0],
    [0.62, 0.44, 1],
    [0.84, 0.84, 0],
    [0.42, 0.58, 1],
    [0.5, 0.9, 0],
    [0.26, 0.58, 1],
  ]);

  const midGrad = ctx.createLinearGradient(14, cy, 405, cy);
  midGrad.addColorStop(0, 'rgba(255, 251, 235, 0.98)');
  midGrad.addColorStop(0.32, 'rgba(253, 224, 71, 0.96)');
  midGrad.addColorStop(0.76, 'rgba(251, 146, 60, 0.94)');
  midGrad.addColorStop(1, 'rgba(234, 88, 12, 0.25)');
  drawSpikyLayer(384, 88, midGrad, [
    [0.34, -0.46, 0],
    [0.7, -0.76, 0],
    [0.52, -0.32, 1],
    [0.96, -0.38, 0],
    [0.66, -0.04, 1],
    [0.98, 0.14, 0],
    [0.62, 0.22, 1],
    [0.88, 0.66, 0],
    [0.46, 0.44, 1],
    [0.32, 0.5, 0],
  ]);

  const coreGrad = ctx.createLinearGradient(10, cy, 225, cy);
  coreGrad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  coreGrad.addColorStop(0.42, 'rgba(254, 249, 195, 0.96)');
  coreGrad.addColorStop(0.84, 'rgba(253, 224, 71, 0.62)');
  coreGrad.addColorStop(1, 'rgba(251, 146, 60, 0)');
  drawSpikyLayer(210, 48, coreGrad, [
    [0.42, -0.42, 0],
    [0.84, -0.5, 0],
    [0.68, -0.1, 1],
    [1.0, 0.04, 0],
    [0.68, 0.18, 1],
    [0.82, 0.52, 0],
    [0.4, 0.42, 1],
  ]);

  const lines: [number, number, number, number, number, string][] = [
    [82, cy - 16, 466, cy - 102, 4, 'rgba(251, 146, 60, 0.88)'],
    [98, cy - 4, 496, cy - 28, 3.2, 'rgba(254, 240, 138, 0.92)'],
    [94, cy + 8, 492, cy + 34, 3.4, 'rgba(254, 240, 138, 0.92)'],
    [78, cy + 18, 456, cy + 106, 4, 'rgba(251, 146, 60, 0.85)'],
  ];
  ctx.lineCap = 'round';
  for (const [x0, y0, x1, y1, w, color] of lines) {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }

  return finalizeTexture(canvas);
}

function createCartoonSmokePuffTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(256, 256);

  const lobes: [number, number, number][] = [
    [128, 126, 60],
    [92, 114, 42],
    [164, 108, 44],
    [84, 152, 38],
    [168, 148, 40],
    [126, 86, 38],
    [126, 166, 38],
    [144, 126, 42],
  ];

  ctx.fillStyle = 'rgba(24, 19, 19, 0.98)';
  for (const [x, y, r] of lobes) {
    ctx.beginPath();
    ctx.arc(x, y, r + 5, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = 'rgba(46, 36, 35, 0.98)';
  for (const [x, y, r] of lobes) {
    ctx.beginPath();
    ctx.arc(x, y - 2, r - 2, 0, Math.PI * 2);
    ctx.fill();
  }

  const highlights: [number, number, number][] = [
    [122, 92, 24],
    [154, 102, 22],
    [98, 108, 20],
    [134, 122, 28],
  ];
  ctx.fillStyle = 'rgba(74, 58, 54, 0.72)';
  for (const [x, y, r] of highlights) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  return finalizeTexture(canvas);
}

function createCartoonSmokeWispTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(256, 256);
  const cx = 128;
  const cy = 128;

  drawBrushArcOnCtx(ctx, cx - 10, cy + 6, 0.2, 2.35, 42, 82, 18, 'rgba(30, 24, 24, 0.94)', 0.72);
  drawBrushArcOnCtx(ctx, cx + 10, cy - 8, 2.8, 2.25, 38, 78, 16, 'rgba(38, 30, 28, 0.92)', 0.74);
  drawBrushArcOnCtx(ctx, cx, cy, 4.9, 1.55, 52, 92, 12, 'rgba(26, 21, 21, 0.88)', 0.76);
  drawBrushArcOnCtx(ctx, cx + 4, cy + 4, 1.45, 1.5, 58, 96, 11, 'rgba(32, 25, 24, 0.86)', 0.76);

  const drops: [number, number, number][] = [
    [52, 74, 6.5],
    [192, 62, 5.5],
    [206, 138, 7.0],
    [176, 198, 5.8],
    [76, 196, 6.2],
    [42, 148, 4.8],
    [122, 42, 5.0],
    [138, 212, 4.4],
  ];
  ctx.fillStyle = 'rgba(28, 22, 22, 0.92)';
  for (const [x, y, r] of drops) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  return finalizeTexture(canvas);
}

function createShotgunPelletGlowTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(256, 128);
  const cy = 64;

  const pellets: [number, number, number, number][] = [
    [214, cy, 48, 22],
    [164, cy - 26, 36, 13],
    [152, cy + 28, 34, 12],
    [118, cy - 10, 28, 10],
    [106, cy + 12, 26, 10],
  ];

  for (const [hx, hy, len, w] of pellets) {
    const g = ctx.createLinearGradient(hx - len, hy, hx + 16, hy);
    g.addColorStop(0, 'rgba(234, 88, 12, 0)');
    g.addColorStop(0.55, 'rgba(249, 115, 22, 0.88)');
    g.addColorStop(0.9, 'rgba(253, 224, 71, 0.96)');
    g.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(hx + 16, hy);
    ctx.quadraticCurveTo(hx, hy - w * 0.52, hx - len, hy - 1.5);
    ctx.lineTo(hx - len, hy + 1.5);
    ctx.quadraticCurveTo(hx, hy + w * 0.52, hx + 16, hy);
    ctx.closePath();
    ctx.fill();
  }

  return finalizeTexture(canvas);
}

function createShotgunPelletCoreTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas2D(256, 128);
  const cy = 64;

  const cores: [number, number, number, number][] = [
    [216, cy, 24, 9],
    [166, cy - 26, 16, 5.5],
    [154, cy + 28, 16, 5.2],
  ];

  for (const [hx, hy, len, w] of cores) {
    const g = ctx.createLinearGradient(hx - len, hy, hx + 10, hy);
    g.addColorStop(0, 'rgba(254, 240, 138, 0)');
    g.addColorStop(0.65, 'rgba(255, 251, 235, 0.96)');
    g.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(hx + 10, hy);
    ctx.quadraticCurveTo(hx - 2, hy - w * 0.5, hx - len, hy);
    ctx.quadraticCurveTo(hx - 2, hy + w * 0.5, hx + 10, hy);
    ctx.closePath();
    ctx.fill();
  }

  return finalizeTexture(canvas);
}

function getHoshinoFxAssets(): HoshinoFxSharedAssets {
  if (hoshinoFxAssets) return hoshinoFxAssets;

  const flameGeo = new THREE.PlaneGeometry(1, 1);
  flameGeo.translate(0.5, 0, 0);
  flameGeo.rotateY(-Math.PI / 2);

  const sparkGeo = new THREE.PlaneGeometry(1, 0.055);
  sparkGeo.translate(0.5, 0, 0);
  sparkGeo.rotateY(-Math.PI / 2);

  hoshinoFxAssets = {
    discGeo: getSharedDiscGeo(),
    flameGeo,
    sparkGeo,
    flameConeTex: createShotgunFlameConeTexture(),
    coreFlashTex: getCoreFlashTexture(),
    smokePuffTex: createCartoonSmokePuffTexture(),
    smokeWispTex: createCartoonSmokeWispTexture(),
  };

  return hoshinoFxAssets;
}

function getShotgunPelletAssets(): ShotgunPelletSharedAssets {
  if (shotgunPelletAssets) return shotgunPelletAssets;

  const ribbonGeo = new THREE.PlaneGeometry(1, 1);
  ribbonGeo.translate(-0.26, 0, 0);
  ribbonGeo.rotateY(-Math.PI / 2);

  shotgunPelletAssets = {
    ribbonGeo,
    glowMat: new THREE.MeshBasicMaterial({
      map: createShotgunPelletGlowTexture(),
      transparent: true,
      opacity: 0.96,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    coreMat: new THREE.MeshBasicMaterial({
      map: createShotgunPelletCoreTexture(),
      transparent: true,
      opacity: 0.98,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  };

  return shotgunPelletAssets;
}

function createHoshinoBlastInstance(
  hAssets: HoshinoFxSharedAssets,
  triggerTime: number,
  scale: number,
  isEx: boolean,
): HoshinoBlastInstance {
  const group = new THREE.Group();
  group.visible = false;
  group.userData.sharedAsset = true;

  const flameGroup = new THREE.Group();
  flameGroup.userData.sharedAsset = true;
  const flameMat = new THREE.MeshBasicMaterial({
    map: hAssets.flameConeTex,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const angles: readonly number[] = [0, Math.PI / 3, -Math.PI / 3];
  for (const rotZ of angles) {
    const plane = new THREE.Mesh(hAssets.flameGeo, flameMat);
    plane.rotation.z = rotZ;
    plane.renderOrder = 3;
    plane.userData.sharedAsset = true;
    flameGroup.add(plane);
  }
  group.add(flameGroup);

  const coreMat = new THREE.MeshBasicMaterial({
    map: hAssets.coreFlashTex,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const coreMesh = new THREE.Mesh(hAssets.discGeo, coreMat);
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
  const sparkCount = isEx ? 6 : 3;
  for (let i = 0; i < sparkCount; i += 1) {
    const mesh = new THREE.Mesh(hAssets.sparkGeo, sparkMat);
    mesh.renderOrder = 4;
    mesh.userData.sharedAsset = true;
    group.add(mesh);
    const spreadAngle = isEx ? 0.42 : 0.28;
    const t = i / (sparkCount - 1) - 0.5;
    sparks.push({
      mesh,
      yawOffset: t * spreadAngle * 2 + (Math.random() - 0.5) * 0.14,
      pitchOffset: (Math.random() - 0.5) * (isEx ? 0.34 : 0.2),
      speed: (isEx ? 7.6 : 4.2) + Math.random() * 2.2,
      startZ: isEx ? 0.35 : 0.22,
      len: (isEx ? 0.85 : 0.42) + Math.random() * (isEx ? 0.45 : 0.18),
    });
  }

  const smokes: HoshinoSmokeParticle[] = [];
  const smokeCount = isEx ? 4 : 2;
  for (let i = 0; i < smokeCount; i += 1) {
    const puffMat = new THREE.MeshBasicMaterial({
      map: hAssets.smokePuffTex,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const puffMesh = new THREE.Mesh(hAssets.discGeo, puffMat);
    puffMesh.renderOrder = 2;
    puffMesh.visible = false;
    puffMesh.userData.sharedAsset = true;
    group.add(puffMesh);

    const wispMat = new THREE.MeshBasicMaterial({
      map: hAssets.smokeWispTex,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const wispMesh = new THREE.Mesh(hAssets.discGeo, wispMat);
    wispMesh.renderOrder = 2;
    wispMesh.visible = false;
    wispMesh.userData.sharedAsset = true;
    group.add(wispMesh);

    const fan = i / (smokeCount - 1) - 0.5;
    smokes.push({
      puffMesh,
      wispMesh,
      puffMat,
      wispMat,
      delay: (isEx ? 0.08 : 0.07) + i * (isEx ? 0.025 : 0.02),
      life: (isEx ? 0.46 : 0.36) + Math.random() * 0.1,
      x0: fan * (isEx ? 0.52 : 0.16) + (Math.random() - 0.5) * 0.12,
      y0: (Math.random() - 0.45) * (isEx ? 0.36 : 0.14),
      z0: (isEx ? 0.92 : 0.52) + i * (isEx ? 0.24 : 0.12),
      vx: fan * (isEx ? 1.15 : 0.38) + (Math.random() - 0.5) * 0.25,
      vy: (isEx ? 0.55 : 0.35) + Math.random() * 0.35,
      vz: (isEx ? 2.15 : 1.05) + Math.random() * 0.65,
      baseScale: (isEx ? 0.92 : 0.62) + (i === 1 ? 0.18 : 0) + Math.random() * 0.2,
      rotZ: Math.random() * Math.PI * 2,
      spinZ: (Math.random() - 0.5) * 2.2,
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
    smokes,
    triggerTime,
    fired: false,
    scale,
    duration: isEx ? 0.68 : 0.5,
    isEx,
  };
}

function disposeHoshinoBlast(blast: HoshinoBlastInstance): void {
  blast.flameMat.dispose();
  blast.coreMat.dispose();
  blast.sparkMat.dispose();
  for (const s of blast.smokes) {
    s.puffMat.dispose();
    s.wispMat.dispose();
  }
}

function updateHoshinoBlast(
  blast: HoshinoBlastInstance,
  localT: number,
  cameraQuaternion: THREE.Quaternion,
  invParentQuat: THREE.Quaternion,
): boolean {
  if (localT < 0) {
    blast.group.visible = false;
    return true;
  }
  if (localT >= blast.duration) {
    blast.group.visible = false;
    return false;
  }

  blast.group.visible = true;
  const sc = blast.scale;
  const flameDur = blast.isEx ? 0.2 : 0.14;
  const coreDur = blast.isEx ? 0.1 : 0.08;

  if (localT <= flameDur) {
    const u = localT / flameDur;
    const grow = 1 - (1 - Math.min(1, u * 1.9)) * (1 - Math.min(1, u * 1.9));
    const lenBase = blast.isEx ? 2.55 : 0.96;
    const widthBase = blast.isEx ? 1.72 : 0.72;
    blast.flameGroup.visible = true;
    blast.flameGroup.scale.set(
      widthBase * sc * (0.68 + grow * 0.42),
      widthBase * sc * (0.68 + grow * 0.42),
      lenBase * sc * (0.48 + grow * 0.66),
    );
    blast.flameMat.opacity = u < 0.22 ? 0.98 : Math.max(0, 1 - (u - 0.22) / 0.78);
  } else {
    blast.flameGroup.visible = false;
  }

  if (localT <= coreDur) {
    const u = localT / coreDur;
    blast.coreMesh.visible = true;
    blast.coreMesh.quaternion.copy(invParentQuat).multiply(cameraQuaternion);
    blast.coreMesh.rotateZ(u * 0.8);
    blast.coreMesh.scale.setScalar((blast.isEx ? 1.25 : 0.72) * sc * (0.65 + (1 - u) * 0.55));
    blast.coreMat.opacity = Math.max(0, 1 - u * u);
  } else {
    blast.coreMesh.visible = false;
  }

  const sparkDur = blast.isEx ? 0.24 : 0.16;
  if (localT <= sparkDur) {
    const u = localT / sparkDur;
    blast.sparkMat.opacity = Math.max(0, (1 - u) * 0.95);
    for (const sp of blast.sparks) {
      sp.mesh.visible = true;
      const dist = (sp.startZ + sp.speed * localT) * sc;
      sp.mesh.position.set(
        Math.sin(sp.yawOffset) * dist,
        Math.sin(sp.pitchOffset) * dist,
        Math.cos(sp.yawOffset) * Math.cos(sp.pitchOffset) * dist,
      );
      sp.mesh.rotation.set(-sp.pitchOffset, sp.yawOffset, 0);
      sp.mesh.scale.set(1, (blast.isEx ? 1.25 : 0.85) * sc, sp.len * sc * (1 - u * 0.45));
    }
  } else {
    for (const sp of blast.sparks) sp.mesh.visible = false;
  }

  for (const s of blast.smokes) {
    const age = localT - s.delay;
    if (age < 0 || age >= s.life) {
      s.puffMesh.visible = false;
      s.wispMesh.visible = false;
      continue;
    }

    const u = age / s.life;
    const easeOut = 1 - (1 - u) * (1 - u);
    const px = (s.x0 + s.vx * s.life * easeOut * 0.7) * sc;
    const py = (s.y0 + s.vy * s.life * easeOut * 0.75) * sc;
    const pz = (s.z0 + s.vz * s.life * easeOut * 0.65) * sc;

    const puffAlpha = u < 0.1 ? u / 0.1 : u < 0.42 ? 1 : Math.max(0, 1 - (u - 0.42) / 0.28);
    const wispAlpha =
      u < 0.3 ? 0 : u < 0.56 ? (u - 0.3) / 0.26 : Math.max(0, 1 - (u - 0.56) / 0.44);

    if (puffAlpha > 0.01) {
      s.puffMesh.visible = true;
      s.puffMesh.position.set(px, py, pz);
      s.puffMesh.quaternion.copy(invParentQuat).multiply(cameraQuaternion);
      s.puffMesh.rotateZ(s.rotZ + s.spinZ * age);
      s.puffMesh.scale.setScalar(s.baseScale * sc * (0.52 + easeOut * 0.68));
      s.puffMat.opacity = puffAlpha * 0.94;
    } else {
      s.puffMesh.visible = false;
    }

    if (wispAlpha > 0.01) {
      s.wispMesh.visible = true;
      s.wispMesh.position.set(px, py + 0.05 * sc, pz + 0.08 * sc);
      s.wispMesh.quaternion.copy(invParentQuat).multiply(cameraQuaternion);
      s.wispMesh.rotateZ(s.rotZ + s.spinZ * age * 1.15);
      s.wispMesh.scale.setScalar(s.baseScale * sc * (0.98 + u * 0.48));
      s.wispMat.opacity = wispAlpha * 0.9;
    } else {
      s.wispMesh.visible = false;
    }
  }

  return true;
}

export function spawnShotgunMuzzleFx(visual: UnitVisual, scale = 1, delay = 0): void {
  if (visual.disposed || visual.selfHidden) return;
  const hAssets = getHoshinoFxAssets();
  const blast = createHoshinoBlastInstance(hAssets, Math.max(0, delay), scale, false);
  visual.root.add(blast.group);

  let state = shotgunMuzzleMap.get(visual);
  if (!state) {
    state = { instances: [] };
    shotgunMuzzleMap.set(visual, state);
  }
  state.instances.push({ blast, elapsed: 0 });
}

function clearShotgunMuzzleFx(visual: UnitVisual): void {
  const state = shotgunMuzzleMap.get(visual);
  if (!state) return;
  for (const inst of state.instances) {
    visual.root.remove(inst.blast.group);
    disposeHoshinoBlast(inst.blast);
  }
  state.instances.length = 0;
  shotgunMuzzleMap.delete(visual);
}

function updateShotgunMuzzleFx(
  visual: UnitVisual,
  dt: number,
  cameraQuaternion: THREE.Quaternion,
): void {
  const state = shotgunMuzzleMap.get(visual);
  if (!state || state.instances.length === 0) return;

  visual.root.updateMatrixWorld(true);
  visual.root.getWorldQuaternion(tmpParentQuat);
  tmpInvParentQuat.copy(tmpParentQuat).invert();

  for (let i = state.instances.length - 1; i >= 0; i -= 1) {
    const inst = state.instances[i];
    inst.elapsed += dt;
    const localT = inst.elapsed - inst.blast.triggerTime;

    if (!inst.blast.fired && localT >= 0) {
      inst.blast.fired = true;
      resolveLocalMuzzlePos(visual, 0.72, 0.56, tmpLocalMuzzle);
      inst.blast.group.position.copy(tmpLocalMuzzle);
    }

    const alive = updateHoshinoBlast(inst.blast, localT, cameraQuaternion, tmpInvParentQuat);
    if (!alive) {
      visual.root.remove(inst.blast.group);
      disposeHoshinoBlast(inst.blast);
      state.instances.splice(i, 1);
    }
  }
}

export function createShotgunBlastProjectileVisual(radius: number, length: number): THREE.Group {
  const assets = getShotgunPelletAssets();
  const group = new THREE.Group();
  group.userData.growIn = true;
  group.scale.z = 0.25;

  const angles: readonly number[] = [0, Math.PI / 3, -Math.PI / 3];
  const glowWidth = radius * 5.6;
  const coreWidth = radius * 4.4;

  for (const rotZ of angles) {
    const glow = new THREE.Mesh(assets.ribbonGeo, assets.glowMat);
    glow.scale.set(1, glowWidth, length);
    glow.rotation.z = rotZ;
    glow.renderOrder = 2;
    glow.userData.sharedAsset = true;
    group.add(glow);

    const core = new THREE.Mesh(assets.ribbonGeo, assets.coreMat);
    core.scale.set(1, coreWidth, length);
    core.rotation.z = rotZ;
    core.renderOrder = 3;
    core.userData.sharedAsset = true;
    group.add(core);
  }

  return group;
}

const TAIL_SECONDS = 0.72;

export const hoshinoFxHandler: ExFxHandler = {
  tailSeconds: TAIL_SECONDS,

  spawnAura(visual: UnitVisual, def: UnitDef, effectiveFireDelay: number): ExAuraInstance {
    const hAssets = getHoshinoFxAssets();
    const group = new THREE.Group();
    group.userData.sharedAsset = true;

    const d1 = createSharedDummyMesh(group, hAssets.discGeo);
    const d2 = createSharedDummyMesh(group, hAssets.discGeo);
    const d3 = createSharedDummyMesh(group, hAssets.discGeo);
    const d4 = createSharedDummyMesh(group, hAssets.discGeo);
    const d5 = createSharedDummyMesh(group, hAssets.discGeo);

    const fxGroup = new THREE.Group();
    fxGroup.visible = !visual.selfHidden;
    fxGroup.userData.sharedAsset = true;
    group.add(fxGroup);

    const shotTimes = computeExShotTimes(def, effectiveFireDelay);
    const blasts: HoshinoBlastInstance[] = shotTimes.map((time, idx) => {
      const isLast = idx === shotTimes.length - 1 && shotTimes.length > 1;
      const blast = createHoshinoBlastInstance(hAssets, time, isLast ? 1.18 : 1.0, true);
      fxGroup.add(blast.group);
      return blast;
    });

    hoshinoExExtrasMap.set(group, { fxGroup, blasts });
    visual.root.add(group);
    return {
      kind: 'hoshino_ex',
      group,
      inkDisc: d1.mesh,
      floorGlow: d2.mesh,
      pillar: d3.mesh,
      slashRing: d4.mesh,
      darkRing: d5.mesh,
      inkMat: d1.mat,
      floorGlowMat: d2.mat,
      pillarMat: d3.mat,
      slashRingMat: d4.mat,
      darkRingMat: d5.mat,
      elapsed: 0,
      fireDelay: Math.max(0.15, effectiveFireDelay),
      totalDuration: computeExAuraTotalDuration(def, effectiveFireDelay, TAIL_SECONDS),
    };
  },

  updateAura(
    visual: UnitVisual,
    aura: ExAuraInstance,
    _dt: number,
    cameraQuaternion: THREE.Quaternion,
  ): void {
    const extra = hoshinoExExtrasMap.get(aura.group);
    if (!extra) return;

    const hideBodyFx = visual.selfHidden;
    extra.fxGroup.visible = !hideBodyFx;
    if (hideBodyFx) return;

    visual.root.updateMatrixWorld(true);
    extra.fxGroup.getWorldQuaternion(tmpParentQuat);
    tmpInvParentQuat.copy(tmpParentQuat).invert();

    for (const blast of extra.blasts) {
      const localT = aura.elapsed - blast.triggerTime;
      if (!blast.fired && localT >= 0) {
        blast.fired = true;
        resolveLocalMuzzlePos(visual, 0.72, 0.62, tmpLocalMuzzle);
        blast.group.position.copy(tmpLocalMuzzle);
      }
      updateHoshinoBlast(blast, localT, cameraQuaternion, tmpInvParentQuat);
    }
  },

  clearAuraExtra(group: THREE.Group): void {
    const hoshinoExtra = hoshinoExExtrasMap.get(group);
    if (!hoshinoExtra) return;
    for (const blast of hoshinoExtra.blasts) {
      disposeHoshinoBlast(blast);
    }
    hoshinoExExtrasMap.delete(group);
  },

  setHidden(aura: ExAuraInstance, hidden: boolean): void {
    const hoshinoExtra = hoshinoExExtrasMap.get(aura.group);
    if (hoshinoExtra) {
      hoshinoExtra.fxGroup.visible = !hidden;
    }
  },

  onNormalAttack(visual: UnitVisual, unit: RuntimeUnit): void {
    const delay =
      unit.pendingFire && unit.pendingFire.kind !== 'ex'
        ? Math.max(0, unit.pendingFire.timer)
        : 0;
    spawnShotgunMuzzleFx(visual, 1, delay);
  },

  onStun(visual: UnitVisual): void {
    const state = shotgunMuzzleMap.get(visual);
    if (!state) return;
    for (let i = state.instances.length - 1; i >= 0; i -= 1) {
      if (!state.instances[i].blast.fired) {
        visual.root.remove(state.instances[i].blast.group);
        disposeHoshinoBlast(state.instances[i].blast);
        state.instances.splice(i, 1);
      }
    }
  },

  updateNormalFx: updateShotgunMuzzleFx,
  clearNormalFx: clearShotgunMuzzleFx,
};