import { RnnoiseWorkletNode, loadRnnoise } from '@sapphi-red/web-noise-suppressor';
import rnnoiseWorkletUrl from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url';
import rnnoiseWasmUrl from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url';
import rnnoiseSimdWasmUrl from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url';

export interface NoiseFilterPipeline {
  audioContext: AudioContext;
  outputStream: MediaStream;
  monitorStream: MediaStream;
  monitorAnalyser: AnalyserNode;
  outputTrack: MediaStreamTrack;
  setEnabled: (enabled: boolean) => void;
  isEnabled: () => boolean;
  setGain: (gainPercent: number) => void;
  getGain: () => number;
  destroy: () => void;
}

const MIN_GAIN_PCT = 0;
const MAX_GAIN_PCT = 250;

function clampGainPercent(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 100;
  return Math.max(MIN_GAIN_PCT, Math.min(MAX_GAIN_PCT, value));
}

function createSoftLimiter(audioContext: AudioContext): DynamicsCompressorNode {
  const limiter = audioContext.createDynamicsCompressor();
  limiter.threshold.value = -3;
  limiter.knee.value = 6;
  limiter.ratio.value = 12;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.1;
  return limiter;
}

// Cache the wasm binary in memory so it's loaded only once across channel switches and mic tests
let cachedWasmBinary: ArrayBuffer | null = null;
let wasmLoadingPromise: Promise<ArrayBuffer> | null = null;

export async function getRnnoiseWasmBinary(): Promise<ArrayBuffer> {
  if (cachedWasmBinary) return cachedWasmBinary;
  if (wasmLoadingPromise) return wasmLoadingPromise;

  wasmLoadingPromise = (async () => {
    try {
      const binary = await loadRnnoise({
        url: rnnoiseWasmUrl,
        simdUrl: rnnoiseSimdWasmUrl,
      });
      cachedWasmBinary = binary;
      return binary;
    } catch (err) {
      console.error('[RNNoise] Failed to load WASM binary:', err);
      wasmLoadingPromise = null;
      throw err;
    }
  })();

  return wasmLoadingPromise;
}

export function isNoiseFilterSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.AudioContext !== 'undefined' &&
    typeof window.AudioWorkletNode !== 'undefined'
  );
}

/**
 * Creates a 48kHz audio pipeline with RNNoise noise suppression, adjustable microphone gain,
 * and a soft DynamicsCompressor limiter to prevent clipping when boosted (>100%).
 */
