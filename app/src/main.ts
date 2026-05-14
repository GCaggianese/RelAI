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

    if (code === defaultCode) {
      opt.selected = true;
    }

    sel.appendChild(opt);
  });

  return sel;
}

// ─── App state ───────────────────────────────────────────────────────────────

type AppState = 'idle' | 'connecting' | 'active' | 'error';

let appState: AppState = 'idle';
let micStream: MediaStream | null = null;
let session: TranslationSession | null = null;

// ─── DOM refs ────────────────────────────────────────────────────────────────

const modeBtn = document.getElementById('mode-btn')! as HTMLButtonElement;
const startBtn = document.getElementById('start-btn')! as HTMLButtonElement;
const startLabel = document.getElementById('start-label')! as HTMLSpanElement;
const orb = document.getElementById('orb')! as HTMLDivElement;
const errorMsg = document.getElementById('error-msg')! as HTMLParagraphElement;

const translatePanel = document.getElementById('translate-panel')! as HTMLDivElement;
const sourceBox = document.getElementById('source-box')! as HTMLDivElement;
const targetBox = document.getElementById('target-box')! as HTMLDivElement;

// These still exist in your current HTML, but we disable interpreter mode for now.
const interpPanel = document.getElementById('interp-panel') as HTMLDivElement | null;

const selSourceLang = buildSelect('es');
const selTargetLang = buildSelect('en');

document.getElementById('sel-source-lang')?.appendChild(selSourceLang);
document.getElementById('sel-target-lang')?.appendChild(selTargetLang);

// If these containers exist, fill them so the page does not break visually,
// but interpreter mode is intentionally disabled for this debugging pass.
document.getElementById('sel-lang-a')?.appendChild(buildSelect('es'));
document.getElementById('sel-lang-b')?.appendChild(buildSelect('en'));

// ─── Transcript helpers ─────────────────────────────────────────────────────

function appendTranscript(container: HTMLDivElement, delta: string): void {
  const p =
    container.querySelector<HTMLParagraphElement>('p.live') ??
    (() => {
      const el = document.createElement('p');
      el.className = 'live';
      container.appendChild(el);
      return el;
    })();

  p.textContent += delta;
  container.scrollTop = container.scrollHeight;
}

function sealTranscript(container: HTMLDivElement): void {
  const live = container.querySelector('p.live');

  if (live) {
    live.classList.remove('live');
  }
}

function sealTranscripts(): void {
  [sourceBox, targetBox].forEach(sealTranscript);
}

function clearTranscripts(): void {
  [sourceBox, targetBox].forEach((box) => {
    box.querySelectorAll('p').forEach((p) => p.remove());
  });
}

// ─── UI updates ─────────────────────────────────────────────────────────────

function setAppState(next: AppState): void {
  appState = next;
  orb.dataset.state = next;
  errorMsg.hidden = next !== 'error';

  if (next === 'idle') {
    startLabel.textContent = 'Start';
    startBtn.disabled = false;
    modeBtn.disabled = true;
    sealTranscripts();
    return;
  }

  if (next === 'connecting') {
    startLabel.textContent = 'Connecting…';
    startBtn.disabled = true;
    modeBtn.disabled = true;
    return;
  }

  if (next === 'active') {
    startLabel.textContent = 'Stop';
    startBtn.disabled = false;
    modeBtn.disabled = true;
    return;
  }

  if (next === 'error') {
    startLabel.textContent = 'Start';
    startBtn.disabled = false;
    modeBtn.disabled = true;
    sealTranscripts();
  }
}

function setupTranslateOnlyMode(): void {
  modeBtn.textContent = 'Translate';
  modeBtn.disabled = true;

  translatePanel.hidden = false;

  if (interpPanel) {
    interpPanel.hidden = true;
  }
}

// ─── Session lifecycle ──────────────────────────────────────────────────────

async function startSession(): Promise<void> {
  setAppState('connecting');
  clearTranscripts();
  errorMsg.hidden = true;

  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (err) {
    console.error('[app] microphone access failed:', err);
    errorMsg.textContent = 'Microphone access denied.';
    setAppState('error');
    return;
  }

  try {
    session = new TranslationSession({
      targetLanguage: selTargetLang.value,
      onSourceTranscript: (delta) => appendTranscript(sourceBox, delta),
      onTargetTranscript: (delta) => appendTranscript(targetBox, delta),
      onStateChange: handleSessionState,
    });

    await session.start(micStream);
  } catch (err) {
    console.error('[app] start failed:', err);
    errorMsg.textContent = err instanceof Error ? err.message : String(err);
    stopSession();
    setAppState('error');
  }
}

function handleSessionState(state: SessionState): void {
  console.log('[app] session state:', state);

  if (state === 'active') {
    setAppState('active');
    return;
  }

  if (state === 'error') {
    errorMsg.textContent =
      'Connection lost. Check the browser console logs, then press Start to reconnect.';

    stopSession();
    setAppState('error');
    return;
  }

  if (state === 'idle' && appState !== 'error') {
    setAppState('idle');
  }
}

function stopSession(): void {
  if (session) {
    session.stop();
    session = null;
  }

  if (micStream) {
    micStream.getTracks().forEach((track) => track.stop());
    micStream = null;
  }

  sealTranscripts();

  if (appState !== 'error') {
    setAppState('idle');
  }
}

// ─── Event listeners ────────────────────────────────────────────────────────

startBtn.addEventListener('click', async () => {
  if (appState === 'idle' || appState === 'error') {
    await startSession();
    return;
  }

  if (appState === 'active') {
    stopSession();
  }
});

function isFirefoxFamily(): boolean {
  const ua = navigator.userAgent.toLowerCase();

  return (
    ua.includes('firefox') ||
    ua.includes('fxios')
  );
}

function installBrowserCompatibilityWarning(): void {
  if (!isFirefoxFamily()) return;

  console.warn(
    '[compat] Firefox/Zen detected. OpenAI realtime translation over WebRTC may disconnect after a short time. Chromium-based browsers are recommended for now.'
  );

  const warning = document.createElement('div');
  warning.className = 'browser-warning';
  warning.textContent =
    'Firefox/Zen may disconnect realtime translation after a short time. For stable usage, use Chromium, Chrome, Brave, Edge, or another Chromium-based browser.';

  const anchor = translatePanel;

  if (anchor.parentElement) {
    anchor.parentElement.insertBefore(warning, anchor);
  } else {
    document.body.prepend(warning);
  }
}

// ─── Init ───────────────────────────────────────────────────────────────────

installBrowserCompatibilityWarning();
setupTranslateOnlyMode();
setAppState('idle');
