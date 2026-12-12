import { useEffect, useMemo, useState } from 'react';
import {
  X,
  Download,
  Copy,
  Check,
  FileText,
  FileCode,
  Loader2,
  AlertCircle,
  Eye,
  Code2,
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import {
  downloadFile,
  fetchViaDownloadProxy,
  getFileExtension,
  type PreviewableFileInfo,
} from '../../lib/downloadFile';
import { useEscapeKey } from '../../lib/useEscapeKey';
import { useAppStore } from '../../store/appStore';
import { useTranslation } from 'react-i18next';

interface FilePreviewModalProps {
  file: PreviewableFileInfo | null;
  onClose: () => void;
}

const MAX_TEXT_PREVIEW_BYTES = 1.5 * 1024 * 1024; // 1.5 MB text render cap

export default function FilePreviewModal({ file, onClose }: FilePreviewModalProps) {
  const { t } = useTranslation();
  const { addNotification } = useAppStore();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string>('');
  const [isTruncated, setIsTruncated] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [mdMode, setMdMode] = useState<'rendered' | 'raw'>('rendered');
  const [jsonPretty, setJsonPretty] = useState(true);

  useEscapeKey(Boolean(file), onClose, 85);

  const ext = useMemo(
    () => (file ? getFileExtension(file.name, file.url) : ''),
    [file]
  );

  const isMarkdown = ext === 'md' || ext === 'markdown';
  const isJson = ext === 'json';

  useEffect(() => {
    if (!file) {
      setPdfBlobUrl(null);
      setTextContent('');
      setError(null);
      setIsTruncated(false);
      return;
    }

    let cancelled = false;
    let createdBlobUrl: string | null = null;
    setLoading(true);
    setError(null);
    setCopied(false);
    setIsTruncated(false);
    setMdMode('rendered');
    setJsonPretty(true);

    const loadPreview = async () => {
      try {
        const response = await fetchViaDownloadProxy(file.url, file.name);
        if (cancelled) return;

        if (file.kind === 'pdf') {
          const rawBlob = await response.blob();
          if (cancelled) return;
          const pdfBlob =
            rawBlob.type === 'application/pdf'
              ? rawBlob
              : new Blob([rawBlob], { type: 'application/pdf' });
          createdBlobUrl = window.URL.createObjectURL(pdfBlob);
          setPdfBlobUrl(createdBlobUrl);
          setTextContent('');
        } else {
          const rawBlob = await response.blob();
          if (cancelled) return;
          if (rawBlob.size > MAX_TEXT_PREVIEW_BYTES) {
            const slice = rawBlob.slice(0, MAX_TEXT_PREVIEW_BYTES);
            const partialText = await slice.text();
            if (cancelled) return;
            setTextContent(partialText);
            setIsTruncated(true);
          } else {
            const fullText = await rawBlob.text();
            if (cancelled) return;
            setTextContent(fullText);
          }
          setPdfBlobUrl(null);
        }
      } catch (err: any) {
        if (!cancelled) {
          setError(err?.message || t('filePreview.loadError', 'Impossible de charger la prévisualisation.'));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void loadPreview();

    return () => {
      cancelled = true;
      if (createdBlobUrl) {
        window.URL.revokeObjectURL(createdBlobUrl);
      }
    };
  }, [file]);

  if (!file) return null;

  const formattedJsonText = (() => {
    if (!isJson || !jsonPretty || !textContent) return textContent;
    try {
      return JSON.stringify(JSON.parse(textContent), null, 2);
    } catch {
      return textContent;
    }
  })();

  const displayedText = isJson ? formattedJsonText : textContent;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(displayedText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      addNotification(t('filePreview.copyError', 'Impossible de copier dans le presse-papiers.'), 'error');
    }
  };

  const handleDownload = async () => {
    setIsDownloading(true);
    try {
      const res = await downloadFile(file.url, file.name);
      if (!res.ok && !res.canceled) {
        addNotification(t('filePreview.downloadError', 'Échec du téléchargement du fichier.'), 'error');
      }
    } finally {
      setIsDownloading(false);
    }
  };

  const formatSize = (bytes?: number) => {
    if (!bytes || bytes <= 0) return null;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  };

  const sizeLabel = formatSize(file.size);

  return (
    <div
      className="fixed inset-0 z-[95] bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        className="bg-zinc-900 border border-zinc-700/80 rounded-xl shadow-2xl w-full max-w-5xl h-[88vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 bg-zinc-950/90 border-b border-zinc-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-lg bg-indigo-500/15 text-indigo-400 shrink-0">
              {file.kind === 'pdf' ? (
                <FileText className="w-5 h-5" />
              ) : (
                <FileCode className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-sm sm:text-base font-semibold text-zinc-100 truncate">
                  {file.name}
                </h3>
                {ext && (
                  <span className="px-1.5 py-0.5 text-[10px] font-bold uppercase rounded bg-zinc-800 text-zinc-300 border border-zinc-700 shrink-0">
                    {ext}
                  </span>
                )}
              </div>
              {sizeLabel && (
                <p className="text-xs text-zinc-400">{sizeLabel}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {file.kind === 'text' && isMarkdown && !loading && !error && (
              <div className="hidden sm:flex items-center bg-zinc-800 border border-zinc-700 rounded-lg p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setMdMode('rendered')}
                  className={`flex items-center gap-1 px-2 py-1 rounded-md transition-colors ${
                    mdMode === 'rendered'
                      ? 'bg-indigo-500 text-white'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" />
                  {t('filePreview.rendered', 'Rendu')}
                </button>
                <button
                  type="button"
                  onClick={() => setMdMode('raw')}
                  className={`flex items-center gap-1 px-2 py-1 rounded-md transition-colors ${
                    mdMode === 'raw'
                      ? 'bg-indigo-500 text-white'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  <Code2 className="w-3.5 h-3.5" />
                  {t('filePreview.raw', 'Brut')}
                </button>
              </div>
            )}

            {file.kind === 'text' && isJson && !loading && !error && (
              <button
                type="button"
                onClick={() => setJsonPretty((p) => !p)}
                className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 transition-colors"
              >
                <Code2 className="w-3.5 h-3.5 text-indigo-400" />
                {jsonPretty ? t('filePreview.raw', 'Brut') : t('filePreview.formatJson', 'Formater JSON')}
              </button>
            )}

            {file.kind === 'text' && !loading && !error && (
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 transition-colors"
                title={t('filePreview.copyContent', 'Copier le contenu')}
              >
                {copied ? (
                  <Check className="w-4 h-4 text-emerald-400" />
                ) : (
                  <Copy className="w-4 h-4" />
                )}
                <span className="hidden sm:inline">
                  {copied ? t('filePreview.copied', 'Copié') : t('filePreview.copy', 'Copier')}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={handleDownload}
              disabled={isDownloading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-medium transition-colors disabled:opacity-50"
              title={t('imageModal.download', 'Télécharger')}
            >
              {isDownloading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              <span className="hidden sm:inline">{t('imageModal.download', 'Télécharger')}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors"
              title={t('common.close', 'Fermer')}
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 relative bg-zinc-950/60 flex flex-col">
          {loading ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 text-zinc-400">
              <Loader2 className="w-8 h-8 animate-spin text-indigo-500" />
              <span className="text-sm">{t('filePreview.loading', "Chargement de l'aperçu...")}</span>
            </div>
          ) : error ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-4 p-6 text-center">
              <AlertCircle className="w-10 h-10 text-red-400" />
              <div className="space-y-1 max-w-md">
                <p className="text-sm font-semibold text-zinc-200">
                  {t('filePreview.unavailable', 'Aperçu indisponible')}
                </p>
                <p className="text-xs text-zinc-400">{error}</p>
              </div>
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-500 hover:bg-indigo-600 text-white text-sm font-medium transition-colors"
              >
                <Download className="w-4 h-4" />
                {t('filePreview.downloadFile', 'Télécharger le fichier')}
              </button>
            </div>
          ) : file.kind === 'pdf' && pdfBlobUrl ? (
            <iframe
              src={pdfBlobUrl}
              title={file.name}
              className="w-full h-full border-0 bg-white"
            />
          ) : (
            <div className="flex-1 min-h-0 overflow-auto custom-scrollbar p-4 sm:p-6">
              {isTruncated && (
                <div className="mb-4 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-center justify-between gap-2">
                  <span>
                    {t('filePreview.truncatedNotice', "Fichier volumineux : seul le début (1,5 Mo) est affiché dans l'aperçu.")}
                  </span>
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="underline font-medium hover:text-amber-200 shrink-0"
                  >
                    {t('filePreview.downloadFull', 'Télécharger en entier')}
                  </button>
                </div>
              )}

              {isMarkdown && mdMode === 'rendered' ? (
                <div className="prose prose-invert prose-sm max-w-none prose-pre:bg-zinc-900 prose-pre:border prose-pre:border-zinc-800 prose-code:text-indigo-300 prose-a:text-indigo-400">
                  <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]}>
                    {textContent}
                  </ReactMarkdown>
                </div>
              ) : (
                <pre className="font-mono text-xs sm:text-sm text-zinc-200 leading-relaxed whitespace-pre-wrap break-words bg-zinc-900/70 border border-zinc-800 rounded-lg p-4">
                  {displayedText}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
