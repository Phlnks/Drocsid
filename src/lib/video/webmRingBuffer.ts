export interface WebmCluster {
  /** Raw EBML Cluster bytes (starts with 0x1F 0x43 0xB6 0x75) */
  bytes: Uint8Array;
  /** Cluster timestamp in milliseconds (relative to start of MediaRecorder session) */
  timestampMs: number;
  /** True if this cluster contains a video keyframe */
  hasKeyframe: boolean;
}

export interface VideoTrimData {
  initSegment: Uint8Array;
  clusters: WebmCluster[];
  durationSec: number;
}

// EBML Element IDs
const ID_CLUSTER = 0x1f43b675;
const ID_TRACKS = 0x1654ae6b;
const ID_INFO = 0x1549a966;
const ID_TIMECODE = 0xe7; // Cluster Timestamp
const ID_SIMPLE_BLOCK = 0xa3;
const ID_BLOCK_GROUP = 0xa0;
const ID_BLOCK = 0xa1;
const ID_TIMECODE_SCALE = 0x2ad7b1;
const ID_DURATION = 0x4489;
const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_NUMBER = 0xd7;
const ID_TRACK_TYPE = 0x83;

const CLUSTER_MAGIC = [0x1f, 0x43, 0xb6, 0x75];

/**
 * Reads an EBML element ID at `offset`.
 * Returns `{ id, length }` or `null` if incomplete.
 */
function readVintId(data: Uint8Array, offset: number): { id: number; length: number } | null {
  if (offset >= data.length) return null;
  const first = data[offset];
  if (first === 0) return null;

  let mask = 0x80;
  let length = 1;
  while (length <= 4 && (first & mask) === 0) {
    mask >>= 1;
    length++;
  }
  if (length > 4 || offset + length > data.length) return null;

  let id = 0;
  for (let i = 0; i < length; i++) {
    id = id * 256 + data[offset + i];
  }
  return { id, length };
}

/**
 * Reads an EBML variable-size data length (VINT) at `offset`.
 * Returns `{ size, length, unknown }` or `null` if incomplete.
 */
function readVintSize(
  data: Uint8Array,
  offset: number
): { size: number; length: number; unknown: boolean } | null {
  if (offset >= data.length) return null;
  const first = data[offset];
  if (first === 0) return null;

  let mask = 0x80;
  let length = 1;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length++;
  }
  if (length > 8 || offset + length > data.length) return null;

  let value = first & (mask - 1);
  let allOnes = value === mask - 1;
  for (let i = 1; i < length; i++) {
    const b = data[offset + i];
    value = value * 256 + b;
    if (b !== 0xff) allOnes = false;
  }
  return { size: value, length, unknown: allOnes };
}

function readUintBE(data: Uint8Array, offset: number, length: number): number {
  let val = 0;
  for (let i = 0; i < length; i++) {
    val = val * 256 + data[offset + i];
  }
  return val;
}

function findClusterMagic(data: Uint8Array, fromOffset: number): number {
  const limit = data.length - 4;
  for (let i = fromOffset; i <= limit; i++) {
    if (
      data[i] === CLUSTER_MAGIC[0] &&
      data[i + 1] === CLUSTER_MAGIC[1] &&
      data[i + 2] === CLUSTER_MAGIC[2] &&
      data[i + 3] === CLUSTER_MAGIC[3]
    ) {
      return i;
    }
  }
  return -1;
}

