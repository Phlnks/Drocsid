import type { RemoteAudioTrack } from 'livekit-client';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import { formatClipTimestamp, voiceClipEngine } from '../audio/voiceClipEngine';
import { buildPlayableWebm, type WebmCluster, WebmStreamSegmenter } from './webmRingBuffer';

const TIMESLICE_MS = 1000;
const EXTRA_GOP_HEADROOM_MS = 15_000;
const MAX_BUFFER_BYTES = 120 * 1024 * 1024; // 120 MB hard RAM safety cap
const BITRATE_720P30_BPS = 2_400_000; // ~9 MB / 30s (fits 20 MB chat limit)
const BITRATE_NATIVE_BPS = 6_000_000; // High-quality local capture
const AUDIO_BITRATE_BPS = 64_000;
const MAX_CANVAS_W = 1280;
const MAX_CANVAS_H = 720;
const CANVAS_FRAME_INTERVAL_MS = Math.round(1000 / 30);

export interface VideoClipEngineContext {
  streamUid: string | null;
  stream: MediaStream | null;
  remoteAudioTrack: RemoteAudioTrack | null;
  channelId: string | null;
  serverId: string | null;
  clipsAllowed: boolean;
  bufferEnabled: boolean;
  durationSec: 30 | 60 | 120;
  quality: '720p30' | 'native';
  includeVoice: boolean;
}

function isElectronEnv(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return navigator.userAgent.toLowerCase().includes('electron') && Boolean(window.electron);
}

function chooseVideoMimeType(hasAudio: boolean): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = hasAudio
    ? ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm']
    : ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm'];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // ignore unsupported check errors
    }
  }
  return '';
}

function makeEven(n: number): number {
  const rounded = Math.max(2, Math.floor(n));
  return rounded % 2 === 0 ? rounded : rounded - 1;
}

class VideoClipEngine {
  private context: VideoClipEngineContext = {
    streamUid: null,
    stream: null,
    remoteAudioTrack: null,
    channelId: null,
    serverId: null,
    clipsAllowed: false,
    bufferEnabled: false,
    durationSec: 30,
    quality: '720p30',
    includeVoice: true,
  };

  private activePipelineKey: string | null = null;
  private startSeq = 0;

  // Capture pipeline resources
  private recorder: MediaRecorder | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private canvasStream: MediaStream | null = null;
  private hiddenVideo: HTMLVideoElement | null = null;
  private drawTimer: number | null = null;
  private audioCtx: AudioContext | null = null;
  private audioDest: MediaStreamAudioDestinationNode | null = null;

  // EBML ring buffer
  private segmenter: WebmStreamSegmenter | null = null;
  private initSegment: Uint8Array | null = null;
  private clusters: WebmCluster[] = [];
  private totalClusterBytes = 0;
  private chunkQueue: Promise<void> = Promise.resolve();
  private isCapturing = false;

  private computePipelineKey(ctx: VideoClipEngineContext): string {
    const videoTrackId = ctx.stream?.getVideoTracks().find((t) => t.readyState === 'live')?.id || '';
    const streamAudioId =
      ctx.remoteAudioTrack?.mediaStreamTrack?.id ||
      ctx.stream?.getAudioTracks().find((t) => t.readyState === 'live')?.id ||
      '';
    return [
      ctx.streamUid || '',
      ctx.channelId || '',
      ctx.serverId || '',
      videoTrackId,
      streamAudioId,
      ctx.quality,
      ctx.includeVoice ? 'v1' : 'v0',
    ].join('|');
  }

  private isPipelineNeeded(ctx: VideoClipEngineContext): boolean {
    if (!isElectronEnv()) return false;
    if (!ctx.bufferEnabled || !ctx.clipsAllowed || !ctx.channelId || !ctx.serverId || !ctx.streamUid || !ctx.stream) {
      return false;
    }
    return ctx.stream.getVideoTracks().some((t) => t.readyState === 'live');
  }

