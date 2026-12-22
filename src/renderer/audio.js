(function (global) {
  'use strict';

  let audioCtx = null;

  function getContext() {
    const Ctx = global.AudioContext || global.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) {
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function scheduleTone(ctx, freq, startOffset, duration, type, peakGain) {
    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peakGain, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function playAlarm(soundName) {
    if (!soundName || soundName === 'off') return;
    const ctx = getContext();
    if (!ctx) return;

    if (soundName === 'bell') {
      scheduleTone(ctx, 880, 0.0, 0.85, 'sine', 0.24);
      scheduleTone(ctx, 1318.5, 0.0, 0.55, 'sine', 0.1);
      scheduleTone(ctx, 880, 0.45, 0.9, 'sine', 0.22);
      return;
    }

    if (soundName === 'digital') {
      for (let i = 0; i < 3; i++) {
        const base = i * 0.28;
        scheduleTone(ctx, 1046.5, base, 0.11, 'triangle', 0.18);
        scheduleTone(ctx, 1318.5, base + 0.12, 0.11, 'triangle', 0.18);
      }
      return;
    }

    // Default: gentle ascending chime
    scheduleTone(ctx, 523.25, 0.0, 0.5, 'sine', 0.2);
    scheduleTone(ctx, 659.25, 0.18, 0.55, 'sine', 0.2);
    scheduleTone(ctx, 783.99, 0.36, 0.8, 'sine', 0.22);
    scheduleTone(ctx, 1046.5, 0.54, 1.0, 'sine', 0.18);
  }

  global.StudyAudio = {
    playAlarm
  };
}(window));