function parseVideoTrackNumber(initSegment: Uint8Array): number {
  let offset = 0;
  // Walk top-level or inside Segment to find Tracks element (0x1654AE6B)
  while (offset < initSegment.length - 4) {
    const pos = findElementId(initSegment, offset, ID_TRACKS);
    if (pos < 0) break;
    const sizeInfo = readVintSize(initSegment, pos + 4);
    if (!sizeInfo) break;
    const tracksStart = pos + 4 + sizeInfo.length;
    const tracksEnd = sizeInfo.unknown
      ? initSegment.length
      : Math.min(initSegment.length, tracksStart + sizeInfo.size);

    let cursor = tracksStart;
    while (cursor < tracksEnd) {
      const elId = readVintId(initSegment, cursor);
      if (!elId) break;
      const elSize = readVintSize(initSegment, cursor + elId.length);
      if (!elSize) break;
      const payloadStart = cursor + elId.length + elSize.length;
      const payloadEnd = elSize.unknown
        ? tracksEnd
        : Math.min(tracksEnd, payloadStart + elSize.size);

      if (elId.id === ID_TRACK_ENTRY) {
        let entryCursor = payloadStart;
        let trackNum = -1;
        let trackType = -1;
        while (entryCursor < payloadEnd) {
          const cid = readVintId(initSegment, entryCursor);
          if (!cid) break;
          const csize = readVintSize(initSegment, entryCursor + cid.length);
          if (!csize) break;
          const cStart = entryCursor + cid.length + csize.length;
          const cEnd = Math.min(payloadEnd, cStart + csize.size);
          if (cid.id === ID_TRACK_NUMBER && csize.size >= 1) {
            trackNum = readUintBE(initSegment, cStart, csize.size);
          } else if (cid.id === ID_TRACK_TYPE && csize.size >= 1) {
            trackType = readUintBE(initSegment, cStart, csize.size);
          }
          if (cEnd <= entryCursor) break;
          entryCursor = cEnd;
        }
        // TrackType 1 = video
        if (trackType === 1 && trackNum >= 0) {
          return trackNum;
        }
      }
      if (payloadEnd <= cursor) break;
      cursor = payloadEnd;
    }
    offset = pos + 4;
  }
  return 1; // Standard default video track number in Chromium WebM output
}

function findElementId(data: Uint8Array, fromOffset: number, targetId: number): number {
  const b0 = (targetId >>> 24) & 0xff;
  const b1 = (targetId >>> 16) & 0xff;
  const b2 = (targetId >>> 8) & 0xff;
  const b3 = targetId & 0xff;
  const limit = data.length - 4;
  for (let i = fromOffset; i <= limit; i++) {
    if (data[i] === b0 && data[i + 1] === b1 && data[i + 2] === b2 && data[i + 3] === b3) {
      return i;
    }
  }
  return -1;
}

function parseTimecodeScale(initSegment: Uint8Array): number {
  const infoPos = findElementId(initSegment, 0, ID_INFO);
  if (infoPos < 0) return 1_000_000;
  const infoSize = readVintSize(initSegment, infoPos + 4);
  if (!infoSize) return 1_000_000;
  const start = infoPos + 4 + infoSize.length;
  const end = infoSize.unknown
    ? initSegment.length
    : Math.min(initSegment.length, start + infoSize.size);

  let cursor = start;
  while (cursor < end) {
    const cid = readVintId(initSegment, cursor);
    if (!cid) break;
    const csize = readVintSize(initSegment, cursor + cid.length);
    if (!csize) break;
    const cStart = cursor + cid.length + csize.length;
    const cEnd = Math.min(end, cStart + csize.size);
    if (cid.id === ID_TIMECODE_SCALE && csize.size >= 1 && csize.size <= 8) {
      return readUintBE(initSegment, cStart, csize.size) || 1_000_000;
    }
    if (cEnd <= cursor) break;
    cursor = cEnd;
  }
  return 1_000_000;
}

