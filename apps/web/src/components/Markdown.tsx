// Rendering Markdown aman untuk pesan chat.
//
// Keamanan: react-markdown tanpa rehype-raw (HTML mentah dari isi pesan
// tidak pernah menjadi elemen), ditambah rehype-sanitize sebagai lapis
// kedua. URL javascript: ditolak sanitizer dan pemeriksa tautan di sini.
// Gambar eksternal tidak dimuat otomatis (privasi) — ditampilkan sebagai
// tautan. Mention @handle diwarnai ulang oleh plugin rehype setelah
// sanitasi, jadi parser tidak merusak highlight yang sudah ada.
import { memo, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';

// Skema bawaan GitHub + <u> untuk garis bawah dari __teks__.
const sanitizeSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'u'],
};
import { visit } from 'unist-util-visit';
import type { Element, Root, Text } from 'hast';
import { Check, Copy } from 'lucide-react';
import { agentColorByHandle } from './ui';

/** `__teks__` → garis bawah; `**teks**` tetap tebal. Dibedakan dari
 *  offset sumber mdast karena keduanya menjadi node strong yang sama. */
function remarkUnderline() {
  return (tree: unknown, file: { value?: unknown }) => {
    const source = typeof file.value === 'string' ? file.value : '';
    visit(tree as never, 'strong', (node: {
      position?: { start?: { offset?: number } };
      data?: Record<string, unknown>;
      type: string;
    }) => {
      const offset = node.position?.start?.offset;
      if (offset !== undefined && source.slice(offset, offset + 2) === '__') {
        // mdast-util-to-hast menghormati data.hName pada node strong.
        node.data = { ...(node.data ?? {}), hName: 'u' };
      }
    });
  };
}

const MENTION_RE = /(?<![A-Za-z0-9_.-])(@[A-Za-z0-9_-]+)/g;

/** Warnai @handle pada node teks (di luar code/pre/tautan). Berjalan
 *  setelah sanitasi; span yang dibangun hanya berisi teks mention. */
function rehypeMentions() {
  return (tree: Root) => {
    visit(tree, 'text', (node: Text, index, parent) => {
      if (!parent || index === undefined) return;
      if (parent.type === 'element' && ['code', 'pre', 'a'].includes(parent.tagName)) return;
      if (!node.value.includes('@')) return;
      const parts = node.value.split(MENTION_RE);
      if (parts.length <= 1) return;
      const replacement: (Text | Element)[] = parts
        .filter((p) => p !== '')
        .map((part) =>
          part.startsWith('@')
            ? {
                type: 'element',
                tagName: 'span',
                properties: {
                  className: ['astamesh-mention'],
                  style: `color:${agentColorByHandle(part)}`,
                },
                children: [{ type: 'text', value: part }],
              }
            : { type: 'text', value: part },
        );
      parent.children.splice(index, 1, ...replacement);
      return index + replacement.length;
    });
  };
}

function childrenToText(children: ReactNode): string {
  if (typeof children === 'string') return children;
  if (typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(childrenToText).join('');
  if (children && typeof children === 'object' && 'props' in children) {
    return childrenToText((children as { props: { children?: ReactNode } }).props.children);
  }
  return '';
}

function CodeBlock({ code, language }: { code: string; language?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch { /* clipboard tidak tersedia */ }
  };
  return (
    <div className="my-2 overflow-hidden rounded-md border border-outline-variant bg-surface-container">
      <div className="flex items-center justify-between gap-2 border-b border-outline-variant px-3 py-1">
        <span className="font-mono text-mono-sm text-on-surface-variant">{language || 'kode'}</span>
        <button
          type="button"
          onClick={() => void copy()}
          aria-label="Salin kode"
          className="inline-flex cursor-pointer items-center gap-1 rounded-xs px-2 py-1 font-label text-label-sm text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface max-md:min-h-10"
        >
          {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />} {copied ? 'Tersalin' : 'Salin'}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 py-2 font-mono text-mono-sm whitespace-pre text-on-surface">
        <code>{code}</code>
      </pre>
    </div>
  );
}

const SAFE_HREF = /^(https?:\/\/|mailto:)/i;

const components: Components = {
  p: ({ children }) => <p className="my-1.5 first:mt-0 last:mb-0">{children}</p>,
  a: ({ href, children }) =>
    href && SAFE_HREF.test(href) ? (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary underline underline-offset-2 break-all hover:opacity-80"
      >
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  // Gambar tidak dimuat otomatis: tampilkan sebagai tautan.
  img: ({ src, alt }) =>
    typeof src === 'string' && /^https?:\/\//i.test(src) ? (
      <a
        href={src}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary underline underline-offset-2 break-all hover:opacity-80"
      >
        {alt ? `Gambar: ${alt}` : src}
      </a>
    ) : (
      <span>{alt ?? ''}</span>
    ),
  pre: ({ children }) => {
    const code = childrenToText(children).replace(/\n$/, '');
    const child = Array.isArray(children) ? children[0] : children;
    const className =
      child && typeof child === 'object' && 'props' in child
        ? String((child as { props: { className?: string } }).props.className ?? '')
        : '';
    const language = /language-([\w-]+)/.exec(className)?.[1];
    return <CodeBlock code={code} language={language} />;
  },
  code: ({ children }) => (
    <code className="rounded-xs bg-surface-container px-1 py-0.5 font-mono text-mono-sm break-words">{children}</code>
  ),
  h1: ({ children }) => <h3 className="mt-3 mb-1 font-title text-title-md font-semibold first:mt-0">{children}</h3>,
  h2: ({ children }) => <h3 className="mt-3 mb-1 font-title text-title-md font-semibold first:mt-0">{children}</h3>,
  h3: ({ children }) => <h4 className="mt-3 mb-1 font-body text-body-lg font-semibold first:mt-0">{children}</h4>,
  h4: ({ children }) => <h5 className="mt-2 mb-1 font-body text-body-md font-semibold first:mt-0">{children}</h5>,
  h5: ({ children }) => <h6 className="mt-2 mb-1 font-body text-body-md font-semibold first:mt-0">{children}</h6>,
  h6: ({ children }) => <h6 className="mt-2 mb-1 font-body text-body-md font-semibold first:mt-0">{children}</h6>,
  ul: ({ children }) => <ul className="my-1.5 list-disc space-y-0.5 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-1.5 list-decimal space-y-0.5 pl-5">{children}</ol>,
  li: ({ children }) => <li className="[&>p]:my-0">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 border-outline pl-3 text-on-surface-variant">{children}</blockquote>
  ),
  hr: () => <hr className="my-3 border-outline-variant" />,
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse font-body text-body-sm">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-outline-variant bg-surface-container px-2 py-1 text-left font-semibold">{children}</th>
  ),
  td: ({ children }) => <td className="border border-outline-variant px-2 py-1">{children}</td>,
  del: ({ children }) => <del className="line-through">{children}</del>,
  u: ({ children }) => <u className="underline underline-offset-2">{children}</u>,
};

export const MarkdownText = memo(function MarkdownText({ text }: { text: string }) {
  return (
    <div className="font-body text-body-md break-words text-on-surface">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkUnderline]}
        rehypePlugins={[[rehypeSanitize, sanitizeSchema], rehypeMentions]}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
