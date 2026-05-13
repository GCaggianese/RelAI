export type SessionState = 'idle' | 'connecting' | 'active' | 'error';

export type TranscriptCallback = (delta: string) => void;
export type StateCallback = (state: SessionState) => void;

export interface SessionConfig {
  targetLanguage: string;
  onSourceTranscript?: TranscriptCallback;
  onTargetTranscript?: TranscriptCallback;
  onStateChange?: StateCallback;
}

type RealtimeEvent = {
  type: string;
  delta?: string;
  error?: unknown;
  [key: string]: unknown;
};

export class TranslationSession {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private translatedAudio: HTMLAudioElement | null = null;
  private stopped = true;

  constructor(private config: SessionConfig) {}

  async start(stream: MediaStream): Promise<void> {
    this.stopWithoutCallback();
    this.stopped = false;
    this.config.onStateChange?.('connecting');

    const micTrack = stream.getAudioTracks()[0];

    if (!micTrack) {
      this.fail('No microphone audio track found.');
      throw new Error('No microphone audio track found.');
    }

    console.log('[translation] starting session');
    console.log('[translation] target language:', this.config.targetLanguage);
    console.log('[mic] track state:', {
      id: micTrack.id,
      label: micTrack.label,
      enabled: micTrack.enabled,
      muted: micTrack.muted,
      readyState: micTrack.readyState,
    });

    micTrack.onended = () => {
      console.warn('[mic] track ended');
      this.fail('Microphone track ended.');
    };

    micTrack.onmute = () => {
      console.warn('[mic] track muted');
    };

    micTrack.onunmute = () => {
      console.log('[mic] track unmuted');
    };

    const clientSecret = await this.createClientSecret();

    this.pc = new RTCPeerConnection();

    this.installPeerConnectionLogging(this.pc);

    this.pc.addTrack(micTrack, stream);

    this.translatedAudio = new Audio();
    this.translatedAudio.autoplay = true;

    this.pc.ontrack = ({ streams, track }) => {
      console.log('[webrtc] remote track received:', {
        trackKind: track.kind,
        trackReadyState: track.readyState,
        streams: streams.length,
      });

      if (!this.translatedAudio) return;

      const remoteStream = streams[0];

      if (!remoteStream) {
        console.warn('[webrtc] remote track had no stream');
        return;
      }

      this.translatedAudio.srcObject = remoteStream;

      const playPromise = this.translatedAudio.play();

      if (playPromise) {
        playPromise.catch((err) => {
          console.warn('[audio] autoplay/play failed:', err);
        });
      }
    };

    this.dc = this.pc.createDataChannel('oai-events');
    this.installDataChannelLogging(this.dc);

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);

    if (!offer.sdp) {
      this.fail('Created SDP offer without SDP.');
      throw new Error('Created SDP offer without SDP.');
    }

    console.log('[sdp] posting offer to OpenAI');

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
      const errorText = await sdpRes.text();
      this.fail(`SDP exchange failed: ${errorText}`);
      throw new Error(`SDP exchange failed: ${errorText}`);
    }

    const answerSdp = await sdpRes.text();

    await this.pc.setRemoteDescription({
      type: 'answer',
      sdp: answerSdp,
    });

    console.log('[translation] session active');
    this.config.onStateChange?.('active');
  }

  stop(): void {
    this.stopWithoutCallback();
    this.config.onStateChange?.('idle');
  }

  private async createClientSecret(): Promise<string> {
    const res = await fetch('/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetLanguage: this.config.targetLanguage }),
    });

    if (!res.ok) {
      const errorText = await res.text();
      this.fail(`Session creation failed: ${errorText}`);
      throw new Error(`Session creation failed: ${errorText}`);
    }

    const data = await res.json();

    if (!data.value) {
      this.fail('Session response did not include a client secret value.');
      throw new Error('Session response did not include a client secret value.');
    }

    console.log('[session] created:', {
      expiresAt: data.expires_at,
      sessionId: data.session?.id,
      sessionType: data.session?.type,
      model: data.session?.model,
      outputLanguage: data.session?.audio?.output?.language,
    });

    return data.value as string;
  }

private reconnectTimer: number | null = null;