function inspectCluster(
  clusterBytes: Uint8Array,
  videoTrackNum: number,
  timecodeScaleNs: number
): { timestampMs: number; hasKeyframe: boolean } {
  let timestampMs = 0;
  let hasKeyframe = false;

  const idInfo = readVintId(clusterBytes, 0);
  if (!idInfo || idInfo.id !== ID_CLUSTER) {
    return { timestampMs, hasKeyframe };
  }
  const sizeInfo = readVintSize(clusterBytes, idInfo.length);
  if (!sizeInfo) {
    return { timestampMs, hasKeyframe };
  }

  let cursor = idInfo.length + sizeInfo.length;
  const limit = sizeInfo.unknown
    ? clusterBytes.length
    : Math.min(clusterBytes.length, cursor + sizeInfo.size);

  while (cursor < limit) {
    const cid = readVintId(clusterBytes, cursor);
    if (!cid) break;
    const csize = readVintSize(clusterBytes, cursor + cid.length);
    if (!csize) break;
    const payloadStart = cursor + cid.length + csize.length;
    const payloadEnd = csize.unknown
      ? limit
      : Math.min(limit, payloadStart + csize.size);

    if (cid.id === ID_TIMECODE && csize.size >= 1 && csize.size <= 8) {
      const rawTs = readUintBE(clusterBytes, payloadStart, csize.size);
      timestampMs = Math.round((rawTs * timecodeScaleNs) / 1_000_000);
    } else if (cid.id === ID_SIMPLE_BLOCK && payloadEnd - payloadStart >= 4) {
      const trackVint = readVintSize(clusterBytes, payloadStart);
      if (trackVint && trackVint.size === videoTrackNum) {
        const flagOffset = payloadStart + trackVint.length + 2;
        if (flagOffset < payloadEnd && (clusterBytes[flagOffset] & 0x80) !== 0) {
          hasKeyframe = true;
        }
      }
    } else if (cid.id === ID_BLOCK_GROUP) {
      // Fallback check inside BlockGroup if encoder uses BlockGroup instead of SimpleBlock
      let bgCursor = payloadStart;
      let hasRef = false;
      let isVideoBlock = false;
      while (bgCursor < payloadEnd) {
        const bid = readVintId(clusterBytes, bgCursor);
        if (!bid) break;
        const bsize = readVintSize(clusterBytes, bgCursor + bid.length);
        if (!bsize) break;
        const bStart = bgCursor + bid.length + bsize.length;
        const bEnd = Math.min(payloadEnd, bStart + bsize.size);
        if (bid.id === 0xfb) hasRef = true; // ReferenceBlock present => non-keyframe
        if (bid.id === ID_BLOCK && bEnd - bStart >= 4) {
          const trackVint = readVintSize(clusterBytes, bStart);
          if (trackVint && trackVint.size === videoTrackNum) isVideoBlock = true;
        }
        if (bEnd <= bgCursor) break;
        bgCursor = bEnd;
      }
      if (isVideoBlock && !hasRef) hasKeyframe = true;
    }

    if (payloadEnd <= cursor) break;
    cursor = payloadEnd;
  }

  return { timestampMs, hasKeyframe };
}

function encodeUint32BE(val: number): Uint8Array {
  const safe = Math.max(0, Math.floor(val));
  return new Uint8Array([
    (safe >>> 24) & 0xff,
    (safe >>> 16) & 0xff,
    (safe >>> 8) & 0xff,
    safe & 0xff,
  ]);
}

/**
 * Rebuilds a Cluster element with its Timestamp (`0xE7`) rebased to `newTimestampMs`,
 * keeping the original Cluster payload bytes intact and using an unknown Cluster size
 * so we never have to worry about variable-length size overflows.
 */
function rebaseClusterTimestamp(clusterBytes: Uint8Array, newTimestampMs: number): Uint8Array {
  const idInfo = readVintId(clusterBytes, 0);
  if (!idInfo || idInfo.id !== ID_CLUSTER) return clusterBytes;
  const sizeInfo = readVintSize(clusterBytes, idInfo.length);
  if (!sizeInfo) return clusterBytes;

  const headerEnd = idInfo.length + sizeInfo.length;
  const cid = readVintId(clusterBytes, headerEnd);
  const csize = cid ? readVintSize(clusterBytes, headerEnd + cid.length) : null;

  // Build unknown-size Cluster header: 0x1F 0x43 0xB6 0x75 + 0x01FFFFFFFFFFFFFF (12 bytes)
  const clusterHeader = new Uint8Array([
    0x1f, 0x43, 0xb6, 0x75,
    0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
  ]);
  // Timecode element: 0xE7 + 0x84 (4 bytes) + uint32 BE
  const tsBytes = encodeUint32BE(newTimestampMs);
  const tsElement = new Uint8Array([0xe7, 0x84, tsBytes[0], tsBytes[1], tsBytes[2], tsBytes[3]]);

  let restStart = headerEnd;
  if (cid && cid.id === ID_TIMECODE && csize) {
    restStart = headerEnd + cid.length + csize.length + csize.size;
  }

  const rest = clusterBytes.subarray(restStart);
  const out = new Uint8Array(clusterHeader.length + tsElement.length + rest.length);
  out.set(clusterHeader, 0);
  out.set(tsElement, clusterHeader.length);
  out.set(rest, clusterHeader.length + tsElement.length);
  return out;
}