export async function createNoiseFilterPipeline(
  inputStream: MediaStream,
  initiallyEnabled: boolean = true,
  initialGainPercent: number = 100
): Promise<NoiseFilterPipeline> {
  const startGainPct = clampGainPercent(initialGainPercent);

  if (!isNoiseFilterSupported()) {
    console.warn('[RNNoise] AudioWorklet / Web Audio not supported, falling back to gain passthrough');
    return createPassthroughPipeline(inputStream, startGainPct);
  }

  try {
    const wasmBinary = await getRnnoiseWasmBinary();

    // 48000 Hz is required by RNNoise (10ms / 480-sample frames)
    const audioContext = new (window.AudioContext || (window as any).webkitAudioContext)({
      sampleRate: 48000,
      latencyHint: 'interactive',
    });

    if (audioContext.state === 'suspended') {
      await audioContext.resume().catch(() => {});
    }

    // Load the worklet processor into the AudioContext
    await audioContext.audioWorklet.addModule(rnnoiseWorkletUrl);

    // Audio graph:
    // inputStream -> sourceNode
    //    ├──> rnnoiseNode -> wetGainNode ──┐
    //    └──> dryGainNode ─────────────────┴──> mixBusNode -> micGainNode -> limiterNode
    //                                                                          ├──> destinationNode -> outputStream (to LiveKit)
    //                                                                          └──> monitorGainNode -> monitorAnalyser -> monitorDestination
    const sourceNode = audioContext.createMediaStreamSource(inputStream);
    const rnnoiseNode = new RnnoiseWorkletNode(audioContext, {
      maxChannels: 1,
      wasmBinary,
    });

    const wetGainNode = audioContext.createGain();
    wetGainNode.channelCount = 1;
    wetGainNode.channelCountMode = 'explicit';

    const dryGainNode = audioContext.createGain();
    dryGainNode.channelCount = 1;
    dryGainNode.channelCountMode = 'explicit';

    const mixBusNode = audioContext.createGain();
    mixBusNode.channelCount = 1;
    mixBusNode.channelCountMode = 'explicit';
    mixBusNode.gain.value = 1.0;

    const micGainNode = audioContext.createGain();
    micGainNode.channelCount = 1;
    micGainNode.channelCountMode = 'explicit';
    let currentGainPct = startGainPct;
    micGainNode.gain.value = currentGainPct / 100;

    const limiterNode = createSoftLimiter(audioContext);

    const destinationNode = audioContext.createMediaStreamDestination();
    destinationNode.channelCount = 1;
    destinationNode.channelCountMode = 'explicit';

    const monitorGainNode = audioContext.createGain();
    monitorGainNode.channelCount = 1;
    monitorGainNode.channelCountMode = 'explicit';

    const monitorAnalyser = audioContext.createAnalyser();
    monitorAnalyser.fftSize = 1024;
    monitorAnalyser.smoothingTimeConstant = 0.2;

    const monitorDestination = audioContext.createMediaStreamDestination();
    monitorDestination.channelCount = 1;
    monitorDestination.channelCountMode = 'explicit';

    // Setup initial RNNoise wet/dry gains
    let isEnabled = initiallyEnabled;
    wetGainNode.gain.value = isEnabled ? 1.0 : 0.0;
    dryGainNode.gain.value = isEnabled ? 0.0 : 1.0;

    // Connect graph
    sourceNode.connect(rnnoiseNode);
    rnnoiseNode.connect(wetGainNode);
    wetGainNode.connect(mixBusNode);

    sourceNode.connect(dryGainNode);
    dryGainNode.connect(mixBusNode);

    mixBusNode.connect(micGainNode);
    micGainNode.connect(limiterNode);

    limiterNode.connect(destinationNode);
    limiterNode.connect(monitorGainNode);

    monitorGainNode.connect(monitorAnalyser);
    monitorGainNode.connect(monitorDestination);

    const outputStream = destinationNode.stream;
    const monitorStream = monitorDestination.stream;
    const outputTrack = outputStream.getAudioTracks()[0];

    const setEnabled = (enabled: boolean) => {
      if (isEnabled === enabled) return;
      isEnabled = enabled;

      const now = audioContext.currentTime;
      const fadeTime = 0.02; // 20ms smooth crossfade

      if (enabled) {
        dryGainNode.gain.cancelScheduledValues(now);
        wetGainNode.gain.cancelScheduledValues(now);
        dryGainNode.gain.setValueAtTime(dryGainNode.gain.value, now);
        wetGainNode.gain.setValueAtTime(wetGainNode.gain.value, now);
        dryGainNode.gain.linearRampToValueAtTime(0.0, now + fadeTime);
        wetGainNode.gain.linearRampToValueAtTime(1.0, now + fadeTime);
        console.log('[RNNoise] 🟢 Suppression du bruit IA activée (48kHz)');
      } else {
        dryGainNode.gain.cancelScheduledValues(now);
        wetGainNode.gain.cancelScheduledValues(now);
        dryGainNode.gain.setValueAtTime(dryGainNode.gain.value, now);
        wetGainNode.gain.setValueAtTime(wetGainNode.gain.value, now);
        dryGainNode.gain.linearRampToValueAtTime(1.0, now + fadeTime);
        wetGainNode.gain.linearRampToValueAtTime(0.0, now + fadeTime);
        console.log('[RNNoise] ⚪ Suppression du bruit IA désactivée (Direct/Bypass)');
      }
    };

    const setGain = (gainPercent: number) => {
      const clamped = clampGainPercent(gainPercent);
      currentGainPct = clamped;
      const linearGain = clamped / 100;
      const now = audioContext.currentTime;
      micGainNode.gain.cancelScheduledValues(now);
      micGainNode.gain.setTargetAtTime(linearGain, now, 0.015);
    };

    const destroy = () => {
      try {
        sourceNode.disconnect();
        if (typeof (rnnoiseNode as any).destroy === 'function') {
          rnnoiseNode.destroy();
        }
        rnnoiseNode.disconnect();
        wetGainNode.disconnect();
        dryGainNode.disconnect();
        mixBusNode.disconnect();
        micGainNode.disconnect();
        limiterNode.disconnect();
        destinationNode.disconnect();
        monitorGainNode.disconnect();
        monitorAnalyser.disconnect();
        monitorDestination.disconnect();
        if (audioContext.state !== 'closed') {
          audioContext.close().catch(() => {});
        }
      } catch (e) {
        console.warn('[RNNoise] Error destroying pipeline:', e);
      }
    };

    return {
      audioContext,
      outputStream,
      monitorStream,
      monitorAnalyser,
      outputTrack,
      setEnabled,
      isEnabled: () => isEnabled,
      setGain,
      getGain: () => currentGainPct,
      destroy,
    };
  } catch (err) {
    console.error('[RNNoise] Error creating noise filter pipeline, falling back to passthrough:', err);
    return createPassthroughPipeline(inputStream, startGainPct);
  }
}

