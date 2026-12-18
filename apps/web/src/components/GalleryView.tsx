import { useEffect, useState } from 'react';
import { Download, FileText, Loader2, X } from 'lucide-react';
import { useStore } from '../lib/store';
import type { GalleryAttachment } from '../lib/api';
import { AttachmentView, fmtSize, useAttachmentUrl } from './AttachmentView';
import { Button, cx } from './ui';

const FILTERS: { key: string; label: string }[] = [
  { key: '', label: 'Semua' },
  { key: 'image', label: 'Gambar' },
  { key: 'audio', label: 'Audio' },
  { key: 'video', label: 'Video' },
  { key: 'html', label: 'Web HTML' },
  { key: 'text', label: 'Teks' },
  { key: 'other', label: 'Lainnya' },
];

function GalleryThumb({ att }: { att: GalleryAttachment }) {
  const url = useAttachmentUrl(att.id, att.kind === 'image');
  if (att.kind === 'image' && url) {
    return <img src={url} alt={att.name} className="h-28 w-full rounded-t-md object-cover" loading="lazy" />;
  }
  return (
    <div className="flex h-28 w-full items-center justify-center rounded-t-md bg-surface-container text-on-surface-variant">
      {att.kind === 'image' ? <Loader2 size={18} className="animate-spin" aria-hidden /> : <FileText size={22} aria-hidden />}
    </div>
  );
}

/** Pratinjau HTML statis: iframe sandbox tanpa allow-same-origin. */
function HtmlPreview({ att }: { att: GalleryAttachment }) {
  const s = useStore();
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    s.client.attachmentBlob(att.id)
      .then((blob) => blob.text())
      .then((text) => { if (!cancelled) setHtml(text); })
      .catch(() => { if (!cancelled) setHtml(''); });
    return () => { cancelled = true; };
  }, [att.id, s.client]);
  if (html === null) {
    return <div className="flex h-40 items-center justify-center text-on-surface-variant"><Loader2 size={18} className="animate-spin" aria-hidden /></div>;
  }
  return (
    <iframe
      title={`Pratinjau ${att.name}`}
      sandbox="allow-scripts"
      srcDoc={html}
      className="h-[60vh] w-full rounded-md border border-outline-variant bg-white"
    />
  );
}

export function GalleryView() {
  const s = useStore();
  const [filter, setFilter] = useState('');
  const [items, setItems] = useState<GalleryAttachment[] | null>(null);
  const [selected, setSelected] = useState<GalleryAttachment | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setItems(null);
    setError('');
    s.client.listAttachments(filter || undefined)
      .then((list) => { if (!cancelled) setItems(list); })
      .catch((err) => { if (!cancelled) setError((err as { message?: string }).message ?? 'Galeri gagal dimuat.'); });
    return () => { cancelled = true; };
  }, [filter, s.client]);

  const download = async (att: GalleryAttachment) => {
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

  return (
    <div className="scroll-area min-w-0 flex-1 overflow-y-auto">
      <div className="page-fluid py-5">
        <h1 className="font-title text-title-lg text-on-surface">Project / Galeri</h1>
        <p className="mt-1 font-body text-body-sm text-on-surface-variant">
          Semua berkas dan hasil generate di workspace ini. Web HTML hasil prompt dapat dipratinjau langsung dalam sandbox.
        </p>

        <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="Filter jenis berkas">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={cx(
                'inline-flex h-9 cursor-pointer items-center rounded-full px-3 font-label text-label-md max-md:h-11',
                filter === f.key ? 'bg-primary-container text-on-primary-container' : 'bg-surface-container text-on-surface-variant hover:text-on-surface',
              )}
            >
              {f.label}
            </button>
          ))}
        </div>

        {error && <p className="mt-4 font-body text-body-md text-error" role="alert">{error}</p>}
        {items === null && !error && (
          <p className="mt-6 flex items-center gap-2 font-body text-body-md text-on-surface-variant" role="status">
            <Loader2 size={16} className="animate-spin" aria-hidden /> Memuat galeri…
          </p>
        )}
        {items !== null && items.length === 0 && (
          <p className="mt-6 font-body text-body-md text-on-surface-variant">
            Belum ada berkas. Lampirkan berkas dari composer atau minta agent membuat gambar — hasilnya muncul di sini.
          </p>
        )}

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {(items ?? []).map((att) => (
            <article key={att.id} className="glass-card overflow-hidden rounded-lg">
              <button type="button" onClick={() => setSelected(att)} className="block w-full cursor-pointer text-left" aria-label={`Pratinjau ${att.name}`}>
                <GalleryThumb att={att} />
                <span className="block px-3 pt-2">
                  <span className="block truncate font-body text-body-sm text-on-surface">{att.name}</span>
                  <span className="block font-label text-label-sm text-on-surface-variant">
                    {fmtSize(att.size)} · {att.source === 'generated' ? 'hasil generate' : 'unggahan'}
                  </span>
                </span>
              </button>
              <div className="px-3 pb-3 pt-1">
                <button type="button" onClick={() => void download(att)} className="inline-flex cursor-pointer items-center gap-1 font-label text-label-sm text-on-surface-variant hover:text-on-surface" aria-label={`Unduh ${att.name}`}>
                  <Download size={13} aria-hidden /> Unduh
                </button>
              </div>
            </article>
          ))}
        </div>
      </div>

      {selected && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label={`Pratinjau ${selected.name}`}>
          <div className="glass-card max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-t-lg p-4 sm:rounded-lg">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="truncate font-title text-title-md text-on-surface">{selected.name}</h2>
                <p className="font-label text-label-sm text-on-surface-variant">
                  {selected.mimeType} · {fmtSize(selected.size)} · {selected.source === 'generated' ? 'hasil generate' : 'unggahan'}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button variant="secondary" size="sm" onClick={() => void download(selected)}>
                  <Download size={14} aria-hidden /> Unduh
                </Button>
                <button type="button" aria-label="Tutup pratinjau" className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-sm text-on-surface-variant hover:bg-surface-container max-md:h-11 max-md:w-11" onClick={() => setSelected(null)}>
                  <X size={16} aria-hidden />
                </button>
              </div>
            </div>
            {selected.kind === 'html' ? (
              <HtmlPreview att={selected} />
            ) : (
              <AttachmentView att={{ id: selected.id, name: selected.name, mimeType: selected.mimeType, size: selected.size }} compact />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
