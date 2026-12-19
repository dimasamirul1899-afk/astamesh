// Validasi berkas aman untuk keluaran agent/Muse yang menjadi
// lampiran pesan: ekstensi + content-type allowlist, eksekutabel
// ditolak. Dipakai tangkap berkas Muse dan tool file.write/code.run.

export const SAFE_FILE_EXTS = new Set([
  'html', 'htm', 'md', 'txt', 'json', 'csv', 'xml', 'js', 'mjs', 'ts', 'css', 'py',
  'pdf', 'zip', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg',
  'mp3', 'wav', 'ogg', 'mp4', 'webm',
]);

export const DENY_FILE_EXTS = new Set([
  'exe', 'msi', 'bat', 'cmd', 'sh', 'ps1', 'dll', 'com', 'scr', 'jar', 'apk',
  'bin', 'run', 'deb', 'rpm', 'dmg', 'appimage', 'so', 'dylib', 'vbs', 'wsf', 'hta',
]);

export const MIME_BY_EXT: Record<string, string> = {
  html: 'text/html', htm: 'text/html', md: 'text/markdown', txt: 'text/plain',
  json: 'application/json', csv: 'text/csv', xml: 'application/xml',
  js: 'text/javascript', mjs: 'text/javascript', ts: 'text/typescript',
  css: 'text/css', py: 'text/x-python', pdf: 'application/pdf', zip: 'application/zip',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', svg: 'image/svg+xml', mp3: 'audio/mpeg', wav: 'audio/wav',
  ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
};

const EXT_BY_MIME: Record<string, string> = {
  'text/html': 'html', 'text/markdown': 'md', 'text/plain': 'txt',
  'application/json': 'json', 'text/csv': 'csv', 'application/xml': 'xml', 'text/xml': 'xml',
  'text/javascript': 'js', 'application/javascript': 'js', 'text/typescript': 'ts',
  'text/css': 'css', 'text/x-python': 'py', 'application/pdf': 'pdf', 'application/zip': 'zip',
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'image/svg+xml': 'svg', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'audio/ogg': 'ogg', 'video/mp4': 'mp4', 'video/webm': 'webm',
};

/** Ekstensi (tanpa titik, huruf kecil) dari nama berkas; '' bila tidak ada. */
export function fileExtOf(name: string): string {
  const m = /\.([a-z0-9]{1,10})$/i.exec(name.trim());
  return m ? m[1].toLowerCase() : '';
}

/**
 * Putuskan apakah berkas aman menjadi lampiran. Ekstensi menentukan:
 * wajib ada di allowlist (dari nama, atau diturunkan dari mime bila
 * nama tanpa ekstensi). Mime eksekutabel/generik tanpa ekstensi aman
 * ditolak. Mengembalikan mime ternormalisasi dari ekstensi.
 */
export function validateSafeFile(
  name: string,
  mimeType: string,
): { ok: true; ext: string; mimeType: string } | { ok: false; reason: string } {
  const mime = (mimeType || '').split(';')[0].trim().toLowerCase();
  let ext = fileExtOf(name);
  if (ext && DENY_FILE_EXTS.has(ext)) return { ok: false, reason: `ekstensi .${ext} tidak diizinkan` };
  if (!ext) ext = EXT_BY_MIME[mime] ?? '';
  if (!ext || !SAFE_FILE_EXTS.has(ext)) {
    return { ok: false, reason: `jenis berkas tidak diizinkan (${mime || 'mime kosong'}${ext ? `, .${ext}` : ''})` };
  }
  // Mime harus konsisten longgar: octet-stream diterima hanya karena
  // ekstensinya aman; mime teks/biner lain yang bertabrakan keras
  // (mis. .html berisi application/x-msdownload) ditolak.
  if (mime && mime !== 'application/octet-stream' && mime !== 'binary/octet-stream') {
    const expected = MIME_BY_EXT[ext];
    const compatible =
      mime === expected ||
      (expected?.startsWith('text/') && mime.startsWith('text/')) ||
      (ext === 'json' && mime === 'application/json') ||
      mime.startsWith('image/') && expected?.startsWith('image/') ||
      mime.startsWith('audio/') && expected?.startsWith('audio/') ||
      mime.startsWith('video/') && expected?.startsWith('video/');
    if (!compatible) return { ok: false, reason: `content-type ${mime} tidak cocok untuk .${ext}` };
  }
  return { ok: true, ext, mimeType: MIME_BY_EXT[ext] ?? mime };
}

/** Nama berkas aman: basename saja, tanpa path, dibatasi panjang. */
export function safeFileBaseName(name: string, fallbackExt: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? '';
  const cleaned = base.replace(/[^\w.\- ]+/g, '_').replace(/^\.+/, '').trim().slice(0, 120);
  if (cleaned && fileExtOf(cleaned)) return cleaned;
  const stem = cleaned.replace(/\.[^.]*$/, '') || 'berkas';
  return `${stem}.${fallbackExt}`;
}
