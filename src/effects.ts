import * as THREE from 'three';
import type { ImpactEffectKind } from './weaponProfiles';

interface EffectItem {
  object: THREE.Object3D;
  age: number;
  duration: number;
  materials: THREE.Material[];
  update: (progress: number, dt: number) => void;
}

const MAX_ACTIVE_EFFECTS = 220;

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

export class EffectsManager {
  private readonly scene: THREE.Scene;
  private readonly items: EffectItem[] = [];

  // Shared unit geometries (never disposed per-effect; disposed once in dispose()).
  private readonly sphereGeo = new THREE.SphereGeometry(1, 10, 8);
  private readonly ringGeo = new THREE.RingGeometry(0.72, 1.0, 28);
  private readonly discGeo = new THREE.CircleGeometry(1, 20);
  private readonly spikeGeo: THREE.ConeGeometry;
  private readonly sparkGeo = new THREE.BoxGeometry(0.055, 0.055, 0.36);
  private readonly debrisGeo = new THREE.DodecahedronGeometry(0.11, 0);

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
  ): void {
    const s = Math.max(0.25, scale);
    const len = Math.hypot(dirX, dirY, dirZ) || 1;
    const nx = dirX / len;
    const ny = dirY / len;
    const nz = dirZ / len;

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
      puff.position.set(px + nx * 0.35 * s * e, py + ny * 0.35 * s * e + 0.22 * e, pz + nz * 0.35 * s * e);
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
    this.spikeGeo.dispose();
    this.sparkGeo.dispose();
    this.debrisGeo.dispose();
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