/**
 * Replaces or inserts a Duration (float64 BE) inside the Info element of a WebM header/file
 * so Windows Explorer, VLC, and `<audio>`/`<video>` players immediately display the exact duration.
 */
function patchInitSegmentDuration(initSegment: Uint8Array, durationMs: number): Uint8Array {
  const infoPos = findElementId(initSegment, 0, ID_INFO);
  if (infoPos < 0) return initSegment;
  const infoSize = readVintSize(initSegment, infoPos + 4);
  if (!infoSize || infoSize.unknown) return initSegment;

  const timecodeScaleNs = parseTimecodeScale(initSegment);
  const durationUnits = Math.max(0, (durationMs * 1_000_000) / (timecodeScaleNs || 1_000_000));

  const infoPayloadStart = infoPos + 4 + infoSize.length;
  const infoPayloadEnd = Math.min(initSegment.length, infoPayloadStart + infoSize.size);

  // Check if Duration (0x4489) already exists inside Info
  let cursor = infoPayloadStart;
  while (cursor < infoPayloadEnd) {
    const cid = readVintId(initSegment, cursor);
    if (!cid) break;
    const csize = readVintSize(initSegment, cursor + cid.length);
    if (!csize) break;
    const pStart = cursor + cid.length + csize.length;
    const pEnd = Math.min(infoPayloadEnd, pStart + csize.size);

    if (cid.id === ID_DURATION && (csize.size === 4 || csize.size === 8)) {
      const cloned = initSegment.slice();
      const view = new DataView(cloned.buffer, cloned.byteOffset, cloned.byteLength);
      if (csize.size === 8) {
        view.setFloat64(pStart, durationUnits, false);
      } else {
        view.setFloat32(pStart, durationUnits, false);
      }
      return cloned;
    }

    if (pEnd <= cursor) break;
    cursor = pEnd;
  }

  // Insert Duration (0x44 0x89 + 0x88 + float64 BE = 11 bytes) right inside Info
  const durEl = new Uint8Array(11);
  durEl[0] = 0x44;
  durEl[1] = 0x89;
  durEl[2] = 0x88;
  new DataView(durEl.buffer).setFloat64(3, durationUnits, false);

  const newInfoSizeVal = infoSize.size + durEl.length;
  // Encode new Info size in 4 bytes (0x10xxxxxx) to safely fit any size up to 256MB
  if (newInfoSizeVal >= 0x0ffffff0) return initSegment;
  const newInfoSizeBytes = new Uint8Array([
    0x10 | ((newInfoSizeVal >>> 24) & 0x0f),
    (newInfoSizeVal >>> 16) & 0xff,
    (newInfoSizeVal >>> 8) & 0xff,
    newInfoSizeVal & 0xff,
  ]);

  const prefix = initSegment.subarray(0, infoPos + 4);
  const existingInfoPayload = initSegment.subarray(infoPayloadStart, infoPayloadEnd);
  const suffix = initSegment.subarray(infoPayloadEnd);

  const out = new Uint8Array(
    prefix.length + newInfoSizeBytes.length + existingInfoPayload.length + durEl.length + suffix.length
  );
  let pos = 0;
  out.set(prefix, pos); pos += prefix.length;
  out.set(newInfoSizeBytes, pos); pos += newInfoSizeBytes.length;
  out.set(existingInfoPayload, pos); pos += existingInfoPayload.length;
  out.set(durEl, pos); pos += durEl.length;
  out.set(suffix, pos);
  return out;
}

