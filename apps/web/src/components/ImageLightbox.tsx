// Lightbox gambar: popup layar penuh bersih yang hanya berisi gambar
// lampiran, tombol Unduh, dan tombol Tutup. Tutup via ×, klik latar,
// atau Esc. Fokus pindah ke tombol Tutup saat terbuka dan kembali ke
// pemicu saat tertutup.
import { useEffect, useRef } from 'react';
import { Download, X } from 'lucide-react';

export function ImageLightbox({
  src,
  name,
  onClose,
  onDownload,
}: {
  src: string;
  name: string;
  onClose: () => void;
  onDownload: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      previouslyFocused?.focus?.();
    };
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Pratinjau gambar ${name}`}
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/92 p-3 sm:p-6"
    >
      <button
        type="button"
        aria-label="Tutup pratinjau"
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-pointer"
      />
      <img
        src={src}
        alt={name}
        className="pointer-events-none relative max-h-[calc(100dvh-2rem)] max-w-full rounded-md object-contain sm:max-h-[calc(100dvh-3rem)]"
      />
      <div className="absolute right-3 top-3 flex gap-2 sm:right-5 sm:top-5">
        <button
          type="button"
          onClick={onDownload}
          aria-label={`Unduh ${name}`}
          className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-full bg-white/12 text-white backdrop-blur transition hover:bg-white/22 focus-visible:outline-2 focus-visible:outline-white"
        >
          <Download size={20} aria-hidden />
        </button>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label="Tutup"
          className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-full bg-white/12 text-white backdrop-blur transition hover:bg-white/22 focus-visible:outline-2 focus-visible:outline-white"
        >
          <X size={20} aria-hidden />
        </button>
      </div>
    </div>
  );
}
