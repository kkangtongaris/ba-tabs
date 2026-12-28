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
const blueCountEl = requireEl<HTMLSpanElement>('blue-count');
const redCountEl = requireEl<HTMLSpanElement>('red-count');
const phaseLabelEl = requireEl<HTMLSpanElement>('phase-label');
const speedBadgeEl = requireEl<HTMLSpanElement>('speed-badge');
const possessBadgeEl = requireEl<HTMLDivElement>('possess-badge');
const resultBannerEl = requireEl<HTMLDivElement>('result-banner');
const crosshairEl = requireEl<HTMLDivElement>('crosshair');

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

const unitButtons = new Map<string, HTMLButtonElement>();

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

function renderUi(state: BattleSnapshot): void {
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

  if (showPossessHud && state.possessedLabel && state.possessedTeam) {
    possessBadgeEl.textContent = `조종 중: ${state.possessedLabel} (${TEAM_LABELS[state.possessedTeam]})`;
    possessBadgeEl.className = `possess-badge ${state.possessedTeam}`;
  } else {
    possessBadgeEl.className = 'possess-badge hidden';
  }

  if (showPossessHud && (state.possessedHasEx || state.possessedStunTimer > 0)) {
    const parts: string[] = [];
    if (state.possessedHasEx) {
      parts.push(
        state.possessedExCooldown <= 0
          ? 'EX [Space]: 준비 완료'
          : `EX [Space]: ${state.possessedExCooldown.toFixed(1)}초`,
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
    const isReady = state.possessedHasEx && state.possessedExCooldown <= 0 && state.possessedStunTimer <= 0;
    exIndicatorEl.className = `ex-indicator${isReady ? ' ready' : ''}${state.possessedIsAltForm ? ' alt' : ''}`;
  } else {
    exIndicatorEl.className = 'ex-indicator hidden';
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
}

const simulator = new BattleSimulator(canvasContainer, renderUi);

bindButton(teamBlueBtn, () => simulator.setSelectedTeam('blue'));
bindButton(teamRedBtn, () => simulator.setSelectedTeam('red'));
bindButton(clearBtn, () => simulator.clearAllUnits());
bindButton(startBtn, () => simulator.startBattle());
bindButton(resumeBtn, () => simulator.resumeSpectating());
bindButton(returnPrepBtn, () => simulator.returnToPrep());