function createPassthroughPipeline(
  inputStream: MediaStream,
  initialGainPercent: number = 100
): NoiseFilterPipeline {
  let isEnabled = false;
  let currentGainPct = clampGainPercent(initialGainPercent);
  const dummyCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
  if (dummyCtx.state === 'suspended') {
    dummyCtx.resume().catch(() => {});
  }

  const sourceNode = dummyCtx.createMediaStreamSource(inputStream);
  const micGainNode = dummyCtx.createGain();
  micGainNode.channelCount = 1;
  micGainNode.channelCountMode = 'explicit';
  micGainNode.gain.value = currentGainPct / 100;

  const limiterNode = createSoftLimiter(dummyCtx);
  const destinationNode = dummyCtx.createMediaStreamDestination();
  destinationNode.channelCount = 1;
  destinationNode.channelCountMode = 'explicit';

  const monitorAnalyser = dummyCtx.createAnalyser();
  monitorAnalyser.fftSize = 1024;
  monitorAnalyser.smoothingTimeConstant = 0.2;

  const monitorDestination = dummyCtx.createMediaStreamDestination();
  monitorDestination.channelCount = 1;
  monitorDestination.channelCountMode = 'explicit';

  sourceNode.connect(micGainNode);
  micGainNode.connect(limiterNode);
  limiterNode.connect(destinationNode);
  limiterNode.connect(monitorAnalyser);
  monitorAnalyser.connect(monitorDestination);

  const outputStream = destinationNode.stream;
  const monitorStream = monitorDestination.stream;
  const outputTrack = outputStream.getAudioTracks()[0] || inputStream.getAudioTracks()[0];

  return {
    audioContext: dummyCtx,
    outputStream,
    monitorStream,
    monitorAnalyser,
    outputTrack,
    setEnabled: (enabled: boolean) => {
      isEnabled = enabled;
    },
    isEnabled: () => isEnabled,
    setGain: (gainPercent: number) => {
      const clamped = clampGainPercent(gainPercent);
      currentGainPct = clamped;
      const now = dummyCtx.currentTime;
      micGainNode.gain.cancelScheduledValues(now);
      micGainNode.gain.setTargetAtTime(clamped / 100, now, 0.015);
    },
    getGain: () => currentGainPct,
    destroy: () => {
      try {
        sourceNode.disconnect();
        micGainNode.disconnect();
        limiterNode.disconnect();
        destinationNode.disconnect();
        monitorAnalyser.disconnect();
        monitorDestination.disconnect();
      } catch {}
      monitorStream.getTracks().forEach((t) => t.stop());
      outputStream.getTracks().forEach((t) => t.stop());
      if (dummyCtx.state !== 'closed') {
        dummyCtx.close().catch(() => {});
      }
    },
  };
}
