// Transactional mail: verification + password-reset links.
// Every message is recorded in mail_outbox (audit). When SMTP env is set the
// mail is also sent via nodemailer; otherwise outbox-only (dev mode) and the
// link is logged. Delivery failures land in outbox.error and never fail the
// user-facing request.
import nodemailer, { type Transporter } from 'nodemailer';
import { nowIso, uuidv7, type User } from '@astamesh/core';
import type { Db } from './db.js';

export interface MailerOptions {
  env?: NodeJS.ProcessEnv;
  log?: (msg: string) => void;
  /** Test seam: replace the SMTP transport. */
  transport?: Transporter;
}

export interface Mailer {
  sendVerificationEmail(user: User, token: string): Promise<void>;
  sendResetEmail(user: User, token: string): Promise<void>;
  /** True when real SMTP delivery is configured. */
  readonly smtpConfigured: boolean;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function htmlShell(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="id"><body style="margin:0;padding:24px;background:#f4f7f8;font-family:'Segoe UI',Arial,sans-serif;color:#14313d">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:12px;padding:28px">
<p style="margin:0 0 4px;font-size:18px;font-weight:700;color:#00435c">AstaMesh</p>
<h1 style="margin:0 0 12px;font-size:20px">${esc(title)}</h1>
${bodyHtml}
<p style="margin:20px 0 0;font-size:12px;color:#5b7480">Abaikan email ini bila kamu tidak merasa melakukan permintaan ini. Tautan di atas bersifat pribadi — jangan bagikan ke siapa pun.</p>
</div></body></html>`;
}

function button(url: string, label: string): string {
  return `<p style="margin:16px 0"><a href="${esc(url)}" style="display:inline-block;background:#00435c;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:600">${esc(label)}</a></p>
<p style="margin:0;font-size:13px;color:#5b7480">Atau salin tautan ini ke browser:<br><span style="word-break:break-all">${esc(url)}</span></p>`;
}

export async function createMailer(db: Db, opts: MailerOptions = {}): Promise<Mailer> {
  const env = opts.env ?? process.env;
  const log = opts.log ?? ((msg: string) => console.log(msg));
  const publicUrl = (env.ASTAMESH_PUBLIC_URL ?? 'https://mesh.astastore.id').replace(/\/$/, '');
  const from = env.ASTAMESH_MAIL_FROM ?? 'AstaMesh <no-reply@astastore.id>';
  const smtpHost = env.ASTAMESH_SMTP_HOST?.trim() || null;

  let transport: Transporter | null = opts.transport ?? null;
  if (!transport && smtpHost) {
    transport = nodemailer.createTransport({
      host: smtpHost,
      port: Number(env.ASTAMESH_SMTP_PORT ?? 587),
      // Port 465 = TLS implisit; tanpa secure:true nodemailer menunggu
      // greeting polos dan gagal "Greeting never received".
      secure: env.ASTAMESH_SMTP_SECURE === '1' || Number(env.ASTAMESH_SMTP_PORT ?? 587) === 465,
      auth:
        env.ASTAMESH_SMTP_USER && env.ASTAMESH_SMTP_PASS
          ? { user: env.ASTAMESH_SMTP_USER, pass: env.ASTAMESH_SMTP_PASS }
          : undefined,
    });
  }

  // Local Resend relay (tools/resend-relay.py): the Resend API key lives in
  // Muse's Secure Vault, so the engine sends through a localhost relay that
  // holds the credential exchange. Relay wins over SMTP when configured.
  const relayUrl = env.ASTAMESH_MAIL_RELAY_URL?.trim().replace(/\/$/, '') || null;
  const relayToken = env.ASTAMESH_MAIL_RELAY_TOKEN?.trim() || null;

  async function deliverViaRelay(input: {
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<void> {
    const res = await fetch(`${relayUrl}/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-relay-token': relayToken ?? '' },
      body: JSON.stringify({ from, to: input.to, subject: input.subject, text: input.text, html: input.html }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || body.ok !== true) throw new Error(body.error ?? `relay HTTP ${res.status}`);
  }

