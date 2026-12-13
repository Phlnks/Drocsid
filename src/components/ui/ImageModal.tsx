import React, { useEffect, useState, useCallback, useRef } from 'react';
import { X, ChevronLeft, ChevronRight, Download, Copy, Check, ZoomIn, ZoomOut, EyeOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useEscapeKey } from '../../lib/useEscapeKey';
import { downloadFile } from '../../lib/downloadFile';
import { Tooltip } from './Tooltip';

interface ImageInfo {
  url: string;
  name?: string;
  messageId: string;
  spoiler?: boolean;
}

interface ImageModalProps {
  images: ImageInfo[];
  initialIndex: number;
  onClose: () => void;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 5;

async function convertBlobToPng(blob: Blob): Promise<Blob> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(blob);
        return;
      }
      ctx.drawImage(img, 0, 0);
      canvas.toBlob((pngBlob) => {
        if (pngBlob) resolve(pngBlob);
        else resolve(blob);
      }, 'image/png');
    };
    img.onerror = () => resolve(blob);
    img.src = URL.createObjectURL(blob);
  });
}

export default function ImageModal({ images, initialIndex, onClose }: ImageModalProps) {
  const { t } = useTranslation();
  const safeInitialIndex =
    images.length > 0
      ? Math.max(0, Math.min(initialIndex >= 0 ? initialIndex : 0, images.length - 1))
      : 0;
  const [currentIndex, setCurrentIndex] = useState(safeInitialIndex);
  const [copied, setCopied] = useState(false);
  const [revealedUrls, setRevealedUrls] = useState<Set<string>>(() => {
    const initialUrl = images[safeInitialIndex]?.url;
    return initialUrl ? new Set([initialUrl]) : new Set();
  });

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const thumbRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const didDragRef = useRef(false);

  zoomRef.current = zoom;
  panRef.current = pan;

  useEffect(() => {
    if (images.length === 0) return;
    setCurrentIndex((prev) => Math.max(0, Math.min(prev, images.length - 1)));
  }, [images.length]);

  const currentImage = images[currentIndex];
  const isCurrentSpoilerMasked =
    Boolean(currentImage?.spoiler) &&
    Boolean(currentImage?.url) &&
    !revealedUrls.has(currentImage.url);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setIsDragging(false);
    setNaturalSize(null);
    dragStartRef.current = null;
    didDragRef.current = false;
    const activeThumb = thumbRefs.current[currentIndex];
    if (activeThumb) {
      activeThumb.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  }, [currentIndex]);

  const clampPan = useCallback((x: number, y: number, targetZoom: number) => {
    if (targetZoom <= 1.001) return { x: 0, y: 0 };
    const stageEl = stageRef.current;
    const imgEl = imgRef.current;
    if (!stageEl || !imgEl) return { x, y };

    const scaledW = imgEl.offsetWidth * targetZoom;
    const scaledH = imgEl.offsetHeight * targetZoom;
    const maxX = Math.max(0, (scaledW - stageEl.clientWidth) / 2 + (scaledW > stageEl.clientWidth ? 24 : 0));
    const maxY = Math.max(0, (scaledH - stageEl.clientHeight) / 2 + (scaledH > stageEl.clientHeight ? 48 : 0));

    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    };
  }, []);

  const applyZoom = useCallback((nextZoomRaw: number, focalPoint?: { clientX: number; clientY: number }) => {
    const prevZoom = zoomRef.current;
    const prevPan = panRef.current;
    const clampedZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(nextZoomRaw.toFixed(3))));

    if (clampedZoom <= 1.01) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }

    let nextPanX = prevPan.x;
    let nextPanY = prevPan.y;

    if (focalPoint && stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect();
      const cx = focalPoint.clientX - (rect.left + rect.width / 2);
      const cy = focalPoint.clientY - (rect.top + rect.height / 2);
      const ratio = clampedZoom / prevZoom;
      nextPanX = cx - (cx - prevPan.x) * ratio;
      nextPanY = cy - (cy - prevPan.y) * ratio;
    } else {
      const ratio = clampedZoom / prevZoom;
      nextPanX = prevPan.x * ratio;
      nextPanY = prevPan.y * ratio;
    }

    setZoom(clampedZoom);
    setPan(clampPan(nextPanX, nextPanY, clampedZoom));
  }, [clampPan]);

  const resetZoom = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const handleZoomIn = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    applyZoom(zoomRef.current * 1.35);
  }, [applyZoom]);

  const handleZoomOut = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    applyZoom(zoomRef.current / 1.35);
  }, [applyZoom]);

  const getActualSizeZoom = useCallback(() => {
    if (naturalSize && imgRef.current && imgRef.current.offsetWidth > 0) {
      const ratio = naturalSize.width / imgRef.current.offsetWidth;
      if (ratio > 1.15) {
        return Math.min(MAX_ZOOM, Math.max(1.25, ratio));
      }
    }
    return 2.25;
  }, [naturalSize]);

  const handleToggleActualSize = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (zoomRef.current > 1.05) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
    } else {
      const target = getActualSizeZoom();
      applyZoom(target, e ? { clientX: e.clientX, clientY: e.clientY } : undefined);
    }
  }, [applyZoom, getActualSizeZoom]);

  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const factor = Math.exp(-e.deltaY * 0.002);
      const nextZoom = zoomRef.current * factor;
      applyZoom(nextZoom, { clientX: e.clientX, clientY: e.clientY });
    };

    stageEl.addEventListener('wheel', handleWheel, { passive: false });
    return () => stageEl.removeEventListener('wheel', handleWheel);
  }, [applyZoom, currentIndex]);

  const handlePointerDown = (e: React.PointerEvent<HTMLImageElement>) => {
    if (e.button !== 0) return;
    if (zoomRef.current <= 1.01) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
    didDragRef.current = false;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      panX: panRef.current.x,
      panY: panRef.current.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      didDragRef.current = true;
    }
    setPan(clampPan(dragStartRef.current.panX + dx, dragStartRef.current.panY + dy, zoomRef.current));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!dragStartRef.current) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragStartRef.current = null;
    setIsDragging(false);
    setTimeout(() => {
      didDragRef.current = false;
    }, 0);
  };

  const handlePrev = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (images.length <= 1) return;
    setCurrentIndex((prev) => (prev - 1 + images.length) % images.length);
  }, [images.length]);

  const handleNext = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (images.length <= 1) return;
    setCurrentIndex((prev) => (prev + 1) % images.length);
  }, [images.length]);

  const handleCopyImage = useCallback(async (e?: React.SyntheticEvent) => {
    e?.stopPropagation();
    e?.preventDefault();
    if (!currentImage) return;

    // 1. Electron environment: native clipboard image copy
    const electron = (window as any).electron;
    if (electron && typeof electron.copyImage === 'function') {
      try {
        const result = await electron.copyImage({ url: currentImage.url });
        if (result && result.ok) {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
          return;
        }
      } catch (err) {
        console.error('Electron copyImage IPC error:', err);
      }
    }

    // 2. Browser standard clipboard API
    try {
      if (navigator.clipboard && typeof ClipboardItem !== 'undefined') {
        const response = await fetch(currentImage.url);
        const blob = await response.blob();
        let pngBlob = blob;
        if (blob.type !== 'image/png') {
          pngBlob = await convertBlobToPng(blob);
        }
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': pngBlob })
        ]);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
        return;
      }
    } catch (err) {
      console.warn('Direct clipboard.write failed, trying text fallback:', err);
    }

    // 3. Fallback: Copy direct URL
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(currentImage.url);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch (err) {
      console.error('Copy fallback failed:', err);
    }
  }, [currentImage]);

  useEscapeKey(!!currentImage, onClose, 100);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        if (images.length > 1) {
          e.preventDefault();
          handlePrev();
        }
      } else if (e.key === 'ArrowRight') {
        if (images.length > 1) {
          e.preventDefault();
          handleNext();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        handleCopyImage();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        applyZoom(zoomRef.current * 1.25);
      } else if (e.key === '-') {
        e.preventDefault();
        applyZoom(zoomRef.current / 1.25);
      } else if (e.key === '0') {
        e.preventDefault();
        setZoom(1);
        setPan({ x: 0, y: 0 });
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handlePrev, handleNext, handleCopyImage, applyZoom]);

  const handleDownload = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (!currentImage) return;
    const fileName = currentImage.name || currentImage.url.split('/').pop()?.split('?')[0] || 'image.png';
    await downloadFile(currentImage.url, fileName);
  };

  if (!currentImage) return null;

  const zoomPercent = Math.round(zoom * 100);

  return (
    <div
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-black/90 backdrop-blur-md p-4 overflow-hidden select-none"
      onClick={() => {
        if (didDragRef.current) return;
        onClose();
      }}
    >
      <div
        className="absolute top-0 left-0 right-0 p-4 flex justify-between items-center gap-3 bg-gradient-to-b from-black/75 via-black/40 to-transparent z-30"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-zinc-200 text-sm font-medium truncate min-w-0 flex-1">
          {currentImage.name || 'Image'}
          <span className="ml-3 text-zinc-400 font-normal">({currentIndex + 1} / {images.length})</span>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          {/* Zoom Controls */}
          <div className="flex items-center bg-zinc-800/85 border border-white/10 rounded-lg p-0.5 shadow-sm">
            <Tooltip content={t('imageModal.zoomOutLabel', 'Dézoomer')} shortcut="-" side="bottom">
              <button
                type="button"
                onClick={handleZoomOut}
                disabled={zoom <= 1.01}
                className="p-1.5 text-zinc-300 hover:text-white disabled:opacity-35 disabled:pointer-events-none hover:bg-zinc-700/80 rounded-md transition-colors cursor-pointer"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
            </Tooltip>
            <Tooltip
              content={
                zoom > 1.05
                  ? t('imageModal.resetZoom', 'Réinitialiser le zoom (100%)')
                  : t('imageModal.actualSizeHint', 'Double-clic : taille réelle / ajustée')
              }
              side="bottom"
            >
              <button
                type="button"
                onClick={(e) => (zoom > 1.05 ? resetZoom(e) : handleToggleActualSize(e))}
                className="px-2 py-1 text-xs font-mono font-semibold text-zinc-200 hover:text-white hover:bg-zinc-700/80 rounded-md transition-colors min-w-[52px] text-center cursor-pointer"
              >
                {zoomPercent}%
              </button>
            </Tooltip>
            <Tooltip content={t('imageModal.zoomInLabel', 'Zoomer')} shortcut="+" side="bottom">
              <button
                type="button"
                onClick={handleZoomIn}
                disabled={zoom >= MAX_ZOOM}
                className="p-1.5 text-zinc-300 hover:text-white disabled:opacity-35 disabled:pointer-events-none hover:bg-zinc-700/80 rounded-md transition-colors cursor-pointer"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
            </Tooltip>
          </div>

          <Tooltip
            content={copied ? t('imageModal.copied', 'Image copiée !') : t('imageModal.copyImage', "Copier l'image")}
            shortcut={copied ? undefined : 'Ctrl+C'}
            side="bottom"
          >
            <button
              type="button"
              onClick={handleCopyImage}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                copied
                  ? 'bg-emerald-600/30 text-emerald-300 border border-emerald-500/50'
                  : 'text-zinc-300 hover:text-white bg-zinc-800/80 hover:bg-zinc-700/80 border border-white/10'
              }`}
            >
              {copied ? (
                <>
                  <Check className="w-4 h-4 text-emerald-400" />
                  <span className="hidden sm:inline">{t('imageModal.copied', 'Image copiée !')}</span>
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4" />
                  <span className="hidden sm:inline">{t('imageModal.copyImage', "Copier l'image")}</span>
                </>
              )}
            </button>
          </Tooltip>

          <Tooltip content={t('imageModal.download', 'Télécharger')} side="bottom">
            <button
              type="button"
              onClick={handleDownload}
              className="p-2 text-zinc-400 hover:text-white bg-zinc-800/60 hover:bg-zinc-700/80 border border-white/10 rounded-lg transition-colors cursor-pointer"
            >
              <Download className="w-4 h-4" />
            </button>
          </Tooltip>

          <Tooltip content={t('imageModal.close', 'Fermer')} shortcut="Esc" side="bottom">
            <button
              type="button"
              className="p-2 text-zinc-400 hover:text-white bg-zinc-800/60 hover:bg-zinc-700/80 border border-white/10 rounded-lg transition-colors cursor-pointer ml-1"
              onClick={onClose}
            >
              <X className="w-5 h-5" />
            </button>
          </Tooltip>
        </div>
      </div>

      <div
        ref={stageRef}
        className="relative w-full h-full flex items-center justify-center overflow-hidden"
      >
        {images.length > 1 && (
          <div className="absolute left-3 sm:left-5 z-20" onClick={(e) => e.stopPropagation()}>
            <Tooltip content={t('imageModal.previous', 'Image précédente')} shortcut="←" side="right">
              <button
                type="button"
                onClick={handlePrev}
                aria-label={t('imageModal.previous', 'Image précédente')}
                className="p-3 text-white bg-zinc-900/70 hover:bg-zinc-800/90 border border-white/15 rounded-full transition-all backdrop-blur-sm cursor-pointer shadow-lg hover:scale-105 active:scale-95"
              >
                <ChevronLeft className="w-6 h-6" />
              </button>
            </Tooltip>
          </div>
        )}

        <div className="relative flex items-center justify-center max-w-full max-h-full">
          <img
            ref={imgRef}
            src={currentImage.url}
            alt={currentImage.name || 'Preview'}
            draggable={false}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth && img.naturalHeight) {
                setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
              }
            }}
            style={{
              transform: isCurrentSpoilerMasked
                ? 'scale(1)'
                : `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              transition: isDragging ? 'none' : 'transform 140ms cubic-bezier(0.2, 0.8, 0.2, 1)',
              touchAction: 'none',
            }}
            className={`max-w-full max-h-[80vh] object-contain shadow-2xl select-none origin-center transition-[filter] duration-200 ${
              isCurrentSpoilerMasked
                ? 'blur-2xl brightness-50 pointer-events-none rounded-lg'
                : zoom > 1.01
                ? isDragging
                  ? 'cursor-grabbing'
                  : 'cursor-grab'
                : 'cursor-zoom-in'
            }`}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              if (!isCurrentSpoilerMasked) handleToggleActualSize(e);
            }}
            onPointerDown={isCurrentSpoilerMasked ? undefined : handlePointerDown}
            onPointerMove={isCurrentSpoilerMasked ? undefined : handlePointerMove}
            onPointerUp={isCurrentSpoilerMasked ? undefined : handlePointerUp}
            onPointerCancel={isCurrentSpoilerMasked ? undefined : handlePointerUp}
            onContextMenu={(e) => {
              e.stopPropagation();
              if (!isCurrentSpoilerMasked) handleCopyImage(e);
            }}
            title={
              isCurrentSpoilerMasked
                ? undefined
                : t('imageModal.actualSizeHint', 'Double-clic : taille réelle / ajustée')
            }
          />

          {isCurrentSpoilerMasked && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setRevealedUrls((prev) => {
                  const next = new Set(prev);
                  next.add(currentImage.url);
                  return next;
                });
              }}
              className="absolute inset-0 flex items-center justify-center cursor-pointer"
            >
              <span className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-zinc-900/90 hover:bg-zinc-800 border border-zinc-600 text-sm font-bold tracking-widest text-zinc-100 uppercase shadow-xl">
                <EyeOff className="w-4 h-4" />
                {t('messageInput.spoilerBadge', 'SPOILER')} — {t('chatArea.clickToRevealAttachment', 'Cliquer pour afficher')}
              </span>
            </button>
          )}
        </div>

        {images.length > 1 && (
          <div className="absolute right-3 sm:right-5 z-20" onClick={(e) => e.stopPropagation()}>
            <Tooltip content={t('imageModal.next', 'Image suivante')} shortcut="→" side="left">
              <button
                type="button"
                onClick={handleNext}
                aria-label={t('imageModal.next', 'Image suivante')}
                className="p-3 text-white bg-zinc-900/70 hover:bg-zinc-800/90 border border-white/15 rounded-full transition-all backdrop-blur-sm cursor-pointer shadow-lg hover:scale-105 active:scale-95"
              >
                <ChevronRight className="w-6 h-6" />
              </button>
            </Tooltip>
          </div>
        )}
      </div>

      {images.length > 1 && (
        <div
          className="absolute bottom-4 left-1/2 -translate-x-1/2 flex gap-2 overflow-x-auto max-w-[90%] p-2 rounded-xl bg-black/55 border border-white/10 backdrop-blur-md no-scrollbar z-30"
          onClick={(e) => e.stopPropagation()}
        >
          {images.map((img, idx) => {
            const thumbMasked = Boolean(img.spoiler) && !revealedUrls.has(img.url);
            return (
              <button
                key={`${img.messageId}-${idx}`}
                ref={(el) => {
                  thumbRefs.current[idx] = el;
                }}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setCurrentIndex(idx);
                }}
                className={`relative w-12 h-12 rounded-md overflow-hidden cursor-pointer border-2 transition-all shrink-0 ${
                  idx === currentIndex
                    ? 'border-indigo-500 scale-110 shadow-lg shadow-indigo-500/20'
                    : 'border-transparent opacity-55 hover:opacity-100 hover:border-zinc-500'
                }`}
              >
                <img
                  src={img.url}
                  alt={img.name || `Image ${idx + 1}`}
                  className={`w-full h-full object-cover ${
                    thumbMasked ? 'blur-md scale-110 brightness-50' : ''
                  }`}
                />
                {thumbMasked && (
                  <span className="absolute inset-0 flex items-center justify-center text-white/90">
                    <EyeOff className="w-3.5 h-3.5" />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