  private pruneClusters(): void {
    if (this.clusters.length === 0) return;

    const maxWindowMs = this.context.durationSec * 1000 + EXTRA_GOP_HEADROOM_MS;
    const latestTs = this.clusters[this.clusters.length - 1].timestampMs;
    const cutoffTs = latestTs - maxWindowMs;

    // Keep the last keyframe cluster at or before cutoffTs so full duration is always covered
    let dropBeforeIdx = 0;
    let lastValidKeyframeIdx = -1;
    for (let i = 0; i < this.clusters.length; i++) {
      if (this.clusters[i].timestampMs <= cutoffTs && this.clusters[i].hasKeyframe) {
        lastValidKeyframeIdx = i;
      }
      if (this.clusters[i].timestampMs > cutoffTs) break;
    }
    if (lastValidKeyframeIdx > 0) {
      dropBeforeIdx = lastValidKeyframeIdx;
    }

    if (dropBeforeIdx > 0) {
      for (let i = 0; i < dropBeforeIdx; i++) {
        this.totalClusterBytes -= this.clusters[i].bytes.byteLength;
      }
      this.clusters = this.clusters.slice(dropBeforeIdx);
    }

    // Hard RAM cap: drop oldest GOPs while exceeding MAX_BUFFER_BYTES
    while (this.totalClusterBytes > MAX_BUFFER_BYTES && this.clusters.length > 2) {
      let nextKf = -1;
      for (let i = 1; i < this.clusters.length; i++) {
        if (this.clusters[i].hasKeyframe) {
          nextKf = i;
          break;
        }
      }
      const removeCount = nextKf > 0 ? nextKf : 1;
      for (let i = 0; i < removeCount; i++) {
        this.totalClusterBytes -= this.clusters[i].bytes.byteLength;
      }
      this.clusters = this.clusters.slice(removeCount);
    }

    if (this.totalClusterBytes < 0) {
      this.totalClusterBytes = this.clusters.reduce((acc, c) => acc + c.bytes.byteLength, 0);
    }
  }

  private teardownPipeline(): void {
    this.startSeq++;
    this.activePipelineKey = null;

    if (this.drawTimer !== null) {
      window.clearInterval(this.drawTimer);
      this.drawTimer = null;
    }

    if (this.recorder) {
      try {
        this.recorder.ondataavailable = null;
        this.recorder.onerror = null;
        if (this.recorder.state !== 'inactive') {
          this.recorder.stop();
        }
      } catch {
        // ignore stop errors
      }
      this.recorder = null;
    }

    if (this.canvasStream) {
      this.canvasStream.getTracks().forEach((t) => t.stop());
      this.canvasStream = null;
    }
    this.canvas = null;

    if (this.hiddenVideo) {
      try {
        this.hiddenVideo.pause();
        this.hiddenVideo.srcObject = null;
      } catch {
        // ignore
      }
      this.hiddenVideo = null;
    }

    if (this.audioDest) {
      try {
        this.audioDest.disconnect();
      } catch {
        // ignore
      }
      this.audioDest = null;
    }

    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }

    voiceClipEngine.setExternalMixConsumer(false);

    this.segmenter?.reset();
    this.segmenter = null;
    this.initSegment = null;
    this.clusters = [];
    this.totalClusterBytes = 0;
    this.chunkQueue = Promise.resolve();

