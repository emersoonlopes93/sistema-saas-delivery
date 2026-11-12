'use client';

export type OrderAudioState = 'off' | 'ready' | 'blocked' | 'unsupported';

type AudioContextConstructor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window & {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  return win.AudioContext ?? globalThis.AudioContext ?? win.webkitAudioContext ?? null;
}

function playChime(context: AudioContext): void {
  const start = context.currentTime;
  const notes = [
    { freq: 880, offset: 0, duration: 0.12 },
    { freq: 1174.66, offset: 0.14, duration: 0.18 },
  ];
  for (const note of notes) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(note.freq, start + note.offset);
    gain.gain.setValueAtTime(0.001, start + note.offset);
    gain.gain.exponentialRampToValueAtTime(0.08, start + note.offset + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, start + note.offset + note.duration);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(start + note.offset);
    oscillator.stop(start + note.offset + note.duration + 0.02);
  }
}

export class OrderAlertController {
  private context: AudioContext | null = null;
  private enabled = false;

  isSupported(): boolean {
    return getAudioContextConstructor() !== null;
  }

  getState(): OrderAudioState {
    if (!this.isSupported()) return 'unsupported';
    if (!this.enabled) return 'off';
    if (this.context && this.context.state === 'suspended') return 'blocked';
    return 'ready';
  }

  async enableFromGesture(playConfirmation = true): Promise<{
    enabled: boolean;
    state: OrderAudioState;
    message?: string;
  }> {
    const Ctor = getAudioContextConstructor();
    if (!Ctor) {
      this.enabled = false;
      return {
        enabled: false,
        state: 'unsupported',
        message: 'Este navegador não suporta Web Audio API; alertas visuais continuam ativos.',
      };
    }

    try {
      this.context = this.context ?? new Ctor();
      if (this.context.state === 'suspended') {
        await this.context.resume();
      }
      if (this.context.state !== 'running') {
        this.enabled = true;
        return {
          enabled: true,
          state: 'blocked',
          message: 'O navegador manteve o áudio suspenso. Clique em Testar som para liberar.',
        };
      }
      this.enabled = true;
      if (playConfirmation) {
        playChime(this.context);
      }
      return { enabled: true, state: 'ready' };
    } catch {
      this.enabled = true;
      return {
        enabled: true,
        state: 'blocked',
        message: 'O navegador bloqueou a reprodução automática do som; o destaque visual permanece ativo.',
      };
    }
  }

  disable(): { enabled: false; state: OrderAudioState } {
    this.enabled = false;
    return { enabled: false, state: this.isSupported() ? 'off' : 'unsupported' };
  }

  async playNewOrderAlert(): Promise<{ played: boolean; state: OrderAudioState }> {
    if (!this.enabled) return { played: false, state: this.getState() };
    const Ctor = getAudioContextConstructor();
    if (!Ctor) return { played: false, state: 'unsupported' };

    try {
      this.context = this.context ?? new Ctor();
      if (this.context.state === 'suspended') {
        await this.context.resume();
      }
      if (this.context.state !== 'running') {
        return { played: false, state: 'blocked' };
      }
      playChime(this.context);
      return { played: true, state: 'ready' };
    } catch {
      return { played: false, state: 'blocked' };
    }
  }

  dispose(): void {
    this.enabled = false;
    if (this.context && typeof this.context.close === 'function') {
      void this.context.close().catch(() => {});
    }
    this.context = null;
  }
}

