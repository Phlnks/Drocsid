import type { RemoteAudioTrack } from 'livekit-client';
import i18n from '../../i18n';
import socket from '../socket';
import { useAppStore, type ActiveVoiceRecording, type VoiceParticipant } from '../../store/appStore';
import { patchWebmDuration } from '../video/webmRingBuffer';

const RING_BUFFER_SECONDS = 120;
const EXPORT_WAV_SAMPLE_RATE = 16000;
const SESSION_BITRATE_BPS = 32000;
const SESSION_TIMESLICE_MS = 2000;
const SESSION_WARNING_MS = 55 * 60 * 1000;
const SESSION_AUTO_STOP_MS = 60 * 60 * 1000;
const MAX_PREVIEW_BLOB_BYTES = 22 * 1024 * 1024;
const MIN_CLIP_DURATION_SEC = 0.5;
const SOCKET_ACK_TIMEOUT_MS = 6000;

export const MAX_CHAT_CLIP_BYTES = 20 * 1024 * 1024;

export interface ClipEngineContext {
  channelId: string | null;
  serverId: string | null;
  clipsAllowed: boolean;
  bufferEnabled: boolean;
  localOptOut: boolean;
  localMuted: boolean;
  localDeafened: boolean;
  localPttBlocked: boolean;
  userId: string | null;
  userName: string;
}

interface RemoteSourceEntry {
  trackId: string;
  source: MediaStreamAudioSourceNode;
  gain: GainNode;
}

const WORKLET_PROCESSOR_NAME = 'drocsid-clip-ring-capture';
const WORKLET_CODE = `
class DrocsidClipRingCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.enabled = true;
    this.blockSize = 4096;
    this.buffer = new Int16Array(this.blockSize);
    this.offset = 0;
    this.port.onmessage = (event) => {
      const data = event.data;
      if (data && typeof data.enabled === 'boolean') {
        this.enabled = data.enabled;
        if (!this.enabled) {
          this.offset = 0;
        }
      }
    };
  }

  process(inputs) {
    if (!this.enabled) return true;
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channelCount = input.length;
    const firstChannel = input[0];
    if (!firstChannel || firstChannel.length === 0) return true;
    const frames = firstChannel.length;

    for (let i = 0; i < frames; i++) {
      let sum = 0;
      for (let c = 0; c < channelCount; c++) {
        sum += input[c][i] || 0;
      }
      let sample = sum / channelCount;
      if (sample > 1) sample = 1;
      else if (sample < -1) sample = -1;
      this.buffer[this.offset++] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;

      if (this.offset >= this.blockSize) {
        const out = this.buffer;
        this.port.postMessage(out, [out.buffer]);
        this.buffer = new Int16Array(this.blockSize);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('${WORKLET_PROCESSOR_NAME}', DrocsidClipRingCapture);
`;

function isElectronEnv(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return navigator.userAgent.toLowerCase().includes('electron') && Boolean(window.electron);
}

export function formatClipTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

