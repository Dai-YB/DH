type Summary = {
  revision: number | null;
  summary?: string | null;
  summarySize?: number;
};

export type SummaryUpdate = Summary & {
  summaryFrom?: number;
  summaryPart?: string;
};

// Rust's cursors count UTF-8 bytes. JS string lengths count UTF-16 code
// units. Only older, full snapshots need encoding on this side.
export function snapshotBytes(text?: string | null) {
  return text ? new TextEncoder().encode(text).length : 0;
}

// An empty patch retains the current summary. A null result means a gap:
// recover a full snapshot before installing *either* cursor.
export function mergeSummary(
  current: Summary,
  update: SummaryUpdate,
): Pick<Summary, "summary" | "summarySize"> | null {
  const same = current.revision === update.revision;
  const offset = same
    ? (current.summarySize ?? snapshotBytes(current.summary))
    : 0;
  const size = update.summarySize ?? snapshotBytes(update.summary);
  if (size <= offset && same) return {};
  if (update.summary != null || !size)
    return { summary: update.summary ?? null, summarySize: size };
  if (update.summaryFrom !== offset || !update.summaryPart) return null;
  return {
    summary: (offset ? current.summary || "" : "") + update.summaryPart,
    summarySize: size,
  };
}
