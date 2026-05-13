import './style.css';
import { TranslationSession } from './translator';
import type { SessionState } from './translator';

// ─── Languages ───────────────────────────────────────────────────────────────

const LANGUAGES = [
  { code: 'es', label: 'Español' },
  { code: 'en', label: 'English' },
  { code: 'pt', label: 'Português' },
  { code: 'fr', label: 'Français' },
  { code: 'de', label: 'Deutsch' },
  { code: 'it', label: 'Italiano' },
  { code: 'ja', label: '日本語' },
  { code: 'zh', label: '中文' },
  { code: 'ko', label: '한국어' },
  { code: 'ru', label: 'Русский' },
  { code: 'ar', label: 'العربية' },
];

function buildSelect(defaultCode: string): HTMLSelectElement {
  const sel = document.createElement('select');
  LANGUAGES.forEach(({ code, label }) => {
    const opt = document.createElement('option');
    opt.value = code;
    opt.textContent = label;
    if (code === defaultCode) opt.selected = true;
    sel.appendChild(opt);
  });
  return sel;
}

// ─── App state ───────────────────────────────────────────────────────────────

type Mode = 'translate' | 'interpreter';
type AppState = 'idle' | 'connecting' | 'active' | 'error';

let mode: Mode = 'translate';
let appState: AppState = 'idle';
let micStream: MediaStream | null = null;
let sessions: TranslationSession[] = [];

// ─── DOM refs ─────────────────────────────────────────────────────────────────

const modeBtn         = document.getElementById('mode-btn')!          as HTMLButtonElement;
const startBtn        = document.getElementById('start-btn')!         as HTMLButtonElement;
const startLabel      = document.getElementById('start-label')!       as HTMLSpanElement;
const orb             = document.getElementById('orb')!               as HTMLDivElement;
const errorMsg        = document.getElementById('error-msg')!         as HTMLParagraphElement;

// translate mode controls
const translatePanel  = document.getElementById('translate-panel')!   as HTMLDivElement;
const sourceBox       = document.getElementById('source-box')!        as HTMLDivElement;
const targetBox       = document.getElementById('target-box')!        as HTMLDivElement;

// interpreter mode controls
const interpPanel     = document.getElementById('interp-panel')!      as HTMLDivElement;
const leftBox         = document.getElementById('left-box')!          as HTMLDivElement;
const rightBox        = document.getElementById('right-box')!         as HTMLDivElement;

// Language selects (injected dynamically)
const selSourceLang   = buildSelect('es');
const selTargetLang   = buildSelect('en');
const selLangA        = buildSelect('es');
const selLangB        = buildSelect('en');

document.getElementById('sel-source-lang')!.appendChild(selSourceLang);
document.getElementById('sel-target-lang')!.appendChild(selTargetLang);
document.getElementById('sel-lang-a')!.appendChild(selLangA);
document.getElementById('sel-lang-b')!.appendChild(selLangB);

// ─── Transcript helpers ───────────────────────────────────────────────────────

function appendTranscript(container: HTMLDivElement, delta: string) {
  const p = container.querySelector<HTMLParagraphElement>('p.live') ?? (() => {
    const el = document.createElement('p');
    el.className = 'live';
    container.appendChild(el);
    return el;
  })();
  p.textContent += delta;
  container.scrollTop = container.scrollHeight;
}

function sealTranscript(container: HTMLDivElement) {
  const live = container.querySelector('p.live');
  if (live) live.classList.remove('live');
}

function clearTranscripts() {
  [sourceBox, targetBox, leftBox, rightBox].forEach(b => {
    b.querySelectorAll('p').forEach(p => p.remove());
  });
}

// ─── UI updates ──────────────────────────────────────────────────────────────

function setAppState(next: AppState) {
  appState = next;
  orb.dataset.state = next;
  errorMsg.hidden = next !== 'error';

  if (next === 'idle') {
    startLabel.textContent = 'Start';
    startBtn.disabled = false;
    modeBtn.disabled = false;
    sealTranscripts();
  } else if (next === 'connecting') {
    startLabel.textContent = 'Connecting…';
    startBtn.disabled = true;
    modeBtn.disabled = true;
  } else if (next === 'active') {
    startLabel.textContent = 'Stop';
    startBtn.disabled = false;
  } else if (next === 'error') {
    startLabel.textContent = 'Start';
    startBtn.disabled = false;
    modeBtn.disabled = false;
  }
}

function sealTranscripts() {
  [sourceBox, targetBox, leftBox, rightBox].forEach(sealTranscript);
}

function setMode(next: Mode) {
  mode = next;
  modeBtn.textContent = next === 'translate' ? 'Translate' : 'Interpreter';
  translatePanel.hidden = next !== 'translate';
  interpPanel.hidden    = next !== 'interpreter';
}

// ─── Session lifecycle ────────────────────────────────────────────────────────

async function startSessions() {
  setAppState('connecting');
  clearTranscripts();
  errorMsg.hidden = true;

  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch {
    errorMsg.textContent = 'Microphone access denied.';
    setAppState('error');
    return;
  }

  try {
    if (mode === 'translate') {
      const session = new TranslationSession({
        targetLanguage: selTargetLang.value,
        pan: 0,
        onSourceTranscript: (d) => appendTranscript(sourceBox, d),
        onTargetTranscript: (d) => appendTranscript(targetBox, d),
        onStateChange: handleSessionState,
      });
      sessions = [session];
      await session.start(micStream);

    } else {
      // Interpreter mode: two sessions panned to opposite ears
      // Session A → translates to lang B → RIGHT ear (person B hears this)
      // Session B → translates to lang A → LEFT ear  (person A hears this)
      const sessionA = new TranslationSession({
        targetLanguage: selLangB.value,
        pan: 1,
        onTargetTranscript: (d) => appendTranscript(rightBox, d),
        onStateChange: handleSessionState,
      });
      const sessionB = new TranslationSession({
        targetLanguage: selLangA.value,
        pan: -1,
        onTargetTranscript: (d) => appendTranscript(leftBox, d),
        onStateChange: handleSessionState,
      });
      sessions = [sessionA, sessionB];
      await Promise.all([sessionA.start(micStream), sessionB.start(micStream)]);
    }
  } catch (err) {
    console.error(err);
    errorMsg.textContent = String(err);
    stopSessions();
    setAppState('error');
  }
}

function handleSessionState(state: SessionState) {
  if (state === 'active') setAppState('active');
  if (state === 'error') {
    errorMsg.textContent = 'Connection lost. Press Start to reconnect.';
    stopSessions();
    setAppState('error');
  }
}

function stopSessions() {
  sessions.forEach(s => s.stop());
  sessions = [];
  micStream?.getTracks().forEach(t => t.stop());
  micStream = null;
  setAppState('idle');
}

// ─── Event listeners ──────────────────────────────────────────────────────────

modeBtn.addEventListener('click', () => {
  if (appState !== 'idle') return;
  setMode(mode === 'translate' ? 'interpreter' : 'translate');
});

startBtn.addEventListener('click', async () => {
  if (appState === 'idle' || appState === 'error') {
    await startSessions();
  } else if (appState === 'active') {
    stopSessions();
  }
});

// ─── Init ─────────────────────────────────────────────────────────────────────

setMode('translate');
setAppState('idle');