/**
 * Patches the WebM Duration metadata (`Segment -> Info -> Duration`) on a complete WebM file buffer.
 * Also handles Segment size adjustment if the Segment header uses a fixed (non-unknown) size.
 */
export function patchWebmDuration(bytes: Uint8Array, durationMs: number): Uint8Array {
  if (!bytes || bytes.length < 32 || !Number.isFinite(durationMs) || durationMs <= 0) {
    return bytes;
  }
  const patched = patchInitSegmentDuration(bytes, durationMs);
  const delta = patched.length - bytes.length;
  if (delta <= 0) return patched;

  // If Segment (0x18538067) has a known size, increment it by delta so strict parsers remain valid
  const segPos = findElementId(patched, 0, 0x18538067);
  if (segPos >= 0) {
    const segSize = readVintSize(patched, segPos + 4);
    if (segSize && !segSize.unknown && segSize.length >= 1 && segSize.length <= 8) {
      const nextSize = segSize.size + delta;
      const maxVal = Math.pow(2, 7 * segSize.length) - 2;
      if (nextSize <= maxVal) {
        const sizeOffset = segPos + 4;
        const marker = 1 << (8 - segSize.length);
        let rem = nextSize;
        for (let i = segSize.length - 1; i >= 0; i--) {
          patched[sizeOffset + i] = rem & 0xff;
          rem = Math.floor(rem / 256);
        }
        patched[sizeOffset] = (patched[sizeOffset] & (marker - 1)) | marker;
      }
    }
  }
  return patched;
}

/**
 * Stateful EBML segmenter that consumes raw chunks from Chromium MediaRecorder
 * and emits the init segment once followed by complete self-contained WebM Clusters.
 */
export class WebmStreamSegmenter {
  private pending = new Uint8Array(0);
  private initSegment: Uint8Array | null = null;
  private videoTrackNum = 1;
  private timecodeScaleNs = 1_000_000;
  private onInit: (init: Uint8Array) => void;
  private onCluster: (cluster: WebmCluster) => void;

  constructor(callbacks: {
    onInit: (init: Uint8Array) => void;
    onCluster: (cluster: WebmCluster) => void;
  }) {
    this.onInit = callbacks.onInit;
    this.onCluster = callbacks.onCluster;
  }

  public pushChunk(chunk: Uint8Array): void {
    if (chunk.length === 0) return;

    if (this.pending.length === 0) {
      this.pending = chunk;
    } else {
      const merged = new Uint8Array(this.pending.length + chunk.length);
      merged.set(this.pending, 0);
      merged.set(chunk, this.pending.length);
      this.pending = merged;
    }

    // 1. Wait for first Cluster magic to carve out the complete init segment
    if (!this.initSegment) {
      const firstClusterPos = findClusterMagic(this.pending, 0);
      if (firstClusterPos < 0) {
        return;
      }
      this.initSegment = this.pending.slice(0, firstClusterPos);
      this.videoTrackNum = parseVideoTrackNumber(this.initSegment);
      this.timecodeScaleNs = parseTimecodeScale(this.initSegment);
      this.pending = this.pending.slice(firstClusterPos);
      this.onInit(this.initSegment);
    }

    // 2. Emit every Cluster that is followed by the next Cluster magic
    //    (works reliably for both known-size and unknown-size Chromium clusters)
    while (this.pending.length >= 12) {
      const start = findClusterMagic(this.pending, 0);
      if (start < 0) break;
      const next = findClusterMagic(this.pending, start + 4);
      if (next < 0) {
        if (start > 0) {
          this.pending = this.pending.slice(start);
        }
        break;
      }

      const clusterBytes = this.pending.slice(start, next);
      this.pending = this.pending.slice(next);
      const { timestampMs, hasKeyframe } = inspectCluster(
        clusterBytes,
        this.videoTrackNum,
        this.timecodeScaleNs
      );
      this.onCluster({ bytes: clusterBytes, timestampMs, hasKeyframe });
    }
  }

