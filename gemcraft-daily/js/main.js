import { PHASE } from './config.js';
import { state, initState, update } from './engine.js';
import { generatePuzzle } from './puzzle.js';
import { initRenderer, resize, render } from './render.js';
import { initUI, showScreen, buildGemTray, updateHUD, updateMenuScreen, showResults } from './ui.js';
import { registerMCPTools } from './llm.js';
import * as audio from './audio.js';

let lastTime = 0, endHandled = false, endTimer = null;

function clearEndTimer() {
  if (endTimer !== null) {
    clearTimeout(endTimer);
    endTimer = null;
  }
}

function boot() {
  const canvas = document.getElementById('game-canvas');
  initRenderer(canvas);
  initUI({ onStartGame: startGame, onBackToMenu: backToMenu });
  registerMCPTools();

  window.addEventListener('resize', resize);
  document.addEventListener('touchstart', () => audio.resume(), { once: true });
  document.addEventListener('click', () => audio.resume(), { once: true });

  showScreen('screen-menu');
  requestAnimationFrame(loop);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

function startGame() {
  clearEndTimer();
  endHandled = false;
  lastTime = 0;
  const puzzle = generatePuzzle();
  initState(puzzle);
  showScreen('screen-game');
  buildGemTray();
  updateHUD();
  resize();
}

function backToMenu() {
  clearEndTimer();
  showScreen('screen-menu');
  updateMenuScreen();
}

function loop(time) {
  requestAnimationFrame(loop);
  if (lastTime === 0) {
    lastTime = time;
    return;
  }
  const rawDt = (time - lastTime) / 1000;
  lastTime = time;
  const dt = Number.isFinite(rawDt) ? Math.max(0, Math.min(rawDt, 0.05)) : 0;

  const p = state.phase;
  if (p === PHASE.MENU || p === PHASE.RESULTS) return;

  update(dt);
  render(time / 1000);

  if (dt > 0 && state.time % 0.15 < dt) updateHUD();

  if (!endHandled && (p === PHASE.VICTORY || p === PHASE.DEFEAT)) {
    endHandled = true;
    const win = p === PHASE.VICTORY;
    if (win) audio.playVictory(); else audio.playDefeat();
    clearEndTimer();
    endTimer = setTimeout(() => {
      endTimer = null;
      showResults();
      showScreen('screen-results');
    }, win ? 1500 : 1000);
  }
}

document.addEventListener('DOMContentLoaded', boot);

window.__GEMCRAFT = {
  state: () => state,
  tools: () => import('./llm.js').then(m => m.MCP_TOOLS),
};
