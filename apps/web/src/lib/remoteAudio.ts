/**
 * Playing the desktop's sound as it arrives.
 *
 * The packets are raw signed 16-bit PCM at whatever rate the far endpoint
 * mixes at — see the note on SCREEN_AUDIO_BYTES_PER_SAMPLE for why there is no
 * codec. An `<audio>` element cannot be fed that, so each packet becomes a
 * short AudioBuffer scheduled end to end on the Web Audio clock.
 *
 * ── Why scheduling, rather than just playing each packet ──────────────
 *
 * Calling `start()` with no time on every packet plays each one *now*, and
 * "now" is whenever the network happened to deliver it. Twenty millisecond
 * packets arriving 18 or 23 ms apart then overlap or leave a hole, and both
 * are audible as a click at the seam. Scheduling each packet at the moment the
 * previous one ends turns a jittery arrival into a continuous stream, at the
 * cost of one buffer's worth of latency.
 */

import type { ScreenAudioFormat } from '@landrop/shared';

/**
 * How far ahead of the clock to place the first packet.
 *
 * The whole jitter budget: a packet that arrives more than this late has
 * already missed its slot. 120 ms is enough to ride out an ordinary Wi-Fi
 * hiccup and short enough that a click on the far end still feels connected to
 * the sound it made.
 */
const LEAD_SECONDS = 0.12;

/**
 * Drop rather than queue past this much.
 *
 * A burst — the socket unblocking after a stall — delivers a second of audio
 * at once, and scheduling all of it means playing a second behind the picture
 * from then on, for good. Live matters more than complete here, so the excess
 * is dropped and the stream re-seats itself against the clock.
 */
const MAX_QUEUE_SECONDS = 0.4;

/** Long enough not to click, short enough not to be heard as a fade. */
const STOP_FADE_SECONDS = 0.03;

export class RemoteAudio {
  #context: AudioContext | null = null;
  #gain: GainNode | null = null;
  #format: ScreenAudioFormat | null = null;
  /** Where on the context clock the next packet belongs. */
  #nextAt = 0;
  #dropped = 0;
  #played = 0;

  get running(): boolean {
    return this.#context !== null;
  }

  /** Packets thrown away to stay live, for the readout. */
  get dropped(): number {
    return this.#dropped;
  }

  /** Seconds of audio currently scheduled and not yet heard. */
  get buffered(): number {
    if (!this.#context) return 0;
    return Math.max(0, this.#nextAt - this.#context.currentTime);
  }

  /**
   * Must be called from a click.
   *
   * Every browser refuses to start an AudioContext otherwise, and refuses
   * silently — the context is created in state `suspended` and nothing is ever
   * heard. The Sound button is that click.
   */
  async start(): Promise<void> {
    if (this.#context) return;
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) throw new Error('This browser has no Web Audio.');
    const context = new Context();
    const gain = context.createGain();
    gain.connect(context.destination);
    this.#context = context;
    this.#gain = gain;
    this.#nextAt = 0;
    this.#dropped = 0;
    this.#played = 0;
    if (context.state === 'suspended') await context.resume();
  }

  /**
   * The stream's shape, which arrives before the samples do.
   *
   * A format change means a different device is playing — headphones going in
   * restarts the capture at the new endpoint's rate — so the schedule starts
   * again rather than continuing against a clock that no longer applies.
   */
  setFormat(format: ScreenAudioFormat | null): void {
    const changed =
      format?.rate !== this.#format?.rate || format?.channels !== this.#format?.channels;
    this.#format = format;
    if (changed) this.#nextAt = 0;
  }

  /**
   * One packet of interleaved s16le.
   *
   * @param pcm the payload, with the four-byte tag already removed
   */
  push(pcm: ArrayBuffer): void {
    const context = this.#context;
    const gain = this.#gain;
    const format = this.#format;
    if (!context || !gain || !format) return;
    if (context.state !== 'running') return;

    const { rate, channels } = format;
    if (!rate || !channels) return;

    const samples = new Int16Array(pcm);
    const frames = Math.floor(samples.length / channels);
    if (frames === 0) return;

    const now = context.currentTime;
    if (this.#nextAt > now + MAX_QUEUE_SECONDS) {
      this.#dropped += 1;
      return;
    }

    /*
     * The buffer is created at the *stream's* rate, not the context's, and the
     * two are routinely different — a 48 kHz desktop played through a 44.1 kHz
     * output. An AudioBufferSourceNode resamples for that itself, which is why
     * there is no resampler anywhere in this file or the capture.
     */
    const buffer = context.createBuffer(channels, frames, rate);
    for (let channel = 0; channel < channels; channel += 1) {
      const out = buffer.getChannelData(channel);
      for (let frame = 0; frame < frames; frame += 1) {
        out[frame] = samples[frame * channels + channel]! / 32768;
      }
    }

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);

    // Behind the clock means the stream ran dry — silence at the far end, or a
    // stall. Re-seat it a lead ahead rather than trying to catch up, which
    // would only schedule the packet in the past and play it immediately.
    if (this.#nextAt < now + 0.005) this.#nextAt = now + LEAD_SECONDS;
    source.start(this.#nextAt);
    this.#nextAt += buffer.duration;
    this.#played += 1;
  }

  /** Fade out and let go of the device. */
  stop(): void {
    const context = this.#context;
    const gain = this.#gain;
    this.#context = null;
    this.#gain = null;
    this.#format = null;
    this.#nextAt = 0;
    if (!context) return;

    // Cutting the context dead mid-buffer is a click, and a loud one. The ramp
    // is shorter than a packet, so nothing queued is really lost.
    try {
      gain?.gain.setValueAtTime(gain.gain.value, context.currentTime);
      gain?.gain.linearRampToValueAtTime(0, context.currentTime + STOP_FADE_SECONDS);
    } catch {
      /* the context may already be closing */
    }
    setTimeout(() => void context.close().catch(() => {}), STOP_FADE_SECONDS * 1000 + 20);
  }
}
