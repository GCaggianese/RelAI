# interpréter

Real-time speech translation and live interpretation using OpenAI's `gpt-realtime-translate`.

## Modes

- **Translate** — mic → translated audio + subtitles (source + target transcripts)
- **Interpreter** — two sessions, stereo panned: left ear gets one language, right ear gets the other

## Stack

- Backend: FastAPI (creates ephemeral client secrets, keeps API key server-side)
- Frontend: Vite + TypeScript, Web Audio API, WebRTC

## Running

### Backend

```bash
cd backend
pip install -r requirements.txt
OPENAI_API_KEY=sk-... uvicorn main:app --reload
```

Or with a `.env` file in `/backend`:
```
OPENAI_API_KEY=sk-...
```
Then: `uvicorn main:app --reload`

### Frontend

```bash
cd frontend
npm install
npm run dev
```

Vite proxies `/session` → `http://localhost:8000` automatically.

Open http://localhost:5173

## Architecture

```
Browser
├── getUserMedia (mic, echoCancellation: true)
├── RTCPeerConnection → OpenAI /v1/realtime/translations/calls
│     ├── sends: mic audio track
│     └── receives: translated audio track
├── Web Audio API
│     ├── MediaStreamSource ← remote track
│     ├── StereoPannerNode (pan: -1 | 0 | +1)
│     └── AudioContext.destination (speakers)
└── DataChannel "oai-events"
      ├── session.output_transcript.delta → subtitles
      └── session.input_transcript.delta  → source subtitles

FastAPI /session
└── POST /v1/realtime/translations/client_secrets → ephemeral token
```

## Notes

- Interpreter mode creates two parallel sessions listening to the same mic.
  Echo cancellation handles feedback between sessions.
  The model naturally ignores audio in the "wrong" language for each session.
- For mobile: wrap with Capacitor once the web MVP is validated.
