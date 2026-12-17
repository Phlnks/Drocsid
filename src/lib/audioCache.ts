export interface CachedAudioEntry {
  url: string;
  objectUrl: string;
  blob: Blob | null;
  sizeBytes: number;
  duration: number | null;
  refCount: number;
  lastUsedAt: number;
  httpErrorStatus?: number;
}

const MAX_CACHE_ENTRIES = 60;
const MAX_CACHE_BYTES = 80 * 1024 * 1024; // 80 MB

const audioCacheMap = new Map<string, CachedAudioEntry>();
const pendingFetchMap = new Map<string, Promise<CachedAudioEntry>>();
const pendingDurationMap = new Map<string, Promise<number | null>>();
let totalCachedBytes = 0;

type PlayListener = (playingId: string) => void;
const playListeners = new Set<PlayListener>();

export function subscribeVoicePlay(listener: PlayListener): () => void {
  playListeners.add(listener);
  return () => {
    playListeners.delete(listener);
  };
}

export function notifyVoicePlay(playingId: string): void {
  playListeners.forEach((listener) => {
    try {
      listener(playingId);
    } catch {
      // ignore listener errors
    }
  });
}

function touchEntry(url: string, entry: CachedAudioEntry) {
  entry.lastUsedAt = Date.now();
  audioCacheMap.delete(url);
  audioCacheMap.set(url, entry);
}

function evictIfNeeded() {
  if (audioCacheMap.size <= MAX_CACHE_ENTRIES && totalCachedBytes <= MAX_CACHE_BYTES) {
    return;
  }

  for (const [key, entry] of audioCacheMap.entries()) {
    if (audioCacheMap.size <= MAX_CACHE_ENTRIES && totalCachedBytes <= MAX_CACHE_BYTES) {
      break;
    }
    if (entry.refCount > 0) {
      continue;
    }
    audioCacheMap.delete(key);
    totalCachedBytes = Math.max(0, totalCachedBytes - entry.sizeBytes);
    if (entry.objectUrl && entry.objectUrl !== entry.url && entry.objectUrl.startsWith('blob:')) {
      URL.revokeObjectURL(entry.objectUrl);
    }
  }
}

export async function acquireCachedAudio(url: string): Promise<CachedAudioEntry> {
  if (!url) {
    return {
      url: '',
      objectUrl: '',
      blob: null,
      sizeBytes: 0,
      duration: null,
      refCount: 1,
      lastUsedAt: Date.now(),
    };
  }

  const existing = audioCacheMap.get(url);
  if (existing) {
    existing.refCount += 1;
    touchEntry(url, existing);
    return existing;
  }

  let pending = pendingFetchMap.get(url);
  if (!pending) {
    pending = (async (): Promise<CachedAudioEntry> => {
      // Local blob/data URLs don't need network caching
      if (url.startsWith('blob:') || url.startsWith('data:')) {
        const entry: CachedAudioEntry = {
          url,
          objectUrl: url,
          blob: null,
          sizeBytes: 0,
          duration: null,
          refCount: 0,
          lastUsedAt: Date.now(),
        };
        audioCacheMap.set(url, entry);
        return entry;
      }

      try {
        const response = await fetch(url);
        if (!response.ok) {
          const httpErr = new Error(`HTTP error! status: ${response.status}`) as Error & {
            httpStatus?: number;
          };
          httpErr.httpStatus = response.status;
          throw httpErr;
        }
        const blob = await response.blob();
        const objectUrl = URL.createObjectURL(blob);
        const sizeBytes = blob.size || 0;
        const entry: CachedAudioEntry = {
          url,
          objectUrl,
          blob,
          sizeBytes,
          duration: null,
          refCount: 0,
          lastUsedAt: Date.now(),
        };
        audioCacheMap.set(url, entry);
        totalCachedBytes += sizeBytes;
        evictIfNeeded();
        return entry;
      } catch (err) {
        // Return direct URL fallback without permanently poisoning the cache
        throw err;
      } finally {
        pendingFetchMap.delete(url);
      }
    })();

    pendingFetchMap.set(url, pending);
  }

  try {
    const entry = await pending;
    entry.refCount += 1;
    touchEntry(url, entry);
    return entry;
  } catch (err: any) {
    const httpErrorStatus =
      typeof err?.httpStatus === 'number' ? err.httpStatus : undefined;
    return {
      url,
      objectUrl: httpErrorStatus ? '' : url,
      blob: null,
      sizeBytes: 0,
      duration: null,
      refCount: 0,
      lastUsedAt: Date.now(),
      httpErrorStatus,
    };
  }
}

