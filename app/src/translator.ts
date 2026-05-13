export type SessionState = 'idle' | 'connecting' | 'active' | 'error';
export type TranscriptCallback = (delta: string) => void;
export type StateCallback = (state: SessionState) => void;

export interface SessionConfig {
  targetLanguage: string;
  pan?: number;            // -1 = left, 0 = center, +1 = right
  onSourceTranscript?: TranscriptCallback;
  onTargetTranscript?: TranscriptCallback;
  onStateChange?: StateCallback;
}

export class TranslationSession {
  private pc: RTCPeerConnection | null = null;
  private audioCtx: AudioContext | null = null;

  constructor(private config: SessionConfig) {}

  async start(stream: MediaStream): Promise<void> {
    this.config.onStateChange?.('connecting');

    // 1. Get ephemeral client secret from our backend
    const res = await fetch('/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetLanguage: this.config.targetLanguage }),
    });

    if (!res.ok) {
      this.config.onStateChange?.('error');
      throw new Error(`Session creation failed: ${await res.text()}`);
    }

    const { value: clientSecret } = await res.json();

    // 2. Set up WebRTC peer connection
    this.pc = new RTCPeerConnection();
    this.audioCtx = new AudioContext();

    // Resume AudioContext if browser suspended it (common on mobile/inactivity)
    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }

    // Monitor connection health — surface failures instead of silently freezing
    this.pc.onconnectionstatechange = () => {
      if (!this.pc) return;
      const s = this.pc.connectionState;
      if (s === 'failed' || s === 'closed') {
        this.config.onStateChange?.('error');
      } else if (s === 'disconnected') {
        // Give it 3s to self-recover before declaring error
        setTimeout(() => {
          if (this.pc?.connectionState === 'disconnected') {
            this.config.onStateChange?.('error');
          }
        }, 3000);
      }
    };

    this.pc.oniceconnectionstatechange = () => {
      if (this.pc?.iceConnectionState === 'failed') {
        this.config.onStateChange?.('error');
      }
    };

    // 3. Send mic audio to OpenAI
    const micTrack = stream.getAudioTracks()[0];
    this.pc.addTrack(micTrack, stream);

    // 4. Route translated audio through stereo panner → speakers
    //    Note: output goes to AudioContext destination, NOT back into the mic stream,
    //    so echo cancellation on getUserMedia handles the feedback loop for interpreter mode.
    this.pc.ontrack = ({ streams }) => {
      if (!this.audioCtx || !this.pc) return;

      const source = this.audioCtx.createMediaStreamSource(streams[0]);
      const panner = this.audioCtx.createStereoPanner();
      panner.pan.value = this.config.pan ?? 0;
      source.connect(panner);
      panner.connect(this.audioCtx.destination);
    };

    // 5. Data channel for transcript deltas
    const dc = this.pc.createDataChannel('oai-events');
    dc.onmessage = ({ data }: MessageEvent) => {
      const event = JSON.parse(data as string) as { type: string; delta?: string };
      if (event.type === 'session.output_transcript.delta' && event.delta) {
        this.config.onTargetTranscript?.(event.delta);
      }
      if (event.type === 'session.input_transcript.delta' && event.delta) {
        this.config.onSourceTranscript?.(event.delta);
      }
    };

    // 6. SDP offer → OpenAI → SDP answer
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);

    const sdpRes = await fetch(
      'https://api.openai.com/v1/realtime/translations/calls',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${clientSecret}`,
          'Content-Type': 'application/sdp',
        },
        body: offer.sdp,
      }
    );

    if (!sdpRes.ok) {
      this.config.onStateChange?.('error');
      throw new Error(`SDP exchange failed: ${await sdpRes.text()}`);
    }

    await this.pc.setRemoteDescription({
      type: 'answer',
      sdp: await sdpRes.text(),
    });

    this.config.onStateChange?.('active');
  }

  stop(): void {
    this.pc?.close();
    this.pc = null;
    this.audioCtx?.close();
    this.audioCtx = null;
    this.config.onStateChange?.('idle');
  }
}
