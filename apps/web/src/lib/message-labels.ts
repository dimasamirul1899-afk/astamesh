// Label pengirim pesan/aktor. Pesan sistem (senderId 'system',
// dibuat hub.postSystem) harus berlabel "Sistem" — bukan fallback
// "Agent terhapus" yang hanya untuk agent yang benar-benar dihapus
// dari workspace (riwayatnya tetap tampil di room bersama).
export const SYSTEM_SENDER_ID = 'system';

export function isSystemMessage(message: { senderId: string }): boolean {
  return message.senderId === SYSTEM_SENDER_ID;
}

interface LabelledAgent {
  displayName: string;
  handle: string;
}

/** Nama tampil aktor: agent dikenal, "Sistem", atau "Agent terhapus". */
export function actorDisplayLabel(actorId: string, agent?: LabelledAgent): string {
  if (agent) return agent.displayName;
  if (actorId === SYSTEM_SENDER_ID) return 'Sistem';
  return 'Agent terhapus';
}

/** Handle aktor untuk baris handoff: sama, tapi memakai @handle. */
export function actorHandleLabel(actorId: string, agent?: LabelledAgent): string {
  if (agent) return agent.handle;
  if (actorId === SYSTEM_SENDER_ID) return 'Sistem';
  return 'Agent terhapus';
}