    useAppStore.getState().setVideoClipBufferActive(false);
    useAppStore.getState().setActiveClipStreamId(null);
  }

  private async startPipeline(ctx: VideoClipEngineContext, pipelineKey: string): Promise<void> {
    this.teardownPipeline();
    const mySeq = this.startSeq;
    this.activePipelineKey = pipelineKey;

    if (!ctx.stream || !ctx.streamUid) return;
    if (typeof MediaRecorder === 'undefined') {
      console.warn('[VideoClipEngine] MediaRecorder unavailable');
      return;
    }

    const rawVideoTrack = ctx.stream.getVideoTracks().find((t) => t.readyState === 'live');
    if (!rawVideoTrack) return;

    try {
      // 1. Build video track (720p30 canvas scaler or direct native track)
      let outputVideoTrack: MediaStreamTrack = rawVideoTrack;

      if (ctx.quality === '720p30') {
        const videoEl = document.createElement('video');
        videoEl.muted = true;
        videoEl.playsInline = true;
        videoEl.autoplay = true;
        videoEl.srcObject = new MediaStream([rawVideoTrack]);
        await videoEl.play().catch(() => {});

        if (mySeq !== this.startSeq) {
          videoEl.srcObject = null;
          return;
        }

        const srcW = videoEl.videoWidth || rawVideoTrack.getSettings().width || MAX_CANVAS_W;
        const srcH = videoEl.videoHeight || rawVideoTrack.getSettings().height || MAX_CANVAS_H;
        const scale = Math.min(1, MAX_CANVAS_W / Math.max(1, srcW), MAX_CANVAS_H / Math.max(1, srcH));
        const canvas = document.createElement('canvas');
        canvas.width = makeEven(srcW * scale);
        canvas.height = makeEven(srcH * scale);
        const canvasCtx = canvas.getContext('2d');

        if (canvasCtx && typeof canvas.captureStream === 'function') {
          const drawFrame = () => {
            if (videoEl.readyState < 2) return;
            const vw = videoEl.videoWidth;
            const vh = videoEl.videoHeight;
            if (vw > 0 && vh > 0) {
              const s = Math.min(1, MAX_CANVAS_W / vw, MAX_CANVAS_H / vh);
              const targetW = makeEven(vw * s);
              const targetH = makeEven(vh * s);
              if (canvas.width !== targetW || canvas.height !== targetH) {
                canvas.width = targetW;
                canvas.height = targetH;
              }
              canvasCtx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
            }
          };

          drawFrame();
          // Use setInterval rather than rAF so background/unfocused gaming keeps recording smoothly
          this.drawTimer = window.setInterval(drawFrame, CANVAS_FRAME_INTERVAL_MS);
          const cStream = canvas.captureStream(30);
          const cTrack = cStream.getVideoTracks()[0];
          if (cTrack) {
            outputVideoTrack = cTrack;
            this.canvas = canvas;
            this.canvasStream = cStream;
            this.hiddenVideo = videoEl;
          } else {
            window.clearInterval(this.drawTimer);
            this.drawTimer = null;
            videoEl.srcObject = null;
          }
        } else {
          videoEl.srcObject = null;
        }
      }

      // 2. Build mixed audio track (stream audio + optional voice mix respecting opt-out)
      const streamAudioTrack =
        (ctx.remoteAudioTrack?.mediaStreamTrack && ctx.remoteAudioTrack.mediaStreamTrack.readyState === 'live'
          ? ctx.remoteAudioTrack.mediaStreamTrack
          : null) ||
        ctx.stream.getAudioTracks().find((t) => t.readyState === 'live') ||
        null;

      let voiceMixStream: MediaStream | null = null;
      if (ctx.includeVoice) {
        voiceMixStream = await voiceClipEngine.ensureVoiceMixStream();
        if (mySeq !== this.startSeq) {
          voiceClipEngine.setExternalMixConsumer(false);
          return;
        }
      }

      const voiceMixTrack = voiceMixStream?.getAudioTracks().find((t) => t.readyState === 'live') || null;
      let mixedAudioTrack: MediaStreamTrack | null = null;

      if (streamAudioTrack || voiceMixTrack) {
        try {
          const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
          const aCtx: AudioContext = new AudioCtx({ sampleRate: 48000 });
          const dest = aCtx.createMediaStreamDestination();

          if (streamAudioTrack) {
            const sSrc = aCtx.createMediaStreamSource(new MediaStream([streamAudioTrack]));
            const sGain = aCtx.createGain();
            sGain.gain.value = 1.0;
            sSrc.connect(sGain);
            sGain.connect(dest);
          }

          if (voiceMixTrack) {
            const vSrc = aCtx.createMediaStreamSource(new MediaStream([voiceMixTrack]));
            const vGain = aCtx.createGain();
            vGain.gain.value = 1.0;
            vSrc.connect(vGain);
            vGain.connect(dest);
          }

          if (aCtx.state === 'suspended') {
            await aCtx.resume().catch(() => {});
          }

          this.audioCtx = aCtx;
          this.audioDest = dest;
          mixedAudioTrack = dest.stream.getAudioTracks()[0] || null;
        } catch (audioErr) {
          console.warn('[VideoClipEngine] Audio mix failed, falling back to stream audio only:', audioErr);
          mixedAudioTrack = streamAudioTrack;
        }
      }

      const combinedTracks: MediaStreamTrack[] = [outputVideoTrack];
      if (mixedAudioTrack) combinedTracks.push(mixedAudioTrack);
      const combinedStream = new MediaStream(combinedTracks);

      const mimeType = chooseVideoMimeType(Boolean(mixedAudioTrack));
      const recorderOptions: MediaRecorderOptions = {
        videoBitsPerSecond: ctx.quality === '720p30' ? BITRATE_720P30_BPS : BITRATE_NATIVE_BPS,
      };
      if (mixedAudioTrack) {
        recorderOptions.audioBitsPerSecond = AUDIO_BITRATE_BPS;
      }
      if (mimeType) recorderOptions.mimeType = mimeType;

      const segmenter = new WebmStreamSegmenter({
        onInit: (init) => {
          this.initSegment = init;
        },
        onCluster: (cluster) => {
          this.clusters.push(cluster);
          this.totalClusterBytes += cluster.bytes.byteLength;
          this.pruneClusters();
        },
      });
      this.segmenter = segmenter;

      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(combinedStream, recorderOptions);
      } catch (recOptErr) {
        console.warn('[VideoClipEngine] MediaRecorder options rejected, falling back to defaults:', recOptErr);
        recorder = new MediaRecorder(combinedStream);
      }
      this.recorder = recorder;

      recorder.ondataavailable = (event) => {
        if (!event.data || event.data.size === 0 || mySeq !== this.startSeq) return;
        const blob = event.data;
        this.chunkQueue = this.chunkQueue
          .then(async () => {
            if (mySeq !== this.startSeq) return;
            const buf = await blob.arrayBuffer();
            if (mySeq !== this.startSeq || !this.segmenter) return;
            this.segmenter.pushChunk(new Uint8Array(buf));
          })
          .catch((err) => {
            console.warn('[VideoClipEngine] Chunk processing error:', err);
          });
      };

      recorder.onerror = (event) => {
        console.error('[VideoClipEngine] MediaRecorder error:', event);
        if (mySeq === this.startSeq) {
          this.teardownPipeline();
        }
      };

      recorder.start(TIMESLICE_MS);
      useAppStore.getState().setVideoClipBufferActive(true);
      useAppStore.getState().setActiveClipStreamId(ctx.streamUid);
    } catch (err) {
      console.error('[VideoClipEngine] Failed to start video clip buffer:', err);
      useAppStore.getState().addNotification(
        i18n.t('clips.recorderUnavailable', 'L’enregistrement audio n’est pas disponible sur cet appareil.'),
        'error'
      );
      if (mySeq === this.startSeq) {
        this.teardownPipeline();
      }
    }
  }

  public updateContext(next: VideoClipEngineContext): void {
    if (!isElectronEnv()) return;

    const prevDuration = this.context.durationSec;
    this.context = { ...next };

    if (!this.isPipelineNeeded(next)) {
      if (this.activePipelineKey !== null) {
        this.teardownPipeline();
      }
      return;
    }

    const nextKey = this.computePipelineKey(next);
    if (nextKey === this.activePipelineKey) {
      if (next.durationSec < prevDuration) {
        this.pruneClusters();
      }
      return;
    }

    void this.startPipeline(next, nextKey);
  }

  public async captureVideoClip(): Promise<boolean> {
    if (!isElectronEnv() || !window.electron?.saveClipFile) return false;
    if (this.isCapturing) return false;

    const store = useAppStore.getState();
    const { streamUid, channelId, serverId, clipsAllowed, bufferEnabled, durationSec } = this.context;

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
        i18n.t('clips.videoBufferDisabledNotice', 'Activez le buffer vidéo de stream dans Paramètres → Clips pour créer un clip vidéo rétroactif.'),
        'info'
      );
      return false;
    }

    if (!streamUid || !this.recorder) {
      store.addNotification(
        i18n.t('clips.videoNoActiveStream', 'Aucun stream actif n’est en cours de mise en mémoire tampon.'),
        'info'
      );
      return false;
    }

    this.isCapturing = true;
    try {
      // Request the latest trailing frame bytes without stopping recording
      if (this.recorder.state === 'recording') {
        try {
          this.recorder.requestData();
        } catch {
          // ignore
        }
        await new Promise((r) => window.setTimeout(r, 150));
      }
      await this.chunkQueue;

      if (!this.initSegment || this.clusters.length === 0) {
        store.addNotification(
          i18n.t('clips.videoTooShort', 'Pas encore assez de vidéo en mémoire pour créer un clip.'),
          'info'
        );
        return false;
      }

      // Snapshot clusters covering the requested retroactive duration
      const snapshotInit = this.initSegment.slice();
      const snapshotClusters = this.clusters.map((c) => ({
        bytes: c.bytes.slice(),
        timestampMs: c.timestampMs,
        hasKeyframe: c.hasKeyframe,
      }));

      const totalBufferedSec =
        snapshotClusters.length > 1
          ? (snapshotClusters[snapshotClusters.length - 1].timestampMs - snapshotClusters[0].timestampMs) / 1000 + 1
          : 1;
      const startSec = Math.max(0, totalBufferedSec - durationSec);

      const built = buildPlayableWebm(snapshotInit, snapshotClusters, startSec, totalBufferedSec);
      if (!built || built.bytes.byteLength === 0) {
        store.addNotification(
          i18n.t('clips.videoTooShort', 'Pas encore assez de vidéo en mémoire pour créer un clip.'),
          'info'
        );
        return false;
      }

      // Keep only the clusters inside the captured clip window for fast instant trimming
      const firstTs = snapshotClusters[0].timestampMs;
      const winStartMs = firstTs + built.startSec * 1000;
      const trimClusters = snapshotClusters.filter((c) => c.timestampMs >= winStartMs);

      const fileName = `drocsid-video-${formatClipTimestamp()}.webm`;
      const saveRes = await window.electron.saveClipFile({
        fileName,
        buffer: built.bytes,
      });

      if (!saveRes?.ok || !saveRes.filePath) {
        store.addNotification(
          i18n.t('clips.saveFailed', 'Impossible d’enregistrer le clip localement.'),
          'error'
        );
        return false;
      }

      store.setPendingClip({
        id: `vclip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        kind: 'video-clip',
        fileName,
        filePath: saveRes.filePath,
        directory: saveRes.directory || '',
        blob: built.blob,
        sizeBytes: saveRes.size || built.bytes.byteLength,
        durationSec: built.durationSec,
        serverId,
        channelId,
        createdAt: Date.now(),
        videoTrimData: {
          initSegment: snapshotInit,
          clusters: trimClusters.length > 0 ? trimClusters : snapshotClusters,
          durationSec: built.durationSec,
        },
      });

      if (saveRes.fellBack) {
        store.addNotification(
          i18n.t('settings.clips.folderFallback', 'Le dossier configuré est inaccessible. Le dossier par défaut a été utilisé.'),
          'info'
        );
      }

      return true;
    } catch (err) {
      console.error('[VideoClipEngine] captureVideoClip failed:', err);
      store.addNotification(
        i18n.t('clips.saveFailed', 'Impossible d’enregistrer le clip localement.'),
        'error'
      );
      return false;
    } finally {
      this.isCapturing = false;
    }
  }

  public destroy(): void {
    this.teardownPipeline();
  }
}

export const videoClipEngine = new VideoClipEngine();