  /** Flushes the trailing partial/final cluster (e.g. when stopping/clipping) */
  public flush(): void {
    if (!this.initSegment || this.pending.length < 8) return;
    const start = findClusterMagic(this.pending, 0);
    if (start < 0) return;
    const clusterBytes = this.pending.slice(start);
    this.pending = new Uint8Array(0);
    const { timestampMs, hasKeyframe } = inspectCluster(
      clusterBytes,
      this.videoTrackNum,
      this.timecodeScaleNs
    );
    this.onCluster({ bytes: clusterBytes, timestampMs, hasKeyframe });
  }

  public reset(): void {
    this.pending = new Uint8Array(0);
    this.initSegment = null;
    this.videoTrackNum = 1;
    this.timecodeScaleNs = 1_000_000;
  }
}

/**
 * Assembles a standalone playable WebM Blob from an init segment and a slice of GOP clusters.
 * Automatically snaps the start index backward to the nearest video keyframe cluster so playback
 * always begins cleanly with zero visual corruption.
 */
export function buildPlayableWebm(
  initSegment: Uint8Array,
  clusters: WebmCluster[],
  windowStartSec?: number,
  windowEndSec?: number
): { bytes: Uint8Array; blob: Blob; durationSec: number; startSec: number; endSec: number } | null {
  if (!initSegment || initSegment.length === 0 || clusters.length === 0) return null;

  const firstTs = clusters[0].timestampMs;
  const lastTs = clusters[clusters.length - 1].timestampMs;

  const targetStartMs =
    typeof windowStartSec === 'number' && Number.isFinite(windowStartSec)
      ? firstTs + Math.max(0, windowStartSec * 1000)
      : firstTs;
  const targetEndMs =
    typeof windowEndSec === 'number' && Number.isFinite(windowEndSec)
      ? firstTs + Math.max(0, windowEndSec * 1000)
      : lastTs + 1000;

  // Find last keyframe cluster with timestamp <= targetStartMs
  let startIdx = -1;
  for (let i = 0; i < clusters.length; i++) {
    if (clusters[i].hasKeyframe && clusters[i].timestampMs <= targetStartMs) {
      startIdx = i;
    }
    if (clusters[i].timestampMs > targetStartMs && startIdx >= 0) {
      break;
    }
  }
  // Fallback: earliest keyframe cluster in the buffer (or cluster 0)
  if (startIdx < 0) {
    startIdx = clusters.findIndex((c) => c.hasKeyframe);
    if (startIdx < 0) startIdx = 0;
  }

  let endIdx = clusters.length - 1;
  for (let i = startIdx; i < clusters.length; i++) {
    if (clusters[i].timestampMs >= targetEndMs) {
      endIdx = i;
      break;
    }
  }
  if (endIdx < startIdx) endIdx = startIdx;

  const selected = clusters.slice(startIdx, endIdx + 1);
  if (selected.length === 0) return null;

  const baseTs = selected[0].timestampMs;
  const lastSelectedTs = selected[selected.length - 1].timestampMs;
  // Estimate trailing cluster duration (~1 s) for accurate <video> duration bar
  const durationMs = Math.max(500, lastSelectedTs - baseTs + 1000);
  const patchedInit = patchInitSegmentDuration(initSegment, durationMs);

  const rebasedClusters = selected.map((c) =>
    rebaseClusterTimestamp(c.bytes, Math.max(0, c.timestampMs - baseTs))
  );

  let totalLen = patchedInit.length;
  for (const rc of rebasedClusters) totalLen += rc.length;

  const bytes = new Uint8Array(totalLen);
  let offset = 0;
  bytes.set(patchedInit, offset);
  offset += patchedInit.length;
  for (const rc of rebasedClusters) {
    bytes.set(rc, offset);
    offset += rc.length;
  }

  const blob = new Blob([bytes], { type: 'video/webm' });
  return {
    bytes,
    blob,
    durationSec: durationMs / 1000,
    startSec: Math.max(0, (baseTs - firstTs) / 1000),
    endSec: Math.max(0.5, (lastSelectedTs - firstTs) / 1000 + 1),
  };
}
