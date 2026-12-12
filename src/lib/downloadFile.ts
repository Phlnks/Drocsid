import { getFreshAccessToken } from '../supabase';
import { useInstanceStore } from '../store/instanceStore';

export type PreviewableFileKind = 'pdf' | 'text';

export interface PreviewableFileInfo {
  url: string;
  name: string;
  size?: number;
  mimeType?: string;
  kind: PreviewableFileKind;
}

const TEXT_EXTENSIONS = new Set([
  'txt',
  'json',
  'log',
  'md',
  'markdown',
  'csv',
  'tsv',
  'xml',
  'yml',
  'yaml',
  'ini',
  'conf',
  'cfg',
  'env',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'css',
  'scss',
  'less',
  'html',
  'htm',
  'svg',
  'sql',
  'sh',
  'bash',
  'zsh',
  'bat',
  'ps1',
  'py',
  'rb',
  'go',
  'rs',
  'java',
  'kt',
  'c',
  'cpp',
  'cc',
  'h',
  'hpp',
  'cs',
  'php',
  'toml',
  'gitignore',
  'dockerfile',
]);

export function getBackendBaseUrl(): string {
  let baseUrl =
    useInstanceStore.getState().getCurrentInstance()?.socketUrl ||
    window.location.origin;
  if (baseUrl.includes('file://') || baseUrl.includes('drocsid://')) {
    baseUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3000';
  }
  return baseUrl.replace(/\/+$/, '');
}

export function getFileExtension(fileName?: string, url?: string): string {
  const source = (fileName || url?.split('?')[0] || '').trim();
  if (!source) return '';
  const baseName = source.split('/').pop() || source;
  const idx = baseName.lastIndexOf('.');
  if (idx <= 0 || idx === baseName.length - 1) return '';
  return baseName.slice(idx + 1).toLowerCase();
}

export function detectPreviewableKind(
  fileName?: string,
  mimeType?: string,
  url?: string
): PreviewableFileKind | null {
  const ext = getFileExtension(fileName, url);
  const mime = (mimeType || '').toLowerCase();

  if (ext === 'pdf' || mime === 'application/pdf') {
    return 'pdf';
  }

  if (
    TEXT_EXTENSIONS.has(ext) ||
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/javascript' ||
    mime === 'application/typescript'
  ) {
    return 'text';
  }

  return null;
}

export async function fetchViaDownloadProxy(
  url: string,
  fileName?: string
): Promise<Response> {
  if (url.startsWith('blob:') || url.startsWith('data:')) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Failed to load local file');
    return res;
  }

  const finalName =
    fileName || url.split('/').pop()?.split('?')[0] || 'download';
  const baseUrl = getBackendBaseUrl();
  const proxyUrl = `${baseUrl}/api/download?url=${encodeURIComponent(
    url
  )}&name=${encodeURIComponent(finalName)}`;

  let accessToken = await getFreshAccessToken();
  let response = await fetch(proxyUrl, {
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
  });

  if (response.status === 401) {
    const refreshed = await getFreshAccessToken(true);
    if (refreshed) {
      response = await fetch(proxyUrl, {
        headers: { Authorization: `Bearer ${refreshed}` },
      });
    }
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(text || `HTTP ${response.status}`);
  }

  return response;
}

function triggerBrowserBlobDownload(blob: Blob, fileName: string) {
  const blobUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    window.URL.revokeObjectURL(blobUrl);
  }, 1500);
}

export async function downloadFile(
  url: string,
  fileName?: string
): Promise<{ ok: boolean; canceled?: boolean; error?: string }> {
  if (!url) return { ok: false, error: 'Missing file URL' };
  const finalName =
    fileName || url.split('/').pop()?.split('?')[0] || 'download';

  const electron = (window as any).electron;
  if (electron && typeof electron.downloadFile === 'function') {
    try {
      let targetUrl = url;
      if (url.startsWith('blob:')) {
        const res = await fetch(url);
        const blob = await res.blob();
        targetUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Failed to read blob'));
          reader.readAsDataURL(blob);
        });
      }
      const result = await electron.downloadFile({
        url: targetUrl,
        fileName: finalName,
      });
      if (result && result.canceled) {
        return { ok: false, canceled: true };
      }
      if (result && !result.ok) {
        return { ok: false, error: result.error || 'Electron download failed' };
      }
      return { ok: true };
    } catch (err: any) {
      console.error('Electron download error:', err);
      return { ok: false, error: err?.message || 'Electron download failed' };
    }
  }

  try {
    if (url.startsWith('blob:') || url.startsWith('data:')) {
      const res = await fetch(url);
      const blob = await res.blob();
      triggerBrowserBlobDownload(blob, finalName);
      return { ok: true };
    }

    const response = await fetchViaDownloadProxy(url, finalName);
    const blob = await response.blob();
    triggerBrowserBlobDownload(blob, finalName);
    return { ok: true };
  } catch (err: any) {
    console.error('Download proxy error:', err);
    return { ok: false, error: err?.message || 'Download failed' };
  }
}