  async function deliver(input: {
    to: string;
    subject: string;
    text: string;
    html: string;
    purpose: 'verify' | 'reset';
    link: string;
  }): Promise<void> {
    const id = uuidv7();
    (await db.run('INSERT INTO mail_outbox (id, to_email, subject, body_text, body_html, purpose, created_at, sent_at, error) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)', [id, input.to, input.subject, input.text, input.html, input.purpose, nowIso()]));
    if (!relayUrl && !transport) {
      log(`[astamesh] email ${input.purpose} untuk ${input.to} (mode outbox, pengiriman belum diset): ${input.link}`);
      return;
    }
    try {
      if (relayUrl) await deliverViaRelay(input);
      else await transport!.sendMail({ from, to: input.to, subject: input.subject, text: input.text, html: input.html });
      (await db.run('UPDATE mail_outbox SET sent_at = ? WHERE id = ?', [nowIso(), id]));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      (await db.run('UPDATE mail_outbox SET error = ? WHERE id = ?', [message.slice(0, 500), id]));
      log(`[astamesh] gagal mengirim email ${input.purpose} ke ${input.to}: ${message}`);
    }
  }

  return {
    smtpConfigured: relayUrl !== null || transport !== null,

    async sendVerificationEmail(user: User, token: string): Promise<void> {
      const link = `${publicUrl}/?verify=${encodeURIComponent(token)}`;
      const text = (await [
              `Halo ${user.displayName},`,
              '',
              'Selamat datang di AstaMesh. Verifikasi alamat email ini agar akunmu terlindungi dan bisa memulihkan kata sandi bila lupa:',
              link,
              '',
              'Tautan berlaku 48 jam. Akunmu tetap bisa dipakai sebelum verifikasi.',
              '',
              'Abaikan email ini bila kamu tidak merasa mendaftar di AstaMesh.',
            ].join('\n'));
      const html = htmlShell(
        'Verifikasi email AstaMesh',
        `<p style="margin:0;font-size:14px;line-height:1.6">Halo ${esc(user.displayName)}, selamat datang di AstaMesh. Verifikasi alamat email ini agar akunmu terlindungi dan bisa memulihkan kata sandi bila lupa.</p>
${button(link, 'Verifikasi email')}
<p style="margin:12px 0 0;font-size:13px;color:#5b7480">Tautan berlaku 48 jam. Akunmu tetap bisa dipakai sebelum verifikasi.</p>`,
      );
      await deliver({ to: user.email, subject: 'Verifikasi email AstaMesh', text, html, purpose: 'verify', link });
    },

    async sendResetEmail(user: User, token: string): Promise<void> {
      const link = `${publicUrl}/?reset=${encodeURIComponent(token)}`;
      const text = (await [
              `Halo ${user.displayName},`,
              '',
              'Kami menerima permintaan reset kata sandi untuk akun AstaMesh dengan email ini. Buat kata sandi baru lewat tautan berikut:',
              link,
              '',
              'Tautan berlaku 1 jam dan hanya bisa dipakai sekali. Setelah reset, semua sesi loginmu akan dicabut.',
              '',
              'Abaikan email ini bila kamu tidak meminta reset kata sandi — kata sandimu tidak berubah.',
            ].join('\n'));
      const html = htmlShell(
        'Reset kata sandi AstaMesh',
        `<p style="margin:0;font-size:14px;line-height:1.6">Halo ${esc(user.displayName)}, kami menerima permintaan reset kata sandi untuk akun AstaMesh dengan email ini. Buat kata sandi baru lewat tombol berikut.</p>
${button(link, 'Buat kata sandi baru')}
<p style="margin:12px 0 0;font-size:13px;color:#5b7480">Tautan berlaku 1 jam dan hanya bisa dipakai sekali. Setelah reset, semua sesi loginmu akan dicabut.</p>`,
      );
      await deliver({ to: user.email, subject: 'Reset kata sandi AstaMesh', text, html, purpose: 'reset', link });
    },
  };
}
