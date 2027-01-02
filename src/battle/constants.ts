import * as THREE from 'three';

export type PrepTouchMode = 'place' | 'remove';

export const ARENA_WIDTH = 60;
export const ARENA_DEPTH = 36;
export const HALF_W = ARENA_WIDTH / 2;
export const HALF_D = ARENA_DEPTH / 2;
export const ARC_GRAVITY = 24;
export const LIVING_HOP_GRAVITY = 22;

export const DEFAULT_PREP_CAMERA_POS = new THREE.Vector3(0, 28, 38);
export const DEFAULT_PREP_TARGET = new THREE.Vector3(0, 0, 0);
export const MAX_PITCH = THREE.MathUtils.degToRad(85);
export const POSSESS_MAX_PITCH = THREE.MathUtils.degToRad(80);
export const POSSESS_CONE_COS = Math.cos(THREE.MathUtils.degToRad(28));
export const POSSESS_MAX_PICK_DIST = 45;
export const POSSESS_FAR_AIM_DIST = 100;
export const MIN_CAMERA_Y = 0.5;
export const MAX_CAMERA_Y = 65;
export const WHEEL_ZOOM_SPEED = 0.02;
export const WHEEL_DELTA_CLAMP = 180;
export const PINCH_ZOOM_SPEED = 0.09;
export const MOUSE_SENSITIVITY = 0.0022;
export const TOUCH_LOOK_SENSITIVITY = 0.005;
export const PREP_TOUCH_DRAG_THRESHOLD = 8;
export const PREP_MOVE_SPEED = 14;
export const FLY_MOVE_SPEED = 15;
export const VERTICAL_MOVE_SPEED = 11;

export const BATTLE_SPEEDS = [1, 1.33, 1.75] as const;
export const MAX_SIM_SUBSTEP = 0.025;

export interface KnockbackVel {
  x: number;
  y: number;
  z: number;
}

export interface PendingPrepTouch {
  pointerId: number;
  startX: number;
  startY: number;
  dragged: boolean;
}

export function isEditableTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}