import { useEffect, useRef, useState } from 'react';
import { Download, Eye, FileText, Loader2, X } from 'lucide-react';
import { useStore } from '../lib/store';
import type { MessageAttachment } from '../lib/types';
import { cx } from './ui';
import { ImageLightbox } from './ImageLightbox';

// Cache URL objek per lampiran agar daftar pesan tidak mengunduh ulang.
const blobCache = new Map<string, Promise<string>>();

export function useAttachmentUrl(id: string, thumb = false): string | null {
  const s = useStore();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const key = `${id}:${thumb ? 'thumb' : 'full'}`;
    let cancelled = false;
    let promise = blobCache.get(key);
    if (!promise) {
      promise = s.client.attachmentBlob(id, { thumb }).then((blob) => URL.createObjectURL(blob));
      blobCache.set(key, promise);
    }
    promise.then((u) => { if (!cancelled) setUrl(u); }).catch(() => { blobCache.delete(key); });
    return () => { cancelled = true; };
  }, [id, thumb, s.client]);
  return url;
}

export function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

export function AttachmentView({ att, compact = false }: { att: MessageAttachment; compact?: boolean }) {
  const s = useStore();
  const isImage = att.mimeType.startsWith('image/');
  const isAudio = att.mimeType.startsWith('audio/');
  const isVideo = att.mimeType.startsWith('video/');
  const isHtml = att.mimeType === 'text/html' || /\.html?$/i.test(att.name);
  const thumbUrl = useAttachmentUrl(att.id, isImage);
  const fullUrl = useAttachmentUrl(att.id, false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [htmlPreviewOpen, setHtmlPreviewOpen] = useState(false);

  const download = async () => {
    try {
      const blob = await s.client.attachmentBlob(att.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = att.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (err) {
      s.toast((err as { message?: string }).message ?? 'Unduhan gagal.', 'error');
    }
  };

  if (isImage) {
    const src = thumbUrl ?? fullUrl;
    const lightboxSrc = fullUrl ?? thumbUrl;
    return (
      <figure className={cx('mt-2', compact && 'mt-0')}>
        {src ? (
          <button type="button" onClick={() => setLightboxOpen(true)} className="block cursor-pointer" aria-label={`Lihat gambar ${att.name} layar penuh`}>
            <img src={src} alt={att.name} className="max-h-64 w-auto max-w-full rounded-md border border-outline-variant object-contain" loading="lazy" />
          </button>
        ) : (
          <div className="flex h-32 w-48 items-center justify-center rounded-md border border-outline-variant text-on-surface-variant" role="status" aria-label="Memuat gambar">
            <Loader2 size={18} className="animate-spin" aria-hidden />
          </div>
        )}
        <figcaption className="mt-1 flex items-center gap-2 font-label text-label-sm text-on-surface-variant">
          <span className="truncate">{att.name} · {fmtSize(att.size)}</span>
          <button type="button" onClick={() => void download()} className="inline-flex cursor-pointer items-center gap-1 hover:text-on-surface" aria-label={`Unduh ${att.name}`}>
            <Download size={13} aria-hidden /> Unduh
          </button>
        </figcaption>
        {lightboxOpen && lightboxSrc ? (
          <ImageLightbox
            src={lightboxSrc}
            name={att.name}
            onClose={() => setLightboxOpen(false)}
            onDownload={() => void download()}
          />
        ) : null}
      </figure>
    );
  }

  if (isAudio) {
    return (
      <div className={cx('mt-2 flex max-w-md flex-col gap-1', compact && 'mt-0')}>
        {fullUrl ? <audio controls src={fullUrl} className="w-full" aria-label={att.name} /> : <span className="font-label text-label-sm text-on-surface-variant">Memuat audio…</span>}
        <span className="font-label text-label-sm text-on-surface-variant">{att.name} · {fmtSize(att.size)}</span>
      </div>
    );
  }

  if (isVideo) {
    return (
      <figure className={cx('mt-2', compact && 'mt-0')}>
        {fullUrl ? (
          <video controls src={fullUrl} className="max-h-80 w-auto max-w-full rounded-md border border-outline-variant" aria-label={att.name} />
        ) : (
          <div className="flex h-32 w-56 items-center justify-center rounded-md border border-outline-variant text-on-surface-variant" role="status" aria-label="Memuat video">
            <Loader2 size={18} className="animate-spin" aria-hidden />
          </div>
        )}
        <figcaption className="mt-1 flex items-center gap-2 font-label text-label-sm text-on-surface-variant">
          <span className="truncate">{att.name} · {fmtSize(att.size)}</span>
          <button type="button" onClick={() => void download()} className="inline-flex cursor-pointer items-center gap-1 hover:text-on-surface" aria-label={`Unduh ${att.name}`}>
            <Download size={13} aria-hidden /> Unduh
          </button>
        </figcaption>
      </figure>
    );
  }

  if (isHtml) {
    return (
      <div className={cx('mt-2', compact && 'mt-0')}>
        <div className="flex max-w-md flex-wrap items-center gap-2 rounded-md border border-outline-variant bg-surface-container px-3 py-2">
          <FileText size={16} aria-hidden className="shrink-0 text-on-surface-variant" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-body text-body-sm text-on-surface">{att.name}</span>
            <span className="block font-label text-label-sm text-on-surface-variant">{fmtSize(att.size)} · Web HTML</span>
          </span>
          <button
            type="button"
            onClick={() => setHtmlPreviewOpen(true)}
            className="inline-flex min-h-10 cursor-pointer items-center gap-1 rounded-sm bg-primary px-3 font-label text-label-lg text-on-primary"
            aria-label={`Pratinjau ${att.name}`}
          >
            <Eye size={14} aria-hidden /> Pratinjau
          </button>
          <button
            type="button"
            onClick={() => void download()}
            className="inline-flex min-h-10 cursor-pointer items-center gap-1 rounded-sm px-2 font-label text-label-lg text-on-surface-variant hover:text-on-surface"
            aria-label={`Unduh ${att.name}`}
          >
            <Download size={14} aria-hidden /> Unduh
          </button>
        </div>
        {htmlPreviewOpen ? <HtmlPreviewDialog att={att} onClose={() => setHtmlPreviewOpen(false)} /> : null}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => void download()}
      className="mt-2 inline-flex max-w-full cursor-pointer items-center gap-2 rounded-md border border-outline-variant bg-surface-container px-3 py-2 text-left hover:bg-surface-container-high"
      aria-label={`Unduh ${att.name}`}
    >
      <FileText size={16} aria-hidden className="shrink-0 text-on-surface-variant" />
      <span className="min-w-0">
        <span className="block truncate font-body text-body-sm text-on-surface">{att.name}</span>
        <span className="block font-label text-label-sm text-on-surface-variant">{fmtSize(att.size)} · ketuk untuk unduh</span>
      </span>
      <Download size={15} aria-hidden className="shrink-0 text-on-surface-variant" />
    </button>
  );
}

/** Pratinjau web HTML hasil agent: iframe sandbox (skrip jalan, origin terisolasi). */
export function HtmlPreviewDialog({ att, onClose }: { att: MessageAttachment; onClose: () => void }) {
  const s = useStore();
  const [html, setHtml] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let cancelled = false;
    s.client.attachmentBlob(att.id)
      .then((blob) => blob.text())
      .then((text) => { if (!cancelled) setHtml(text); })
      .catch(() => { if (!cancelled) setHtml(''); });
    return () => { cancelled = true; };
  }, [att.id, s.client]);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3" role="dialog" aria-modal="true" aria-label={`Pratinjau ${att.name}`} onClick={onClose}>
      <div className="flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-lg bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2 border-b border-outline-variant px-3 py-2">
          <span className="min-w-0 truncate font-label text-label-lg text-on-surface">{att.name}</span>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Tutup pratinjau"
            className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-sm text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
          >
            <X size={18} aria-hidden />
          </button>
        </div>
        {html === null ? (
          <div className="flex h-48 items-center justify-center text-on-surface-variant"><Loader2 size={20} className="animate-spin" aria-hidden /></div>
        ) : (
          <iframe
            title={`Pratinjau ${att.name}`}
            sandbox="allow-scripts"
            srcDoc={html}
            className="h-[70dvh] w-full bg-white"
          />
        )}
      </div>
    </div>
  );
}

export function AttachmentList({ attachments }: { attachments?: MessageAttachment[] }) {
  if (!attachments?.length) return null;
  return (
    <div>
      {attachments.map((a) => <AttachmentView key={a.id} att={a} />)}
    </div>
  );
}