private installPeerConnectionLogging(pc: RTCPeerConnection): void {
  const clearReconnectTimer = () => {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  };

  const startReconnectTimer = (reason: string) => {
    if (this.reconnectTimer !== null) return;

    console.warn('[webrtc] soft disconnect:', reason);

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;

      if (this.stopped) return;

      const connectionState = pc.connectionState;
      const iceState = pc.iceConnectionState;

      console.warn('[webrtc] disconnect grace period expired:', {
        connectionState,
        iceState,
      });

      if (
        connectionState === 'disconnected' ||
        connectionState === 'failed' ||
        connectionState === 'closed' ||
        iceState === 'disconnected' ||
        iceState === 'failed' ||
        iceState === 'closed'
      ) {
        this.fail(
          `WebRTC did not recover. connectionState=${connectionState}, iceConnectionState=${iceState}`
        );
      }
    }, 10_000);
  };

  pc.onconnectionstatechange = () => {
    console.log('[webrtc] connectionState:', pc.connectionState);

    if (this.stopped) return;

    if (pc.connectionState === 'connected') {
      clearReconnectTimer();
      return;
    }

    if (pc.connectionState === 'disconnected') {
      startReconnectTimer('connectionState=disconnected');
      return;
    }

    if (
      pc.connectionState === 'failed' ||
      pc.connectionState === 'closed'
    ) {
      clearReconnectTimer();
      this.fail(`WebRTC connection state: ${pc.connectionState}`);
    }
  };

  pc.oniceconnectionstatechange = () => {
    console.log('[webrtc] iceConnectionState:', pc.iceConnectionState);

    if (this.stopped) return;

    if (
      pc.iceConnectionState === 'connected' ||
      pc.iceConnectionState === 'completed'
    ) {
      clearReconnectTimer();
      return;
    }

    if (pc.iceConnectionState === 'disconnected') {
      startReconnectTimer('iceConnectionState=disconnected');
      return;
    }

    if (
      pc.iceConnectionState === 'failed' ||
      pc.iceConnectionState === 'closed'
    ) {
      clearReconnectTimer();
      this.fail(`ICE connection state: ${pc.iceConnectionState}`);
    }
  };

  pc.onicegatheringstatechange = () => {
    console.log('[webrtc] iceGatheringState:', pc.iceGatheringState);
  };

  pc.onsignalingstatechange = () => {
    console.log('[webrtc] signalingState:', pc.signalingState);
  };

  pc.onicecandidateerror = (event) => {
    console.warn('[webrtc] ice candidate error:', event);
  };
}

  private installDataChannelLogging(dc: RTCDataChannel): void {
    dc.onopen = () => {
      console.log('[dc] open');
    };

    dc.onclose = () => {
      console.warn('[dc] close');

      if (!this.stopped) {
        this.fail('Data channel closed.');
      }
    };

    dc.onerror = (err) => {
      console.error('[dc] error:', err);

      if (!this.stopped) {
        this.fail('Data channel error.');
      }
    };

    dc.onmessage = ({ data }: MessageEvent) => {
      let event: RealtimeEvent;

      try {
        event = JSON.parse(data as string) as RealtimeEvent;
      } catch (err) {
        console.warn('[dc] non-json message:', data, err);
        return;
      }

      console.log('[oai-event]', event.type, event);

      if (event.type === 'error') {
        console.error('[oai-error]', event);
        this.fail('OpenAI realtime error event.');
        return;
      }

      if (event.type === 'session.output_transcript.delta' && event.delta) {
        this.config.onTargetTranscript?.(event.delta);
        return;
      }

      if (event.type === 'session.input_transcript.delta' && event.delta) {
        this.config.onSourceTranscript?.(event.delta);
        return;
      }
    };
  }

  private fail(reason: string): void {
    console.error('[translation] failed:', reason);

    if (this.stopped) return;

    this.stopWithoutCallback();
    this.config.onStateChange?.('error');
  }

  private stopWithoutCallback(): void {
    this.stopped = true;

    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.dc) {
      this.dc.onopen = null;
      this.dc.onclose = null;
      this.dc.onerror = null;
      this.dc.onmessage = null;

      try {
        this.dc.close();
      } catch {
        // ignore
      }

      this.dc = null;
    }

    if (this.pc) {
      this.pc.onconnectionstatechange = null;
      this.pc.oniceconnectionstatechange = null;
      this.pc.onicegatheringstatechange = null;
      this.pc.onsignalingstatechange = null;
      this.pc.onicecandidateerror = null;
      this.pc.ontrack = null;

      try {
        this.pc.getSenders().forEach((sender) => {
          try {
            this.pc?.removeTrack(sender);
          } catch {
            // ignore
          }
        });

        this.pc.close();
      } catch {
        // ignore
      }

      this.pc = null;
    }

    if (this.translatedAudio) {
      this.translatedAudio.pause();
      this.translatedAudio.srcObject = null;
      this.translatedAudio = null;
    }
  }
}