export async function getAudioUrl(url: string): Promise<string> {
  if (!url) return '';

  const existing = audioCacheMap.get(url);
  if (existing) {
    touchEntry(url, existing);
    return existing.objectUrl || url;
  }

  let pending = pendingFetchMap.get(url);
  if (!pending) {
    pending = (async (): Promise<CachedAudioEntry> => {
      if (url.startsWith('blob:') || url.startsWith('data:')) {
        const entry: CachedAudioEntry = {
          url,
          objectUrl: url,
          blob: null,
          sizeBytes: 0,
          duration: null,
          refCount: 0,
          lastUsedAt: Date.now(),
        };
        audioCacheMap.set(url, entry);
        return entry;
      }

      try {
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(`HTTP error! status: ${response.status}`);
        }
        const blob = await response.blob();
        const objectUrl = URL.createObjectURL(blob);
        const sizeBytes = blob.size || 0;
        const entry: CachedAudioEntry = {
          url,
          objectUrl,
          blob,
          sizeBytes,
          duration: null,
          refCount: 0,
          lastUsedAt: Date.now(),
        };
        audioCacheMap.set(url, entry);
        totalCachedBytes += sizeBytes;
        evictIfNeeded();
        return entry;
      } finally {
        pendingFetchMap.delete(url);
      }
    })();

    pendingFetchMap.set(url, pending);
  }

  try {
    const entry = await pending;
    touchEntry(url, entry);
    return entry.objectUrl || url;
  } catch {
    return url;
  }
}

export function releaseCachedAudio(url: string): void {
  if (!url) return;
  const entry = audioCacheMap.get(url);
  if (!entry) return;
  entry.refCount = Math.max(0, entry.refCount - 1);
  evictIfNeeded();
}

export function getCachedAudioDuration(url: string): number | null {
  if (!url) return null;
  const entry = audioCacheMap.get(url);
  return entry?.duration ?? null;
}

export function setCachedAudioDuration(url: string, duration: number): void {
  if (!url || !Number.isFinite(duration) || duration <= 0) return;
  const entry = audioCacheMap.get(url);
  if (entry) {
    entry.duration = duration;
  }
}

const MAX_DECODE_DURATION_BYTES = 15 * 1024 * 1024; // 15 MB cap for decodeAudioData

/**
 * Resolves exact duration for WebM/Opus recordings whose header lacks duration (Infinity).
 * Decodes only when needed and caches the result.
 */
export async function resolveExactAudioDuration(url: string): Promise<number | null> {
  if (!url) return null;
  const entry = audioCacheMap.get(url);
  if (entry?.duration && Number.isFinite(entry.duration) && entry.duration > 0) {
    return entry.duration;
  }

  const existingPending = pendingDurationMap.get(url);
  if (existingPending) return existingPending;

  const task = (async (): Promise<number | null> => {
    try {
      const blob = entry?.blob;
      if (!blob || blob.size === 0 || blob.size > MAX_DECODE_DURATION_BYTES) {
        return null;
      }
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;

      const arrayBuffer = await blob.arrayBuffer();
      const ctx = new AudioCtx();
      try {
        const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
        if (Number.isFinite(audioBuffer.duration) && audioBuffer.duration > 0) {
          setCachedAudioDuration(url, audioBuffer.duration);
          return audioBuffer.duration;
        }
      } finally {
        void ctx.close().catch(() => {});
      }
      return null;
    } catch {
      return null;
    } finally {
      pendingDurationMap.delete(url);
    }
  })();

  pendingDurationMap.set(url, task);
  return task;
}