export function formatClipDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatClipBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb < 10 ? 1 : 2)} MB`;
}

function downsampleInt16(input: Int16Array, fromRate: number, toRate: number): Int16Array {
  if (fromRate === toRate || input.length === 0) {
    return input.slice();
  }
  const ratio = fromRate / toRate;
  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const output = new Int16Array(outputLength);

  if (Number.isInteger(ratio)) {
    const step = ratio;
    for (let i = 0; i < outputLength; i++) {
      let acc = 0;
      const start = i * step;
      for (let j = 0; j < step; j++) {
        acc += input[start + j] || 0;
      }
      output[i] = Math.round(acc / step);
    }
    return output;
  }

  for (let i = 0; i < outputLength; i++) {
    const srcIdx = i * ratio;
    const idx0 = Math.floor(srcIdx);
    const idx1 = Math.min(input.length - 1, idx0 + 1);
    const frac = srcIdx - idx0;
    const sample = input[idx0] * (1 - frac) + input[idx1] * frac;
    output[i] = Math.max(-32768, Math.min(32767, Math.round(sample)));
  }
  return output;
}

export function encodeInt16PcmToWav(pcm: Int16Array, sampleRate: number): Uint8Array {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = pcm.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const outBytes = new Uint8Array(buffer);
  outBytes.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 44);
  return outBytes;
}

export function encodePcmRangeToWav(
  pcm: Int16Array,
  sampleRate: number,
  startSec: number,
  endSec: number
): { wavBytes: Uint8Array; blob: Blob; durationSec: number } {
  const totalSec = pcm.length / sampleRate;
  const clampedStart = Math.max(0, Math.min(totalSec, startSec));
  const clampedEnd = Math.max(clampedStart + 0.1, Math.min(totalSec, endSec));
  const startSample = Math.max(0, Math.floor(clampedStart * sampleRate));
  const endSample = Math.min(pcm.length, Math.max(startSample + 1, Math.floor(clampedEnd * sampleRate)));
  const slice = pcm.subarray(startSample, endSample);
  const wavBytes = encodeInt16PcmToWav(slice, sampleRate);
  const blob = new Blob([wavBytes.slice()], { type: 'audio/wav' });
  return {
    wavBytes,
    blob,
    durationSec: slice.length / sampleRate,
  };
}

function chooseSessionMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // ignore unsupported check errors
    }
  }
  return '';
}

class VoiceClipEngine {
  private audioContext: AudioContext | null = null;
  private mixBus: GainNode | null = null;
  private mixDestination: MediaStreamAudioDestinationNode | null = null;
  private silentSinkGain: GainNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletBlobUrl: string | null = null;
  private initializingPromise: Promise<void> | null = null;

  private remoteSources = new Map<string, RemoteSourceEntry>();
  private localSource: { trackId: string; source: MediaStreamAudioSourceNode; gain: GainNode } | null = null;
  private lastRemoteTracks: Map<string, RemoteAudioTrack> = new Map();
  private lastParticipants: VoiceParticipant[] = [];
  private lastLocalStream: MediaStream | null = null;

  // Ring buffer (mono Int16 PCM)
  private ringBuffer: Int16Array | null = null;
  private ringCapacity = 0;
  private ringWriteIndex = 0;
  private ringTotalSamples = 0;
  private bufferReadyEmitted = false;

  // Context state
  private context: ClipEngineContext = {
    channelId: null,
    serverId: null,
    clipsAllowed: false,
    bufferEnabled: true,
    localOptOut: false,
    localMuted: false,
    localDeafened: false,
    localPttBlocked: false,
    userId: null,
    userName: 'Utilisateur',
  };

  // Active 1h session recording state
  private sessionRecorder: MediaRecorder | null = null;
  private sessionStreamId: string | null = null;
  private sessionFileName = '';
  private sessionFilePath = '';
  private sessionDirectory = '';
  private sessionChannelId: string | null = null;
  private sessionServerId: string | null = null;
  private sessionStartedAtMs = 0;
  private sessionMimeType = 'audio/webm;codecs=opus';
  private sessionWriteQueue: Promise<void> = Promise.resolve();
  private sessionBytesWritten = 0;
  private sessionChunks: Blob[] = [];
  private sessionChunksOverflow = false;
  private sessionWarningTimer: number | null = null;
  private sessionAutoStopTimer: number | null = null;
  private isStartingSession = false;
  private isStoppingSession = false;
  private isCapturingClip = false;
  private externalMixConsumer = false;

  private getSampleRate(): number {
    return this.audioContext?.sampleRate || 48000;
  }

  private isAudioGraphNeeded(): boolean {
    if (!isElectronEnv()) return false;
    if (!this.context.channelId || !this.context.serverId || !this.context.clipsAllowed) return false;
    return this.context.bufferEnabled || this.isSessionActive() || this.externalMixConsumer;
  }

  public async ensureVoiceMixStream(): Promise<MediaStream | null> {
    if (!isElectronEnv()) return null;
    if (!this.context.channelId || !this.context.serverId || !this.context.clipsAllowed) return null;
    this.externalMixConsumer = true;
    const ready = await this.ensureGraphInitialized();
    if (!ready || !this.mixDestination) return null;
    this.applyLocalStream();
    this.applyRemoteTracks();
    return this.mixDestination.stream;
  }

  public setExternalMixConsumer(active: boolean): void {
    if (this.externalMixConsumer === active) return;
    this.externalMixConsumer = active;
    if (!active && !this.isAudioGraphNeeded() && this.audioContext) {
      this.teardownGraph();
    }
  }

  public isSessionActive(): boolean {
    return Boolean(this.sessionRecorder || this.sessionStreamId || this.isStartingSession);
  }

  private async ensureGraphInitialized(): Promise<boolean> {
    if (!isElectronEnv()) return false;
    if (this.audioContext && this.mixBus && this.mixDestination) {
      if (this.audioContext.state === 'suspended') {
        try {
          await this.audioContext.resume();
        } catch {
          // ignore autoplay resume warnings
        }
      }
      return true;
    }

    if (this.initializingPromise) {
      await this.initializingPromise;
      return Boolean(this.audioContext && this.mixBus && this.mixDestination);
    }

    this.initializingPromise = (async () => {
      try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        const ctx: AudioContext = new AudioCtx({ sampleRate: 48000 });
        const mixBus = ctx.createGain();
        mixBus.gain.value = 1.0;

        const mixDestination = ctx.createMediaStreamDestination();
        mixBus.connect(mixDestination);

        // Silent sink keeps AudioWorklet running continuously without double-playing audio
        const silentSinkGain = ctx.createGain();
        silentSinkGain.gain.value = 0;
        mixBus.connect(silentSinkGain);
        silentSinkGain.connect(ctx.destination);

        this.audioContext = ctx;
        this.mixBus = mixBus;
        this.mixDestination = mixDestination;
        this.silentSinkGain = silentSinkGain;

        const actualRate = ctx.sampleRate || 48000;
        this.ringCapacity = actualRate * RING_BUFFER_SECONDS;
        this.ringBuffer = new Int16Array(this.ringCapacity);
        this.ringWriteIndex = 0;
        this.ringTotalSamples = 0;
        this.bufferReadyEmitted = false;

        if (ctx.audioWorklet) {
          const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
          this.workletBlobUrl = URL.createObjectURL(blob);
          await ctx.audioWorklet.addModule(this.workletBlobUrl);

          const workletNode = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME, {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
          });

          workletNode.port.onmessage = (event) => {
            if (!this.context.bufferEnabled || !this.context.clipsAllowed || !this.context.channelId) {
              return;
            }
            const chunk = event.data;
            if (chunk instanceof Int16Array) {
              this.pushPcmSamples(chunk);
            }
          };

          workletNode.port.postMessage({ enabled: this.context.bufferEnabled });
          mixBus.connect(workletNode);
          workletNode.connect(silentSinkGain);
          this.workletNode = workletNode;
        } else {
          console.warn('[VoiceClipEngine] AudioWorklet not available; ring buffer disabled');
        }

        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => {});
        }

        // Re-apply latest streams & participants now that the graph exists
        this.applyLocalStream();
        this.applyRemoteTracks();
      } catch (err) {
        console.error('[VoiceClipEngine] Failed to initialize audio graph:', err);
        this.teardownGraph();
      } finally {
        this.initializingPromise = null;
      }
    })();

    await this.initializingPromise;
    return Boolean(this.audioContext && this.mixBus && this.mixDestination);
  }

  private pushPcmSamples(chunk: Int16Array): void {
    if (!this.ringBuffer || this.ringCapacity <= 0 || chunk.length === 0) return;

    const cap = this.ringCapacity;
    const len = chunk.length;
    if (len >= cap) {
      this.ringBuffer.set(chunk.subarray(len - cap), 0);
      this.ringWriteIndex = 0;
      this.ringTotalSamples = cap;
    } else {
      const remaining = cap - this.ringWriteIndex;
      if (len <= remaining) {
        this.ringBuffer.set(chunk, this.ringWriteIndex);
        this.ringWriteIndex = (this.ringWriteIndex + len) % cap;
      } else {
        this.ringBuffer.set(chunk.subarray(0, remaining), this.ringWriteIndex);
        this.ringBuffer.set(chunk.subarray(remaining), 0);
        this.ringWriteIndex = len - remaining;
      }
      this.ringTotalSamples = Math.min(cap, this.ringTotalSamples + len);
    }

    const ready = this.ringTotalSamples >= Math.floor(this.getSampleRate() * MIN_CLIP_DURATION_SEC);
    if (ready !== this.bufferReadyEmitted) {
      this.bufferReadyEmitted = ready;
      useAppStore.getState().setAudioClipBufferReady(ready);
    }
  }

  private resetRingBuffer(): void {
    this.ringWriteIndex = 0;
    this.ringTotalSamples = 0;
    if (this.ringBuffer) {
      this.ringBuffer.fill(0);
    }
    if (this.bufferReadyEmitted) {
      this.bufferReadyEmitted = false;
      useAppStore.getState().setAudioClipBufferReady(false);
    }
  }

  private snapshotRingBuffer(): { pcm: Int16Array; sampleRate: number } | null {
    if (!this.ringBuffer || this.ringTotalSamples <= 0) return null;
    const sampleRate = this.getSampleRate();
    const total = this.ringTotalSamples;
    const cap = this.ringCapacity;
    const ordered = new Int16Array(total);

    if (total < cap) {
      ordered.set(this.ringBuffer.subarray(0, total), 0);
    } else {
      const tailLen = cap - this.ringWriteIndex;
      ordered.set(this.ringBuffer.subarray(this.ringWriteIndex, cap), 0);
      ordered.set(this.ringBuffer.subarray(0, this.ringWriteIndex), tailLen);
    }
    return { pcm: ordered, sampleRate };
  }

  private updateLocalGain(): void {
    if (!this.localSource) return;
    const mutedForClip =
      this.context.localOptOut ||
      this.context.localMuted ||
      this.context.localDeafened ||
      this.context.localPttBlocked;
    this.localSource.gain.gain.value = mutedForClip ? 0 : 1;
  }

  private applyLocalStream(): void {
    if (!this.audioContext || !this.mixBus) return;
    const stream = this.lastLocalStream;
    const audioTrack = stream?.getAudioTracks().find((t) => t.readyState === 'live') || null;

    if (!audioTrack) {
      if (this.localSource) {
        try {
          this.localSource.source.disconnect();
          this.localSource.gain.disconnect();
        } catch {
          // ignore disconnect errors
        }
        this.localSource = null;
      }
      return;
    }

    if (this.localSource && this.localSource.trackId === audioTrack.id) {
      this.updateLocalGain();
      return;
    }

    if (this.localSource) {
      try {
        this.localSource.source.disconnect();
        this.localSource.gain.disconnect();
      } catch {
        // ignore
      }
      this.localSource = null;
    }

    try {
      const wrappedStream = new MediaStream([audioTrack]);
      const source = this.audioContext.createMediaStreamSource(wrappedStream);
      const gain = this.audioContext.createGain();
      source.connect(gain);
      gain.connect(this.mixBus);
      this.localSource = { trackId: audioTrack.id, source, gain };
      this.updateLocalGain();
    } catch (err) {
      console.warn('[VoiceClipEngine] Failed to attach local stream:', err);
    }
  }

  private isParticipantOptedOut(userId: string): boolean {
    const p = this.lastParticipants.find((item) => item.id === userId);
    return Boolean(p?.clipsOptOut);
  }

  private applyRemoteTracks(): void {
    if (!this.audioContext || !this.mixBus) return;

    const activeIds = new Set<string>();

    this.lastRemoteTracks.forEach((track, uid) => {
      if (!track || uid === this.context.userId || uid.endsWith('-appaudio')) return;
      const mediaTrack = track.mediaStreamTrack;
      if (!mediaTrack || mediaTrack.readyState === 'ended') return;

      activeIds.add(uid);
      const optedOut = this.isParticipantOptedOut(uid);
      const existing = this.remoteSources.get(uid);

      if (existing && existing.trackId === mediaTrack.id) {
        existing.gain.gain.value = optedOut ? 0 : 1;
        return;
      }

      if (existing) {
        try {
          existing.source.disconnect();
          existing.gain.disconnect();
        } catch {
          // ignore
        }
        this.remoteSources.delete(uid);
      }

      try {
        const wrappedStream = new MediaStream([mediaTrack]);
        const source = this.audioContext!.createMediaStreamSource(wrappedStream);
        const gain = this.audioContext!.createGain();
        gain.gain.value = optedOut ? 0 : 1;
        source.connect(gain);
        gain.connect(this.mixBus!);
        this.remoteSources.set(uid, { trackId: mediaTrack.id, source, gain });
      } catch (err) {
        console.warn('[VoiceClipEngine] Failed to attach remote track for', uid, err);
      }
    });

    // Remove departed tracks
    for (const [uid, entry] of this.remoteSources.entries()) {
      if (!activeIds.has(uid)) {
        try {
          entry.source.disconnect();
          entry.gain.disconnect();
        } catch {
          // ignore
        }
        this.remoteSources.delete(uid);
      }
    }
  }

  private teardownGraph(): void {
    this.remoteSources.forEach((entry) => {
      try {
        entry.source.disconnect();
        entry.gain.disconnect();
      } catch {
        // ignore
      }
    });
    this.remoteSources.clear();

    if (this.localSource) {
      try {
        this.localSource.source.disconnect();
        this.localSource.gain.disconnect();
      } catch {
        // ignore
      }
      this.localSource = null;
    }

    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null;
        this.workletNode.disconnect();
      } catch {
        // ignore
      }
      this.workletNode = null;
    }

    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl);
      this.workletBlobUrl = null;
    }

    if (this.mixDestination) {
      try {
        this.mixDestination.disconnect();
      } catch {
        // ignore
      }
      this.mixDestination = null;
    }

    if (this.mixBus) {
      try {
        this.mixBus.disconnect();
      } catch {
        // ignore
      }
      this.mixBus = null;
    }

    if (this.silentSinkGain) {
      try {
        this.silentSinkGain.disconnect();
      } catch {
        // ignore
      }
      this.silentSinkGain = null;
    }

    if (this.audioContext) {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }

    this.ringBuffer = null;
    this.ringCapacity = 0;
    this.resetRingBuffer();
  }

  public updateContext(next: ClipEngineContext): void {
    if (!isElectronEnv()) return;

    const prev = this.context;
    const channelChanged = prev.channelId !== next.channelId || prev.serverId !== next.serverId;
    const clipsDisabledNow = prev.clipsAllowed && !next.clipsAllowed;
    const bufferToggledOff = prev.bufferEnabled && !next.bufferEnabled;

    this.context = { ...next };

    if ((channelChanged || clipsDisabledNow) && this.isSessionActive()) {
      void this.stopSessionRecording({
        reason: clipsDisabledNow ? 'permission_revoked' : 'channel_changed',
      });
    }

    if (channelChanged || clipsDisabledNow || !next.channelId || !next.serverId || !next.clipsAllowed) {
      this.resetRingBuffer();
    }

    if (bufferToggledOff) {
      this.resetRingBuffer();
    }

    if (this.workletNode) {
      this.workletNode.port.postMessage({
        enabled: next.bufferEnabled && next.clipsAllowed && Boolean(next.channelId) && Boolean(next.serverId),
      });
    }

    if (!this.isAudioGraphNeeded()) {
      if (this.audioContext && !this.isSessionActive()) {
        this.teardownGraph();
      }
      return;
    }

    void this.ensureGraphInitialized().then((ready) => {
      if (!ready) return;
      this.updateLocalGain();
      this.applyRemoteTracks();
    });
  }

  public syncRemoteTracks(
    remoteTracks: Map<string, RemoteAudioTrack>,
    participants: VoiceParticipant[]
  ): void {
    if (!isElectronEnv()) return;
    this.lastRemoteTracks = new Map(remoteTracks);
    this.lastParticipants = participants;
    if (this.audioContext && this.mixBus) {
      this.applyRemoteTracks();
    }
  }

  public syncLocalStream(stream: MediaStream | null): void {
    if (!isElectronEnv()) return;
    this.lastLocalStream = stream;
    if (this.audioContext && this.mixBus) {
      this.applyLocalStream();
    }
  }

  public async captureAudioClip(): Promise<boolean> {
    if (!isElectronEnv() || !window.electron?.saveClipFile) return false;
    if (this.isCapturingClip) return false;

    const store = useAppStore.getState();
    const { channelId, serverId, clipsAllowed, bufferEnabled } = this.context;

    if (!channelId || !serverId) {
      store.addNotification(
        i18n.t('clips.onlyInServerVoice', 'Les clips audio sont disponibles uniquement dans les salons vocaux de serveur.'),
        'info'
      );
      return false;
    }

    if (!clipsAllowed) {
      store.addNotification(
        i18n.t('clips.disabledHere', 'Les clips sont désactivés pour ce serveur ou ce salon.'),
        'info'
      );
      return false;
    }

    if (!bufferEnabled) {
      store.addNotification(
        i18n.t('clips.bufferDisabledNotice', 'Activez le tampon audio (2 min) dans Paramètres → Clips pour créer un clip rétroactif.'),
        'info'
      );
      return false;
    }

    const snap = this.snapshotRingBuffer();
    if (!snap || snap.pcm.length < Math.floor(snap.sampleRate * MIN_CLIP_DURATION_SEC)) {
      store.addNotification(
        i18n.t('clips.tooShort', 'Pas encore assez d’audio en mémoire pour créer un clip.'),
        'info'
      );
      return false;
    }

    this.isCapturingClip = true;
    try {
      const pcm16k = downsampleInt16(snap.pcm, snap.sampleRate, EXPORT_WAV_SAMPLE_RATE);
      const durationSec = pcm16k.length / EXPORT_WAV_SAMPLE_RATE;
      const wavBytes = encodeInt16PcmToWav(pcm16k, EXPORT_WAV_SAMPLE_RATE);
      const fileName = `drocsid-clip-${formatClipTimestamp()}.wav`;

      const saveRes = await window.electron.saveClipFile({
        fileName,
        buffer: wavBytes,
      });

      if (!saveRes?.ok || !saveRes.filePath) {
        store.addNotification(
          i18n.t('clips.saveFailed', 'Impossible d’enregistrer le clip localement.'),
          'error'
        );
        return false;
      }

      const blob = new Blob([wavBytes.slice()], { type: 'audio/wav' });
      store.setPendingClip({
        id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        kind: 'audio-clip',
        fileName,
        filePath: saveRes.filePath,
        directory: saveRes.directory || '',
        blob,
        sizeBytes: saveRes.size || wavBytes.byteLength,
        durationSec,
        serverId,
        channelId,
        createdAt: Date.now(),
        pcmSnapshot: pcm16k,
        pcmSampleRate: EXPORT_WAV_SAMPLE_RATE,
      });

      if (saveRes.fellBack) {
        store.addNotification(
          i18n.t('settings.clips.folderFallback', 'Le dossier configuré est inaccessible. Le dossier par défaut a été utilisé.'),
          'info'
        );
      }
      return true;
    } catch (err) {
      console.error('[VoiceClipEngine] captureAudioClip failed:', err);
      store.addNotification(
        i18n.t('clips.saveFailed', 'Impossible d’enregistrer le clip localement.'),
        'error'
      );
      return false;
    } finally {
      this.isCapturingClip = false;
    }
  }

  private emitStartRecordingAck(channelId: string, userName: string): Promise<{
    ok: boolean;
    error?: string;
    recording?: ActiveVoiceRecording | null;
  }> {
    return new Promise((resolve) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, error: 'timeout' });
      }, SOCKET_ACK_TIMEOUT_MS);

      socket.emit('start-voice-recording', { channelId, userName }, (response: any) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(response || { ok: false, error: 'unknown' });
      });
    });
  }

  private clearSessionTimers(): void {
    if (this.sessionWarningTimer !== null) {
      window.clearTimeout(this.sessionWarningTimer);
      this.sessionWarningTimer = null;
    }
    if (this.sessionAutoStopTimer !== null) {
      window.clearTimeout(this.sessionAutoStopTimer);
      this.sessionAutoStopTimer = null;
    }
  }

  public async startSessionRecording(options?: {
    channelId?: string;
    serverId?: string;
    userName?: string;
  }): Promise<boolean> {
    if (!isElectronEnv() || !window.electron?.startClipStreamWrite) return false;
    if (this.isSessionActive()) return false;

    const store = useAppStore.getState();
    const channelId = options?.channelId || this.context.channelId;
    const serverId = options?.serverId || this.context.serverId;
    const userName = options?.userName || this.context.userName || 'Utilisateur';

    if (!channelId || !serverId) {
      store.addNotification(
        i18n.t('clips.onlyInServerVoice', 'Les clips audio sont disponibles uniquement dans les salons vocaux de serveur.'),
        'info'
      );
      return false;
    }

    if (!this.context.clipsAllowed) {
      store.addNotification(
        i18n.t('clips.disabledHere', 'Les clips sont désactivés pour ce serveur ou ce salon.'),
        'info'
      );
      return false;
    }

    if (typeof MediaRecorder === 'undefined') {
      store.addNotification(
        i18n.t('clips.recorderUnavailable', 'L’enregistrement audio n’est pas disponible sur cet appareil.'),
        'error'
      );
      return false;
    }

    this.isStartingSession = true;
    try {
      const ack = await this.emitStartRecordingAck(channelId, userName);
      if (!ack.ok) {
        if (ack.error === 'already_recording') {
          store.addNotification(
            i18n.t('clips.alreadyRecording', {
              name: ack.recording?.userName || '...',
              defaultValue: '{{name}} enregistre déjà ce salon vocal.',
            }),
            'info'
          );
        } else if (ack.error === 'forbidden') {
          store.addNotification(
            i18n.t('clips.disabledHere', 'Les clips sont désactivés pour ce serveur ou ce salon.'),
            'info'
          );
        } else {
          store.addNotification(
            i18n.t('clips.sessionStartFailed', 'Impossible de démarrer l’enregistrement de la session.'),
            'error'
          );
        }
        return false;
      }

      const graphReady = await this.ensureGraphInitialized();
      if (!graphReady || !this.mixDestination) {
        socket.emit('stop-voice-recording', { channelId });
        store.addNotification(
          i18n.t('clips.sessionStartFailed', 'Impossible de démarrer l’enregistrement de la session.'),
          'error'
        );
        return false;
      }

      // Ensure mixer has the latest tracks
      this.applyLocalStream();
      this.applyRemoteTracks();

      const mimeType = chooseSessionMimeType();
      const ext = mimeType.includes('ogg') ? 'ogg' : 'webm';
      const fileName = `drocsid-session-${formatClipTimestamp()}.${ext}`;

      const streamRes = await window.electron.startClipStreamWrite({ fileName });
      if (!streamRes?.ok || !streamRes.streamId) {
        socket.emit('stop-voice-recording', { channelId });
        store.addNotification(
          i18n.t('clips.saveFailed', 'Impossible d’enregistrer le clip localement.'),
          'error'
        );
        return false;
      }

      this.sessionMimeType = mimeType || 'audio/webm';
      this.sessionStreamId = streamRes.streamId;
      this.sessionFileName = fileName;
      this.sessionFilePath = streamRes.filePath || '';
      this.sessionDirectory = streamRes.directory || '';
      this.sessionChannelId = channelId;
      this.sessionServerId = serverId;
      this.sessionStartedAtMs = Date.now();
      this.sessionBytesWritten = 0;
      this.sessionChunks = [];
      this.sessionChunksOverflow = false;
      this.sessionWriteQueue = Promise.resolve();

      const recorderOptions: MediaRecorderOptions = {
        audioBitsPerSecond: SESSION_BITRATE_BPS,
      };
      if (mimeType) recorderOptions.mimeType = mimeType;

      const recorder = new MediaRecorder(this.mixDestination.stream, recorderOptions);
      this.sessionRecorder = recorder;

      recorder.ondataavailable = (event) => {
        if (!event.data || event.data.size === 0) return;
        const activeStreamId = this.sessionStreamId;
        if (!activeStreamId || !window.electron?.writeClipStreamChunk) return;

        if (!this.sessionChunksOverflow) {
          if (this.sessionBytesWritten + event.data.size <= MAX_PREVIEW_BLOB_BYTES) {
            this.sessionChunks.push(event.data);
          } else {
            this.sessionChunks = [];
            this.sessionChunksOverflow = true;
          }
        }
        this.sessionBytesWritten += event.data.size;

        const blob = event.data;
        this.sessionWriteQueue = this.sessionWriteQueue
          .then(async () => {
            const buf = await blob.arrayBuffer();
            await window.electron?.writeClipStreamChunk?.({
              streamId: activeStreamId,
              chunk: buf,
            });
          })
          .catch((err) => {
            console.error('[VoiceClipEngine] Stream chunk write failed:', err);
          });
      };

      recorder.onerror = (event) => {
        console.error('[VoiceClipEngine] MediaRecorder error:', event);
        void this.stopSessionRecording({ reason: 'error' });
      };

      recorder.start(SESSION_TIMESLICE_MS);
      store.setIsSessionRecordingLocal(true);

      this.clearSessionTimers();
      this.sessionWarningTimer = window.setTimeout(() => {
        useAppStore.getState().addNotification(
          i18n.t(
            'clips.sessionWarning55',
            'Enregistrement actif depuis 55 minutes : arrêt automatique dans 5 minutes.'
          ),
          'info'
        );
      }, SESSION_WARNING_MS);

      this.sessionAutoStopTimer = window.setTimeout(() => {
        void this.stopSessionRecording({ reason: 'max_duration' });
      }, SESSION_AUTO_STOP_MS);

      return true;
    } catch (err) {
      console.error('[VoiceClipEngine] startSessionRecording failed:', err);
      if (this.sessionChannelId || channelId) {
        socket.emit('stop-voice-recording', { channelId: this.sessionChannelId || channelId });
      }
      if (this.sessionStreamId) {
        void window.electron?.finishClipStreamWrite?.({
          streamId: this.sessionStreamId,
          discard: true,
        });
        this.sessionStreamId = null;
      }
      this.clearSessionTimers();
      store.setIsSessionRecordingLocal(false);
      store.addNotification(
        i18n.t('clips.sessionStartFailed', 'Impossible de démarrer l’enregistrement de la session.'),
        'error'
      );
      return false;
    } finally {
      this.isStartingSession = false;
    }
  }

  public async stopSessionRecording(options?: {
    reason?: 'manual' | 'max_duration' | 'channel_changed' | 'permission_revoked' | 'disconnect' | 'error';
  }): Promise<void> {
    if (this.isStoppingSession) return;
    if (!this.sessionRecorder && !this.sessionStreamId) {
      useAppStore.getState().setIsSessionRecordingLocal(false);
      return;
    }

    this.isStoppingSession = true;
    this.clearSessionTimers();

    const recorder = this.sessionRecorder;
    const streamId = this.sessionStreamId;
    const fileName = this.sessionFileName;
    const filePath = this.sessionFilePath;
    const directory = this.sessionDirectory;
    const channelId = this.sessionChannelId;
    const serverId = this.sessionServerId;
    const startedAtMs = this.sessionStartedAtMs;
    const mimeType = this.sessionMimeType;

    this.sessionRecorder = null;
    this.sessionStreamId = null;
    this.sessionChannelId = null;
    this.sessionServerId = null;

    const store = useAppStore.getState();
    store.setIsSessionRecordingLocal(false);

    try {
      if (recorder && recorder.state !== 'inactive') {
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            resolve();
          };
          const fallbackTimer = window.setTimeout(finish, 2500);
          recorder.addEventListener(
            'stop',
            () => {
              window.clearTimeout(fallbackTimer);
              finish();
            },
            { once: true }
          );
          try {
            recorder.requestData();
          } catch {
            // ignore requestData errors on stop
          }
          try {
            recorder.stop();
          } catch {
            window.clearTimeout(fallbackTimer);
            finish();
          }
        });
      }

      // Wait for all pending chunk writes to finish flushing to disk
      await this.sessionWriteQueue;

      const bytesWritten = this.sessionBytesWritten;
      const discard = bytesWritten === 0;
      const finishRes = streamId
        ? await window.electron?.finishClipStreamWrite?.({ streamId, discard })
        : null;

      if (channelId) {
        socket.emit('stop-voice-recording', { channelId });
      }

      const finalChunks = this.sessionChunks;
      const overflow = this.sessionChunksOverflow;
      this.sessionChunks = [];
      this.sessionChunksOverflow = false;
      this.sessionBytesWritten = 0;

      if (options?.reason === 'max_duration') {
        store.addNotification(
          i18n.t(
            'clips.sessionAutoStopped60',
            'Durée maximale atteinte (1 h) : l’enregistrement a été arrêté et sauvegardé localement.'
          ),
          'info'
        );
      } else if (options?.reason === 'permission_revoked') {
        store.addNotification(
          i18n.t(
            'clips.sessionStoppedPermission',
            'Les clips ont été désactivés dans ce salon : l’enregistrement a été sauvegardé localement.'
          ),
          'info'
        );
      }

      if (!discard && finishRes?.ok && serverId && channelId) {
        const durationMs = Math.max(500, Date.now() - startedAtMs);
        const durationSec = Math.max(1, Math.round(durationMs / 1000));
        let finalSize = finishRes.bytesWritten || bytesWritten;
        let finalPath = finishRes.filePath || filePath;
        let blob: Blob | null = !overflow && finalChunks.length > 0
          ? new Blob(finalChunks, { type: mimeType })
          : null;

        // Patch WebM Info.Duration so Windows Explorer and players show the exact duration
        if (blob && mimeType.includes('webm')) {
          try {
            const rawBytes = new Uint8Array(await blob.arrayBuffer());
            const patchedBytes = patchWebmDuration(rawBytes, durationMs);
            if (patchedBytes !== rawBytes) {
              blob = new Blob([patchedBytes.slice()], { type: mimeType });
              const rewriteRes = await window.electron?.saveClipFile?.({
                fileName,
                buffer: patchedBytes,
              });
              if (rewriteRes?.ok) {
                finalSize = rewriteRes.size || patchedBytes.byteLength;
                if (rewriteRes.filePath) finalPath = rewriteRes.filePath;
              }
            }
          } catch (patchErr) {
            console.warn('[VoiceClipEngine] Could not patch WebM duration header:', patchErr);
          }
        }

        store.setPendingClip({
          id: `session-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          kind: 'session-recording',
          fileName,
          filePath: finalPath,
          directory,
          blob,
          sizeBytes: finalSize,
          durationSec,
          serverId,
          channelId,
          createdAt: Date.now(),
        });
      }
    } catch (err) {
      console.error('[VoiceClipEngine] stopSessionRecording failed:', err);
      if (channelId) {
        socket.emit('stop-voice-recording', { channelId });
      }
    } finally {
      this.isStoppingSession = false;
      if (!this.isAudioGraphNeeded()) {
        this.teardownGraph();
      }
    }
  }

  public destroy(): void {
    if (this.isSessionActive()) {
      void this.stopSessionRecording({ reason: 'disconnect' });
    }
    this.teardownGraph();
  }
}

export const voiceClipEngine = new VoiceClipEngine();
