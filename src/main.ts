import { BattleSimulator } from './battle';
import type { BattleSnapshot } from './types';
import { UNIT_DEFS } from './units';

function requireEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required DOM element: #${id}`);
  }
  return el as T;
}

const canvasContainer = requireEl<HTMLDivElement>('canvas-container');
const statusPillBtn = requireEl<HTMLButtonElement>('status-pill-btn');
const blueCountEl = requireEl<HTMLSpanElement>('blue-count');
const redCountEl = requireEl<HTMLSpanElement>('red-count');
const phaseLabelEl = requireEl<HTMLSpanElement>('phase-label');
const speedBadgeEl = requireEl<HTMLSpanElement>('speed-badge');
const possessBadgeEl = requireEl<HTMLDivElement>('possess-badge');
const resultBannerEl = requireEl<HTMLDivElement>('result-banner');
const crosshairEl = requireEl<HTMLDivElement>('crosshair');
const spectateDotEl = requireEl<HTMLDivElement>('spectate-dot');

const exIndicatorEl = requireEl<HTMLDivElement>('ex-indicator');
const possessHpEl = requireEl<HTMLDivElement>('possess-hp');
const possessHpFillEl = requireEl<HTMLDivElement>('possess-hp-fill');
const possessHpTextEl = requireEl<HTMLSpanElement>('possess-hp-text');
const prepPanelEl = requireEl<HTMLDivElement>('prep-panel');
const pauseOverlayEl = requireEl<HTMLDivElement>('pause-overlay');

const teamBlueBtn = requireEl<HTMLButtonElement>('team-blue-btn');
const teamRedBtn = requireEl<HTMLButtonElement>('team-red-btn');
const unitButtonsContainer = requireEl<HTMLDivElement>('unit-buttons');
const clearBtn = requireEl<HTMLButtonElement>('clear-btn');
const startBtn = requireEl<HTMLButtonElement>('start-btn');
const resumeBtn = requireEl<HTMLButtonElement>('resume-btn');
const returnPrepBtn = requireEl<HTMLButtonElement>('return-prep-btn');

// Mobile controls
const fullscreenBtn = requireEl<HTMLButtonElement>('fullscreen-btn');
const mobilePauseBtn = requireEl<HTMLButtonElement>('mobile-pause-btn');
const mobilePossessBtn = requireEl<HTMLButtonElement>('mobile-possess-btn');
const joystickZoneEl = requireEl<HTMLDivElement>('joystick-zone');
const joystickBaseEl = requireEl<HTMLDivElement>('joystick-base');
const joystickThumbEl = requireEl<HTMLDivElement>('joystick-thumb');
const prepTouchModesEl = requireEl<HTMLDivElement>('prep-touch-modes');
const touchModePlaceBtn = requireEl<HTMLButtonElement>('touch-mode-place-btn');
const touchModeRemoveBtn = requireEl<HTMLButtonElement>('touch-mode-remove-btn');
const combatTouchActionsEl = requireEl<HTMLDivElement>('combat-touch-actions');
const touchExBtn = requireEl<HTMLButtonElement>('touch-ex-btn');
const touchAttackBtn = requireEl<HTMLButtonElement>('touch-attack-btn');

const coarseQuery = window.matchMedia('(pointer: coarse)');
const unitButtons = new Map<string, HTMLButtonElement>();

let wasPaused = false;
let wasShowingPossessHud = false;
let lastPhase: BattleSnapshot['phase'] = 'PREP';
let currentPrepTouchMode: 'place' | 'remove' = 'place';
let joystickPointerId: number | null = null;
let attackPointerId: number | null = null;
let attackLastX = 0;
let attackLastY = 0;

// Blur button after click so pressing Space for camera flight never re-triggers it.
function bindButton(btn: HTMLButtonElement, action: () => void): void {
  btn.addEventListener('click', () => {
    action();
    btn.blur();
  });
}

// Generate unit selection buttons dynamically from UNIT_DEFS.
for (const def of UNIT_DEFS) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = def.label;
  btn.dataset.unitId = def.id;
  bindButton(btn, () => {
    simulator.setSelectedUnitId(def.id);
  });
  unitButtonsContainer.appendChild(btn);
  unitButtons.set(def.id, btn);
}

const PHASE_LABELS: Record<BattleSnapshot['phase'], string> = {
  PREP: '배치',
  BATTLE: '전투 중',
  RESULT: '종료',
};

const RESULT_INFO = {
  blue_win: { text: '블루 승리', cls: 'blue' },
  red_win: { text: '레드 승리', cls: 'red' },
  draw: { text: '무승부', cls: 'draw' },
} as const;

const TEAM_LABELS: Record<'blue' | 'red', string> = {
  blue: '블루',
  red: '레드',
};

