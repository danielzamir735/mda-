import { useEffect, useRef } from 'react';
import { useMetronomeStore } from '../../../store/metronomeStore';

/** Fired on every metronome beat, also while the sound is off, so the screen can show the rhythm. */
export const BEAT_EVENT = 'metronome-beat';

export function useMetronome() {
  const { bpm, isPlaying, isAudioMuted } = useMetronomeStore();
  const audioCtxRef = useRef<AudioContext | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const playTick = () => {
    if (!audioCtxRef.current) return;
    const ctx = audioCtxRef.current;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    const masterGain = ctx.createGain();
    masterGain.gain.value = 1.0;
    osc.connect(gain);
    gain.connect(masterGain);
    masterGain.connect(ctx.destination);

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(1000, ctx.currentTime);
    gain.gain.setValueAtTime(1.5, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);

    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.15);
  };

  useEffect(() => {
    if (isPlaying) {
      if (!isAudioMuted) {
        if (!audioCtxRef.current) {
          audioCtxRef.current = new AudioContext();
        }
        if (audioCtxRef.current.state === 'suspended') {
          audioCtxRef.current.resume();
        }
      }
      const beat = () => {
        window.dispatchEvent(new Event(BEAT_EVENT));
        if (!isAudioMuted) playTick();
      };
      beat();
      intervalRef.current = setInterval(beat, 60000 / bpm);
    } else {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    }

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [isPlaying, isAudioMuted, bpm]);
}
