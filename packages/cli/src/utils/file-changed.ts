/**
 * Fast-skip change detection for file-based cursors.
 *
 * Compares inode + mtimeMs + size to detect whether a file has changed
 * since the last cursor was written. All three must match for the file
 * to be considered unchanged.
 *
 * This replaces the scattered inline checks across sync.ts and the
 * session-sync.ts `fileChanged()` helper.
 */

/** Minimal fingerprint needed for change detection */
export interface FileFingerprint {
  inode: number;
  mtimeMs: number;
  size: number;
  ctimeMs?: number;
  birthtimeMs?: number;
}

/**
 * Returns true if the file has NOT changed since the cursor was written.
 *
 * A file is unchanged when inode, mtimeMs, and size all match — and, when
 * recorded on both sides, ctimeMs and positive birthtimeMs also match so
 * same-inode replacements or mtime-pinned rewrites cannot silently fast-skip.
 *
 * Returns false (= file changed) when:
 * - prev is undefined (first scan, no cursor yet)
 * - prev is missing mtimeMs/size (old cursor format, gradual migration)
 * - any tracked metadata field differs
 */
export function fileUnchanged(
  prev:
    | {
        inode: number;
        mtimeMs?: number;
        size?: number;
        ctimeMs?: number;
        birthtimeMs?: number;
      }
    | undefined,
  curr: FileFingerprint,
): boolean {
  if (!prev) return false;
  // Old cursors may lack mtimeMs/size — treat as changed for gradual migration
  if (prev.mtimeMs === undefined || prev.size === undefined) return false;
  if (prev.inode !== curr.inode || prev.mtimeMs !== curr.mtimeMs || prev.size !== curr.size) {
    return false;
  }
  if (prev.ctimeMs !== undefined && curr.ctimeMs !== undefined && prev.ctimeMs !== curr.ctimeMs) {
    return false;
  }
  if (
    prev.birthtimeMs !== undefined &&
    curr.birthtimeMs !== undefined &&
    prev.birthtimeMs > 0 &&
    curr.birthtimeMs > 0 &&
    prev.birthtimeMs !== curr.birthtimeMs
  ) {
    return false;
  }
  return true;
}

/**
 * Detects a newly created file that reused the previous file's inode at the
 * same path (only provable when the platform provides positive birthtimeMs).
 */
export function isInodeReused(
  prev: { inode: number; birthtimeMs?: number } | undefined,
  curr: FileFingerprint,
): boolean {
  if (!prev || prev.inode !== curr.inode) return false;
  return (
    prev.birthtimeMs !== undefined &&
    curr.birthtimeMs !== undefined &&
    prev.birthtimeMs > 0 &&
    curr.birthtimeMs > 0 &&
    prev.birthtimeMs !== curr.birthtimeMs
  );
}
