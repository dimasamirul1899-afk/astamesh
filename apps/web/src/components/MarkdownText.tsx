// Pembungkus malas untuk renderer Markdown: stack react-markdown +
// remark/rehype (~100 kB gzip) tidak ikut bundel awal. Chunk dimuat
// sekali saat pesan pertama dirender; selama memuat, teks tampil polos
// dalam wadah yang sama agar tata letak tidak melompat.
import { Suspense, lazy, memo } from 'react';

const HeavyMarkdownText = lazy(() =>
  import('./Markdown').then((m) => ({ default: m.MarkdownText })),
);

export const MarkdownText = memo(function MarkdownText({ text }: { text: string }) {
  return (
    <Suspense
      fallback={
        <div className="font-body text-body-md break-words whitespace-pre-wrap text-on-surface">{text}</div>
      }
    >
      <HeavyMarkdownText text={text} />
    </Suspense>
  );
});
