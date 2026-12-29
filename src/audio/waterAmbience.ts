/**
 * Quiet Web Audio synthesizer for "A Sky Beneath":
 * - Whisper-soft post-rain mountain night breeze (filtered pink-ish noise bed)
 * - Soft crystalline water droplet plink when the visitor ripples the puddle
 * - Subtle distant pentatonic chime harmonics when water-only shooting stars pass
 * - Suspends AudioContext cleanly when muted and recovers from Safari/iOS interruptions
 */
class WaterAmbienceEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private breezeSource: AudioBufferSourceNode | null = null;
  private breezeFilter: BiquadFilterNode | null = null;
  private breezeLfo: OscillatorNode | null = null;
  private suspendTimer: number | null = null;
  private opVersion = 0;
  private enabled = false;

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(next: boolean, onStateChange?: (active: boolean) => void): void {
    this.opVersion += 1;
    this.clearSuspendTimer();
    this.enabled = next;

    if (!next) {
      this.stopBed(this.opVersion);
      onStateChange?.(false);
      return;
    }

    this.startBed(this.opVersion, onStateChange);
  }

  /** Called on visibility return or next user gesture to recover Safari/iOS interrupted contexts */
  public ensureAwake(): void {
    if (!this.enabled || !this.ctx || this.ctx.state === 'closed') return;
    const state = this.ctx.state as AudioContextState | 'interrupted';
    if (state === 'suspended' || state === 'interrupted') {
      this.opVersion += 1;
      this.clearSuspendTimer();
      this.startBed(this.opVersion);
    }
  }

  private clearSuspendTimer(): void {
    if (this.suspendTimer !== null) {
      window.clearTimeout(this.suspendTimer);
      this.suspendTimer = null;
    }
  }

  private ensureContext(): { ctx: AudioContext; out: GainNode } | null {
    if (typeof window === 'undefined') return null;
    try {
      if (this.ctx && this.ctx.state === 'closed') {
        this.ctx = null;
        this.masterGain = null;
        this.breezeSource = null;
        this.breezeFilter = null;
        this.breezeLfo = null;
      }
      if (!this.ctx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.setValueAtTime(0.0001, this.ctx.currentTime);
        this.masterGain.connect(this.ctx.destination);
      }
      if (!this.masterGain) {
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.setValueAtTime(0.0001, this.ctx.currentTime);
        this.masterGain.connect(this.ctx.destination);
      }
      return { ctx: this.ctx, out: this.masterGain };
    } catch {
      return null;
    }
  }

  private startBed(version: number, onStateChange?: (active: boolean) => void): void {
    const pair = this.ensureContext();
    if (!pair) {
      this.enabled = false;
      onStateChange?.(false);
      return;
    }
    const { ctx, out } = pair;

    const activate = () => {
      if (!this.enabled || this.opVersion !== version || this.ctx !== ctx || ctx.state !== 'running') {
        return;
      }
      try {
        const now = ctx.currentTime;
        out.gain.cancelScheduledValues(now);
        out.gain.setValueAtTime(Math.max(0.0001, out.gain.value), now);
        out.gain.linearRampToValueAtTime(0.85, now + 1.1);

        if (!this.breezeSource) {
          const length = Math.floor(ctx.sampleRate * 4);
          const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
          const data = buffer.getChannelData(0);
          let b0 = 0;
          let b1 = 0;
          let b2 = 0;
          for (let i = 0; i < length; i += 1) {
            const white = Math.random() * 2 - 1;
            b0 = 0.997 * b0 + white * 0.029;
            b1 = 0.985 * b1 + white * 0.032;
            b2 = 0.95 * b2 + white * 0.048;
            const edgeFade = i < 400 ? i / 400 : i > length - 400 ? (length - i) / 400 : 1;
            data[i] = (b0 + b1 + b2) * 0.35 * edgeFade;
          }

          const src = ctx.createBufferSource();
          src.buffer = buffer;
          src.loop = true;

          const filter = ctx.createBiquadFilter();
          filter.type = 'bandpass';
          filter.frequency.setValueAtTime(340, now);
          filter.Q.setValueAtTime(0.9, now);

          const lfo = ctx.createOscillator();
          const lfoGain = ctx.createGain();
          lfo.type = 'sine';
          lfo.frequency.setValueAtTime(0.09, now);
          lfoGain.gain.setValueAtTime(110, now);
          lfo.connect(lfoGain);
          lfoGain.connect(filter.frequency);

          const bedGain = ctx.createGain();
          bedGain.gain.setValueAtTime(0.065, now);

          src.connect(filter);
          filter.connect(bedGain);
          bedGain.connect(out);

          src.start(now);
          lfo.start(now);

          this.breezeSource = src;
          this.breezeFilter = filter;
          this.breezeLfo = lfo;
        }
        onStateChange?.(true);
      } catch {
        this.enabled = false;
        onStateChange?.(false);
      }
    };

    const state = ctx.state as AudioContextState | 'interrupted';
    if (state === 'running') {
      activate();
    } else if (state === 'suspended' || state === 'interrupted') {
      void ctx
        .resume()
        .then(() => {
          if (this.opVersion !== version || this.ctx !== ctx) return;
          if (ctx.state === 'running') {
            activate();
          } else {
            this.enabled = false;
            onStateChange?.(false);
          }
        })
        .catch(() => {
          if (this.opVersion !== version) return;
          this.enabled = false;
          onStateChange?.(false);
        });
    }
  }

  private stopBed(version: number): void {
    const ctx = this.ctx;
    const out = this.masterGain;
    if (!ctx || !out || ctx.state === 'closed') return;
    try {
      const now = ctx.currentTime;
      out.gain.cancelScheduledValues(now);
      out.gain.setValueAtTime(Math.max(0.0001, out.gain.value), now);
      out.gain.linearRampToValueAtTime(0.0001, now + 0.42);

      // Suspend AudioContext after fade-out completes so zero background audio CPU is consumed
      this.suspendTimer = window.setTimeout(() => {
        this.suspendTimer = null;
        if (this.enabled || this.opVersion !== version || this.ctx !== ctx) return;
        if (ctx.state === 'running') {
          void ctx.suspend().catch(() => {});
        }
      }, 480);
    } catch {
      // Ignore Web Audio errors
    }
  }

  /** Soft crystalline water ripple drop tone (Japanese pentatonic pitch palette) */
  public playRippleDrop(normalizedX = 0.5): void {
    if (!this.enabled) return;
    this.ensureAwake();
    if (!this.ctx || !this.masterGain) return;
    const ctx = this.ctx;
    const out = this.masterGain;
    if (ctx.state !== 'running') return;

    try {
      const now = ctx.currentTime;
      const scale = [587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66];
      const idx = Math.max(0, Math.min(scale.length - 1, Math.floor(normalizedX * scale.length)));
      const freq = scale[idx];

      const dropOsc = ctx.createOscillator();
      const dropGain = ctx.createGain();
      dropOsc.type = 'sine';
      dropOsc.frequency.setValueAtTime(freq * 0.78, now);
      dropOsc.frequency.exponentialRampToValueAtTime(freq * 1.18, now + 0.065);

      dropGain.gain.setValueAtTime(0.0001, now);
      dropGain.gain.linearRampToValueAtTime(0.048, now + 0.012);
      dropGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

      dropOsc.connect(dropGain);
      dropGain.connect(out);
      dropOsc.start(now);
      dropOsc.stop(now + 0.26);

      const bellOsc = ctx.createOscillator();
      const bellGain = ctx.createGain();
      bellOsc.type = 'sine';
      bellOsc.frequency.setValueAtTime(freq, now + 0.02);

      bellGain.gain.setValueAtTime(0.0001, now + 0.02);
      bellGain.gain.linearRampToValueAtTime(0.032, now + 0.055);
      bellGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.35);

      bellOsc.connect(bellGain);
      bellGain.connect(out);
      bellOsc.start(now + 0.02);
      bellOsc.stop(now + 1.4);
    } catch {
      // Ignore isolated Web Audio errors
    }
  }

  /** Whisper-quiet shimmer when a water-only shooting star streaks across the reflection */
  public playStarShimmer(): void {
    if (!this.enabled || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    try {
      const ctx = this.ctx;
      const out = this.masterGain;
      const now = ctx.currentTime;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1567.98, now);
      osc.frequency.exponentialRampToValueAtTime(1318.51, now + 0.9);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.016, now + 0.12);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.15);

      osc.connect(gain);
      gain.connect(out);
      osc.start(now);
      osc.stop(now + 1.2);
    } catch {
      // Ignore isolated Web Audio errors
    }
  }

  public dispose(): void {
    this.opVersion += 1;
    this.clearSuspendTimer();
    this.enabled = false;
    try {
      this.breezeSource?.stop();
      this.breezeLfo?.stop();
      this.breezeSource?.disconnect();
      this.breezeFilter?.disconnect();
      this.breezeLfo?.disconnect();
      this.breezeSource = null;
      this.breezeFilter = null;
      this.breezeLfo = null;
      if (this.ctx && this.ctx.state !== 'closed') {
        void this.ctx.close().catch(() => {});
      }
      this.ctx = null;
      this.masterGain = null;
    } catch {
      // Ignore cleanup errors
    }
  }
}

export const waterAmbience = new WaterAmbienceEngine();
