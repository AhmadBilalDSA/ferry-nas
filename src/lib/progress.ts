/**
 * How far a transfer is, in numbers that can be repeated to somebody.
 *
 * rclone's own "total" is only what it has listed so far, and it lists while it
 * copies (its backlog holds 10,000 files), so for a big month it can show a fifth
 * of the real size for hours. The real size is measured separately; until it is
 * known, `total` stays null and nothing is derived from the partial figure.
 */
export interface Progress {
  /** Moved by this transfer, including earlier attempts it continues. */
  copied: number;
  /** The real size of the source folder, or null while it isn't known. */
  total: number | null;
  /** What rclone has listed so far. Not a total: it keeps growing. */
  listedSoFar: number;
  percent: number | null;
  /** At most this long: files already at the destination are skipped, not copied. */
  etaSeconds: number | null;
  remaining: number | null;
}

export interface ProgressInput {
  status: string;
  bytesDone?: number;
  bytesTotal?: number;
  sourceBytes?: number;
  alreadyThere?: number;
}

export function progressOf(job: ProgressInput, stats?: { bytes?: number; totalBytes?: number; speed?: number } | null): Progress {
  const already = job.alreadyThere ?? 0;
  const moved = Math.max(job.bytesDone ?? 0, stats?.bytes ?? 0);
  const listed = Math.max(job.bytesTotal ?? 0, stats?.totalBytes ?? 0);
  const copied = already + moved;
  if (job.sourceBytes == null) {
    return { copied, total: null, listedSoFar: listed, percent: null, etaSeconds: null, remaining: null };
  }
  // The folder may have grown since it was measured.
  const total = Math.max(job.sourceBytes, moved, listed);
  const remaining = job.status === "done" ? 0 : Math.max(0, total - copied);
  const speed = stats?.speed ?? 0;
  return {
    copied: Math.min(copied, total),
    total,
    listedSoFar: listed,
    percent: total > 0 ? Math.min(100, ((total - remaining) / total) * 100) : null,
    etaSeconds: job.status === "running" && speed > 0 ? remaining / speed : null,
    remaining,
  };
}
