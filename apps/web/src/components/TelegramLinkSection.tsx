// Bagian Pengaturan "Hubungkan Telegram": tautkan akun Telegram bot
// @astastore_orderbot ke akun AstaMesh agar agent gratis ASTA Free
// (DeepSeek Flash berbahan ASTAC) dapat dipakai.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, Link2, Link2Off, RefreshCw, Send } from 'lucide-react';
import { useStore } from '../lib/store';
import { Button, Chip } from './ui';
import { fmtNumber } from '../lib/format';
import { codeCountdown, linkStatusLabel, linkStatusTone, meterPercent, tariffText } from '../lib/astac';
import type { TelegramLinkInfo, TelegramLinkIssue } from '../lib/types';

export function TelegramLinkSection() {
  const s = useStore();
  const [info, setInfo] = useState<TelegramLinkInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<TelegramLinkIssue | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const prevStatusRef = useRef<string | null>(null);
  const load = useCallback(async () => {
    try {
      const next = await s.client.telegramLinkStatus();
      setInfo(next);
      setError(null);
      // Provision membuat agent + ruang di server; muat ulang state
      // global saat tautan baru aktif agar daftar agent/ruang segar
      // (event agent.created/room.created adalah jalur utama).
      if (next.status === 'active' && prevStatusRef.current !== 'active') {
        s.retryLoad();
      }
      prevStatusRef.current = next.status;
      return next;
    } catch (err) {
      setError((err as { message?: string }).message ?? 'Gagal memuat status tautan.');
      return null;
    } finally {
      setLoading(false);
    }
  }, [s.client]);

  useEffect(() => {
    void load();
  }, [load]);

  // Hitung mundur kode + polling status selama kode aktif / menunggu admin.
  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    const codeAlive = issue?.expiresAt ? codeCountdown(issue.expiresAt, Date.now()) !== null : false;
    if (!codeAlive && info?.status !== 'pending') return;
    pollRef.current = setInterval(() => {
      void load().then((next) => {
        if (next && next.status !== 'not_linked' && next.status !== 'pending') setIssue(null);
      });
    }, 5000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
    // nowMs sengaja tidak menjadi dependensi: tick 1 dtk untuk hitung
    // mundur tidak boleh me-reset interval polling 5 dtk.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issue?.expiresAt, info?.status, load]);

  const createCode = async () => {
    setBusy(true);
    setError(null);
    try {
      const issued = await s.client.issueTelegramLink();
      if (issued.linked) {
        await load();
      } else {
        setIssue(issued);
      }
    } catch (err) {
      setError((err as { message?: string }).message ?? 'Gagal membuat kode tautan.');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await s.client.unlinkTelegram();
      setIssue(null);
      await load();
      s.toast(
        result.botNotified ? 'Tautan Telegram diputuskan.' : 'Tautan diputuskan di AstaMesh; bot belum terjangkau.',
        'success',
      );
    } catch (err) {
      setError((err as { message?: string }).message ?? 'Gagal memutuskan tautan.');
    } finally {
      setBusy(false);
    }
  };

  const countdown = issue?.expiresAt ? codeCountdown(issue.expiresAt, nowMs) : null;
  const meter = info?.meter;
  const percent = meterPercent(meter);

  return (
    <div>
      <h2 className="flex items-center gap-2 font-title text-title-md text-on-surface">
        <Send size={16} aria-hidden /> Hubungkan Telegram
      </h2>
      <p className="mt-1 font-body text-body-sm text-on-surface-variant">
        Tautkan akun Telegram-mu ke AstaMesh untuk mendapatkan agent gratis <strong>ASTA Free</strong> (DeepSeek Flash)
        yang menjawab memakai saldo ASTAC dari bot @astastore_orderbot.
      </p>

      {loading && <p className="mt-4 font-body text-body-sm text-on-surface-variant">Memuat status tautan…</p>}
      {error && (
        <p className="mt-4 font-body text-body-sm text-error" role="alert">{error}</p>
      )}

      {info && (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Chip tone={linkStatusTone(info.status)}>{linkStatusLabel(info.status)}</Chip>
            {info.telegramUsername && (
              <span className="font-mono text-mono-sm text-on-surface-variant">@{info.telegramUsername}</span>
            )}
            {info.agentName && (
              <span className="font-body text-body-sm text-on-surface-variant">Agent: {info.agentName}</span>
            )}
            <Button variant="ghost" disabled={busy} onClick={() => void load()} aria-label="Muat ulang status tautan">
              <RefreshCw size={14} aria-hidden /> Muat ulang
            </Button>
          </div>

          {info.status === 'active' && meter && (
            <div className="glass-card rounded-lg p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-label text-label-lg text-on-surface">Saldo ASTAC</span>
                <span className="font-mono text-mono-sm text-on-surface tnum">
                  {meter.balance === null ? '—' : `${fmtNumber(meter.balance)} ASTAC`}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-label text-label-sm text-on-surface-variant">Token hari ini</span>
                <span className="font-mono text-mono-sm text-on-surface-variant tnum">
                  {meter.todayTokens === null ? '—' : `${fmtNumber(meter.todayTokens)} / ${fmtNumber(meter.cap)} token`}
                </span>
              </div>
              {percent !== null && (
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-surface-container-high" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label="Pemakaian batas harian ASTAC">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
                </div>
              )}
              {meter.lastDebitAstac !== null && (
                <p className="mt-2 font-body text-body-sm text-on-surface-variant">
                  Debit terakhir: {fmtNumber(meter.lastDebitAstac)} ASTAC
                  {meter.lastDebitAt ? ` · ${new Date(meter.lastDebitAt).toLocaleString('id-ID')}` : ''}
                </p>
              )}
            </div>
          )}

          {info.status === 'pending' && (
            <p className="font-body text-body-sm text-on-surface-variant" role="status">
              Kode sudah diverifikasi bot. Agent ASTA Free aktif setelah admin menyetujui tautanmu di bot —
              halaman ini memperbarui status secara otomatis.
            </p>
          )}
          {info.status === 'disabled' && (
            <p className="font-body text-body-sm text-on-surface-variant" role="status">
              Agent gratis sedang dinonaktifkan. Hubungkan kembali lewat bot @astastore_orderbot untuk mengaktifkannya lagi.
            </p>
          )}

          {issue?.code && countdown && (
            <div className="glass-card rounded-lg p-3">
              <p className="font-body text-body-sm text-on-surface-variant">
                Kode tautan (berlaku <span className="font-mono tnum">{countdown}</span>):
              </p>
              <p className="mt-1 font-mono text-title-lg tracking-widest text-on-surface" aria-label={`Kode tautan ${issue.code}`}>{issue.code}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  variant="primary"
                  onClick={() => {
                    if (issue.deepLink) window.open(issue.deepLink, '_blank', 'noopener');
                  }}
                >
                  <ExternalLink size={15} aria-hidden /> Buka bot Telegram
                </Button>
              </div>
              <p className="mt-2 font-body text-body-sm text-on-surface-variant">
                Tombol membuka bot dengan kode terisi otomatis. Bila tidak, kirim kode di atas ke @astastore_orderbot.
              </p>
            </div>
          )}
          {issue?.code && !countdown && (
            <p className="font-body text-body-sm text-error" role="status">Kode kedaluwarsa. Buat kode baru untuk melanjutkan.</p>
          )}

          <div className="flex flex-wrap gap-2">
            {(info.status === 'not_linked' || info.status === 'disconnected') && (
              <Button variant="primary" disabled={busy} onClick={() => void createCode()}>
                <Link2 size={15} aria-hidden /> {busy ? 'Membuat kode…' : 'Buat kode tautan'}
              </Button>
            )}
            {(info.status === 'active' || info.status === 'pending' || info.status === 'disabled') && (
              <Button variant="secondary" disabled={busy} onClick={() => void disconnect()}>
                <Link2Off size={15} aria-hidden /> {busy ? 'Memutuskan…' : 'Putuskan'}
              </Button>
            )}
          </div>

          <p className="border-t border-outline-variant pt-3 font-body text-body-sm text-on-surface-variant">
            {tariffText(info.tariff)}
          </p>
        </div>
      )}
    </div>
  );
}
