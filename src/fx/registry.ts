import type * as THREE from 'three';
import type { ExAuraKind, UnitVisual } from '../types';
import { hinaFxHandler } from './hina';
import { hoshinoFxHandler } from './hoshino';
import { neruFxHandler } from './neru';
import { shirokoTerrorFxHandler } from './shirokoTerror';
import type { ExFxHandler } from './shared';

const EX_FX_REGISTRY: Record<ExAuraKind, ExFxHandler> = {
  dark_magenta: hinaFxHandler,
  dark_cyan: shirokoTerrorFxHandler,
  hoshino_ex: hoshinoFxHandler,
  neru_ex: neruFxHandler,
};

const ALL_HANDLERS: readonly ExFxHandler[] = Object.values(EX_FX_REGISTRY);

export function getExFxHandler(kind: ExAuraKind): ExFxHandler {
  return EX_FX_REGISTRY[kind];
}

export function clearAllNormalFx(visual: UnitVisual): void {
  for (const handler of ALL_HANDLERS) {
    handler.clearNormalFx?.(visual);
  }
}

export function notifyStunAllNormalFx(visual: UnitVisual): void {
  for (const handler of ALL_HANDLERS) {
    handler.onStun?.(visual);
  }
}

export function updateAllNormalFx(
  visual: UnitVisual,
  dt: number,
  cameraQuaternion: THREE.Quaternion,
): void {
  for (const handler of ALL_HANDLERS) {
    handler.updateNormalFx?.(visual, dt, cameraQuaternion);
  }
}