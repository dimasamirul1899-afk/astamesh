import { useEffect, useState } from 'react';
import { Download, Monitor, Smartphone } from 'lucide-react';
import { fetchDownloads, type DownloadFileInfo, type DownloadsInfo } from '../lib/api';
import { fmtBytes } from '../lib/format';
import { cx } from './ui';

export function useDownloads(baseUrl: string): DownloadsInfo {
  const [info, setInfo] = useState<DownloadsInfo>({ version: null, files: [] });
  useEffect(() => {
    let alive = true;
    fetchDownloads(baseUrl)
      .then((d) => { if (alive) setInfo(d); })
      .catch(() => { if (alive) setInfo({ version: null, files: [] }); });
    return () => { alive = false; };
  }, [baseUrl]);
  return info;
}

function hrefFor(baseUrl: string, file: DownloadFileInfo): string {
  return `${baseUrl.replace(/\/$/, '')}${file.url}`;
}

function platformIcon(platform: DownloadFileInfo['platform']) {
  return platform === 'android' ? Smartphone : Monitor;
}

function platformName(platform: DownloadFileInfo['platform']): string {
  switch (platform) {
    case 'windows': return 'Windows';
    case 'linux-appimage': return 'Linux';
    case 'linux-deb': return 'Linux (.deb)';
    case 'android': return 'Android';
  }
}

const primaryOrder: DownloadFileInfo['platform'][] = ['windows', 'linux-appimage', 'android'];

/** Platform yang paling relevan untuk perangkat ini (dari userAgent). */
function detectPlatform(): DownloadFileInfo['platform'] | null {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'android';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Linux|X11/i.test(ua)) return 'linux-appimage';
  return null;
}

function DownloadRow({ baseUrl, f, hideRail, rail }: { baseUrl: string; f: DownloadFileInfo; hideRail: string; rail: boolean }) {
  const Icon = platformIcon(f.platform);
  return (
    <a
      href={hrefFor(baseUrl, f)}
      download={f.file}
      title={`${platformName(f.platform)} · ${fmtBytes(f.size)}`}
      aria-label={`Unduh AstaMesh untuk ${platformName(f.platform)} (${fmtBytes(f.size)})`}
      className={cx(
        'flex w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1.5 font-body text-body-sm text-on-surface-variant transition-colors duration-[var(--motion-state)] hover:bg-surface-container hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary max-md:min-h-11',
        rail && 'lg:justify-center lg:px-0',
      )}
    >
      <span className="flex items-center gap-2">
        <Icon size={16} className="shrink-0" aria-hidden />
        <span className={hideRail}>{platformName(f.platform)}</span>
      </span>
      <span className={cx('font-mono text-mono-sm tnum', hideRail)}>{fmtBytes(f.size)}</span>
    </a>
  );
}

/**
 * Bagian "Unduh Aplikasi" di sidebar, di atas footer pengguna.
 * Desktop: daftar penuh (mode rail jadi ikon saja). Mobile (<md): satu
 * tombol platform perangkat ini + tautan "platform lain" yang membuka
 * daftar lengkap. Kosong → tidak dirender.
 */
export function SidebarDownloads({ baseUrl, rail }: { baseUrl: string; rail: boolean }) {
  const info = useDownloads(baseUrl);
  const [expanded, setExpanded] = useState(false);
  if (info.files.length === 0) return null;
  const hideRail = rail ? 'lg:hidden' : '';
  const primary = primaryOrder
    .map((p) => info.files.find((f) => f.platform === p))
    .filter((f): f is DownloadFileInfo => !!f);
  const deb = info.files.find((f) => f.platform === 'linux-deb');
  const detected = detectPlatform();
  const preferred =
    primary.find((f) => f.platform === detected) ??
    (detected === 'linux-appimage' ? deb : undefined) ??
    primary[0];
  const PreferredIcon = preferred ? platformIcon(preferred.platform) : Download;

  const fullList = (
    <>
      <ul className="space-y-0.5">
        {primary.map((f) => (
          <li key={f.platform}><DownloadRow baseUrl={baseUrl} f={f} hideRail={hideRail} rail={rail} /></li>
        ))}
      </ul>
      {deb && (
        <p className={cx('px-2 pt-0.5 pb-1 font-label text-label-sm text-on-surface-variant', hideRail)}>
          Linux juga tersedia sebagai{' '}
          <a
            href={hrefFor(baseUrl, deb)}
            download={deb.file}
            className="text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            paket .deb ({fmtBytes(deb.size)})
          </a>
        </p>
      )}
    </>
  );

  return (
    <div className="border-t border-outline-variant px-3 pt-2 pb-1">
      <div className={cx('flex items-center justify-between px-2 py-1', rail && 'lg:justify-center lg:px-0')}>
        <span className={cx('font-label text-label-sm text-on-surface-variant', hideRail)}>
          Unduh Aplikasi{info.version ? ` · v${info.version}` : ''}
        </span>
        {rail && <Download size={15} className="hidden text-on-surface-variant lg:block" aria-hidden />}
      </div>

      {/* Mobile: ringkas — tombol platform perangkat ini saja. */}
      <div className="md:hidden">
        {preferred && (
          <a
            href={hrefFor(baseUrl, preferred)}
            download={preferred.file}
            aria-label={`Unduh AstaMesh untuk ${platformName(preferred.platform)} (${fmtBytes(preferred.size)})`}
            className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-md bg-primary-container px-3 font-label text-label-lg text-on-primary-container transition-colors duration-[var(--motion-state)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <span className="flex items-center gap-2">
              <PreferredIcon size={16} className="shrink-0" aria-hidden />
              {platformName(preferred.platform)}
            </span>
            <span className="font-mono text-mono-sm tnum">{fmtBytes(preferred.size)}</span>
          </a>
        )}
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex min-h-10 w-full cursor-pointer items-center px-2 font-label text-label-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {expanded ? 'Sembunyikan platform lain' : 'Platform lain'}
        </button>
        {expanded && fullList}
      </div>

      {/* Desktop/tablet: daftar penuh seperti semula. */}
      <div className="hidden md:block">{fullList}</div>
    </div>
  );
}

/** Tautan unduh ringkas di bawah form layar masuk. Kosong → tidak dirender. */
export function ConnectDownloads({ baseUrl }: { baseUrl: string }) {
  const info = useDownloads(baseUrl);
  if (info.files.length === 0) return null;
  const ordered = [...primaryOrder, 'linux-deb' as const]
    .map((p) => info.files.find((f) => f.platform === p))
    .filter((f): f is DownloadFileInfo => !!f);

  return (
    <div className="mt-4 glass-soft rounded-xl px-4 py-3">
      <p className="flex items-center gap-2 font-label text-label-lg text-on-surface">
        <Download size={15} aria-hidden /> Unduh Aplikasi{info.version ? ` · v${info.version}` : ''}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {ordered.map((f) => {
          const Icon = platformIcon(f.platform);
          return (
            <a
              key={f.platform}
              href={hrefFor(baseUrl, f)}
              download={f.file}
              aria-label={`Unduh AstaMesh untuk ${platformName(f.platform)} (${fmtBytes(f.size)})`}
              className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-md glass-soft px-3 font-label text-label-lg text-on-surface transition-colors duration-[var(--motion-state)] hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <Icon size={15} aria-hidden />
              {platformName(f.platform)}
              <span className="font-mono text-mono-sm text-on-surface-variant tnum">{fmtBytes(f.size)}</span>
            </a>
          );
        })}
      </div>
    </div>
  );
}