// Fullscreen helpers (iOS Safari 등 미지원 환경에서는 버튼 숨김)
type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type FullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};
type LockableOrientation = ScreenOrientation & {
  lock?: (orientation: string) => Promise<void>;
  unlock?: () => void;
};

function getFullscreenElement(): Element | null {
  const doc = document as FullscreenDocument;
  return document.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

function canToggleFullscreen(): boolean {
  const el = document.documentElement as FullscreenElement;
  const hasRequest =
    typeof el.requestFullscreen === 'function' ||
    typeof el.webkitRequestFullscreen === 'function';
  const enabled =
    typeof document.fullscreenEnabled === 'boolean'
      ? document.fullscreenEnabled
      : 'webkitFullscreenEnabled' in document;
  return hasRequest && enabled;
}

function updateFullscreenButton(): void {
  if (!canToggleFullscreen()) {
    fullscreenBtn.classList.add('hidden');
    return;
  }
  fullscreenBtn.classList.remove('hidden');
  fullscreenBtn.textContent = getFullscreenElement() ? '전체 해제' : '전체화면';
}

async function toggleFullscreen(): Promise<void> {
  if (!canToggleFullscreen()) return;
  const doc = document as FullscreenDocument;
  const el = document.documentElement as FullscreenElement;
  const orientation = screen.orientation as LockableOrientation | undefined;

  try {
    if (getFullscreenElement()) {
      orientation?.unlock?.();
      if (typeof document.exitFullscreen === 'function') {
        await document.exitFullscreen();
      } else if (typeof doc.webkitExitFullscreen === 'function') {
        await doc.webkitExitFullscreen();
      }
    } else {
      if (typeof el.requestFullscreen === 'function') {
        await el.requestFullscreen();
      } else if (typeof el.webkitRequestFullscreen === 'function') {
        await el.webkitRequestFullscreen();
      }
      if (orientation?.lock) {
        orientation.lock('landscape').catch(() => {
          // 방향 고정을 지원하지 않는 브라우저는 조용히 무시
        });
      }
    }
  } catch {
    // 사용자 제스처 제한 등으로 실패해도 진행 방해 없음
  } finally {
    updateFullscreenButton();
  }
}

const JOYSTICK_MAX_RATIO = 0.36;

function resetJoystick(): void {
  joystickPointerId = null;
  joystickThumbEl.style.transform = 'translate(-50%, -50%)';
  joystickBaseEl.classList.remove('active');
  simulator.setVirtualMove(0, 0);
}

function updateJoystickFromPoint(clientX: number, clientY: number): void {
  const rect = joystickBaseEl.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const maxRadius = Math.max(24, rect.width * JOYSTICK_MAX_RATIO);

  let dx = clientX - cx;
  let dy = clientY - cy;
  const dist = Math.hypot(dx, dy);
  if (dist > maxRadius) {
    dx = (dx / dist) * maxRadius;
    dy = (dy / dist) * maxRadius;
  }

  joystickThumbEl.style.transform = `translate(calc(-50% + ${dx.toFixed(1)}px), calc(-50% + ${dy.toFixed(1)}px))`;
  simulator.setVirtualMove(dx / maxRadius, -dy / maxRadius);
}

function resetTouchAttack(): void {
  attackPointerId = null;
  touchAttackBtn.classList.remove('pressed');
  simulator.setTouchAttack(false);
}

function renderUi(state: BattleSnapshot): void {
  const isMobile = coarseQuery.matches;

  blueCountEl.textContent = String(state.blueAlive);
  redCountEl.textContent = String(state.redAlive);
  phaseLabelEl.textContent = PHASE_LABELS[state.phase];

  speedBadgeEl.textContent = '▶'.repeat(state.battleSpeedLevel);
  speedBadgeEl.className =
    state.battleSpeedLevel >= 2
      ? `speed-badge fast-${state.battleSpeedLevel}`
      : 'speed-badge';

  const isPrep = state.phase === 'PREP';
  const isBattle = state.phase === 'BATTLE';
  const isResult = state.phase === 'RESULT';
  const showPause = !isPrep && state.paused;
  const isPossessing = isBattle && state.possessedLabel !== null && state.possessedTeam !== null;
  const showPossessHud = isPossessing && !showPause;

  prepPanelEl.classList.toggle('hidden', !isPrep);
  pauseOverlayEl.classList.toggle('hidden', !showPause);
  crosshairEl.classList.toggle('hidden', !showPossessHud);
  spectateDotEl.classList.toggle('hidden', !(isMobile && isBattle && !showPause && !isPossessing));

  // Mobile-only state transitions
  mobilePauseBtn.classList.toggle('hidden', isPrep || showPause);
  mobilePossessBtn.classList.toggle('hidden', !(isBattle && !showPause));
  mobilePossessBtn.textContent = isPossessing ? '해제' : '조종';
  mobilePossessBtn.classList.toggle('active', isPossessing);

  joystickZoneEl.classList.toggle('hidden', showPause);
  prepTouchModesEl.classList.toggle('hidden', !isPrep);
  combatTouchActionsEl.classList.toggle('hidden', !showPossessHud);

  touchModePlaceBtn.classList.toggle('active', currentPrepTouchMode === 'place');
  touchModeRemoveBtn.classList.toggle('active', currentPrepTouchMode === 'remove');

  if (showPossessHud && state.possessedLabel && state.possessedTeam) {
    possessBadgeEl.textContent = `조종 중: ${state.possessedLabel} (${TEAM_LABELS[state.possessedTeam]})`;
    possessBadgeEl.className = `possess-badge ${state.possessedTeam}`;
  } else {
    possessBadgeEl.className = 'possess-badge hidden';
  }

  if (showPossessHud && (state.possessedHasEx || state.possessedStunTimer > 0)) {
    const parts: string[] = [];
    if (state.possessedHasEx) {
      const label = isMobile ? 'EX' : 'EX [Space]';
      parts.push(
        state.possessedExCooldown <= 0
          ? `${label}: 준비 완료`
          : `${label}: ${state.possessedExCooldown.toFixed(1)}초`,
      );
    }
    if (state.possessedIsAltForm) {
      parts.push(
        state.possessedAltFormTimer !== null
          ? `강화 중 (${state.possessedAltFormTimer.toFixed(1)}초)`
          : '강화 중',
      );
    }
    if (state.possessedStunTimer > 0) {
      parts.push(`기절 중 (${state.possessedStunTimer.toFixed(1)}초)`);
    }
    exIndicatorEl.textContent = parts.join(' · ');
    const isReady =
      state.possessedHasEx && state.possessedExCooldown <= 0 && state.possessedStunTimer <= 0;
    exIndicatorEl.className = `ex-indicator${isReady ? ' ready' : ''}${state.possessedIsAltForm ? ' alt' : ''}`;
  } else {
    exIndicatorEl.className = 'ex-indicator hidden';
  }

  // Mobile EX button state
  if (showPossessHud) {
    if (!state.possessedHasEx) {
      touchExBtn.disabled = true;
      touchExBtn.textContent = 'EX';
      touchExBtn.className = 'action-btn ex-btn';
    } else if (state.possessedStunTimer > 0) {
      touchExBtn.disabled = true;
      touchExBtn.textContent = '기절';
      touchExBtn.className = 'action-btn ex-btn stunned';
    } else if (state.possessedExCooldown > 0) {
      touchExBtn.disabled = true;
      touchExBtn.textContent = state.possessedExCooldown.toFixed(1);
      touchExBtn.className = 'action-btn ex-btn';
    } else {
      touchExBtn.disabled = false;
      touchExBtn.textContent = 'EX';
      touchExBtn.className = 'action-btn ex-btn ready';
    }
  }

  if (showPossessHud && state.possessedMaxHp > 0) {
    const hpRatio = Math.max(0, Math.min(1, state.possessedHp / state.possessedMaxHp));
    const displayHp = Math.max(0, Math.ceil(state.possessedHp));
    possessHpFillEl.style.width = `${(hpRatio * 100).toFixed(1)}%`;
    possessHpFillEl.className = `possess-hp-fill ${state.possessedTeam ?? 'blue'}`;
    possessHpTextEl.textContent = `${displayHp} / ${state.possessedMaxHp}`;
    possessHpEl.classList.remove('hidden');
  } else {
    possessHpEl.classList.add('hidden');
  }

  teamBlueBtn.classList.toggle('active', state.selectedTeam === 'blue');
  teamRedBtn.classList.toggle('active', state.selectedTeam === 'red');

  for (const [id, btn] of unitButtons) {
    btn.classList.toggle('active', id === state.selectedUnitId);
  }

  clearBtn.disabled = state.blueTotal === 0 && state.redTotal === 0;
  startBtn.disabled = state.blueAlive === 0 || state.redAlive === 0;

  // Keep winner banner visible at the top even when paused in RESULT.
  if (isResult && state.result) {
    const info = RESULT_INFO[state.result];
    resultBannerEl.textContent = info.text;
    resultBannerEl.className = `result-banner ${info.cls}`;
  } else {
    resultBannerEl.className = 'result-banner hidden';
  }

  if ((showPause && !wasPaused) || (isPrep && lastPhase !== 'PREP')) {
    resetJoystick();
  }
  if (!showPossessHud && wasShowingPossessHud) {
    resetTouchAttack();
  }

  wasPaused = showPause;
  wasShowingPossessHud = showPossessHud;
  lastPhase = state.phase;
}

const simulator = new BattleSimulator(canvasContainer, renderUi);

bindButton(statusPillBtn, () => simulator.cycleBattleSpeed());
bindButton(teamBlueBtn, () => simulator.setSelectedTeam('blue'));
bindButton(teamRedBtn, () => simulator.setSelectedTeam('red'));
bindButton(clearBtn, () => simulator.clearAllUnits());
bindButton(startBtn, () => {
  resetJoystick();
  simulator.startBattle();
});
bindButton(resumeBtn, () => simulator.resumeSpectating());
bindButton(returnPrepBtn, () => {
  resetJoystick();
  resetTouchAttack();
  simulator.returnToPrep();
});

bindButton(fullscreenBtn, () => {
  void toggleFullscreen();
});
bindButton(mobilePauseBtn, () => {
  resetJoystick();
  resetTouchAttack();
  simulator.pauseBattle();
});
bindButton(mobilePossessBtn, () => {
  const snap = simulator.getSnapshot();
  if (snap.possessedLabel !== null) {
    simulator.exitPossession();
  } else {
    simulator.triggerPossessFromCenter();
  }
});
bindButton(touchModePlaceBtn, () => {
  currentPrepTouchMode = 'place';
  simulator.setPrepTouchMode('place');
});
bindButton(touchModeRemoveBtn, () => {
  currentPrepTouchMode = 'remove';
  simulator.setPrepTouchMode('remove');
});

// Virtual joystick events (pointerId로 멀티터치 분리)
joystickZoneEl.addEventListener('pointerdown', (e: PointerEvent) => {
  if (joystickPointerId !== null) return;
  e.preventDefault();
  e.stopPropagation();
  joystickPointerId = e.pointerId;
  joystickBaseEl.classList.add('active');
  try {
    joystickZoneEl.setPointerCapture(e.pointerId);
  } catch {
    // Ignore capture errors.
  }
  updateJoystickFromPoint(e.clientX, e.clientY);
});

joystickZoneEl.addEventListener('pointermove', (e: PointerEvent) => {
  if (e.pointerId !== joystickPointerId) return;
  e.preventDefault();
  e.stopPropagation();
  updateJoystickFromPoint(e.clientX, e.clientY);
});

function handleJoystickEnd(e: PointerEvent): void {
  if (e.pointerId !== joystickPointerId) return;
  e.preventDefault();
  e.stopPropagation();
  resetJoystick();
}

joystickZoneEl.addEventListener('pointerup', handleJoystickEnd);
joystickZoneEl.addEventListener('pointercancel', handleJoystickEnd);

// Mobile attack button (누른 채 드래그하면 시야 회전 연동)
touchAttackBtn.addEventListener('pointerdown', (e: PointerEvent) => {
  if (attackPointerId !== null) return;
  e.preventDefault();
  e.stopPropagation();
  attackPointerId = e.pointerId;
  attackLastX = e.clientX;
  attackLastY = e.clientY;
  touchAttackBtn.classList.add('pressed');
  try {
    touchAttackBtn.setPointerCapture(e.pointerId);
  } catch {
    // Ignore capture errors.
  }
  simulator.setTouchAttack(true);
});

touchAttackBtn.addEventListener('pointermove', (e: PointerEvent) => {
  if (e.pointerId !== attackPointerId) return;
  e.preventDefault();
  e.stopPropagation();
  const dx = e.clientX - attackLastX;
  const dy = e.clientY - attackLastY;
  attackLastX = e.clientX;
  attackLastY = e.clientY;
  simulator.rotateCameraByDelta(dx, dy);
});

function handleAttackEnd(e: PointerEvent): void {
  if (e.pointerId !== attackPointerId) return;
  e.preventDefault();
  e.stopPropagation();
  resetTouchAttack();
}

touchAttackBtn.addEventListener('pointerup', handleAttackEnd);
touchAttackBtn.addEventListener('pointercancel', handleAttackEnd);

// Mobile EX button (탭 즉시 발동)
touchExBtn.addEventListener('pointerdown', (e: PointerEvent) => {
  e.preventDefault();
  e.stopPropagation();
  if (touchExBtn.disabled) return;
  simulator.triggerExCast();
});

window.addEventListener('blur', () => {
  resetJoystick();
  resetTouchAttack();
});
document.addEventListener('fullscreenchange', updateFullscreenButton);
document.addEventListener('webkitfullscreenchange', updateFullscreenButton);
coarseQuery.addEventListener('change', () => {
  renderUi(simulator.getSnapshot());
});

updateFullscreenButton();