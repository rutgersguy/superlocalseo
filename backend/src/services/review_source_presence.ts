/** Provider observations only: null/omitted metadata never means live or removed. */
export interface ReviewSourcePresence {
  sourceStatus?: 'live' | 'removed' | null;
  sourceRemovedAt?: string | null;
  sourceLastSeenAt?: string | null;
  sourceRestoredAt?: string | null;
}

export function parseReviewSourcePresence(row: Record<string, unknown>): ReviewSourcePresence {
  if (row.source_status != null && row.source_status !== 'live' && row.source_status !== 'removed') {
    throw new Error('Provider review source status is invalid.');
  }
  const timestamp = (field: string): string | null | undefined => {
    const value = row[field];
    if (value === undefined) return undefined;
    if (value === null) return null;
    const parts = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value) : null;
    const daysInMonth = parts ? new Date(Date.UTC(Number(parts[1]), Number(parts[2]), 0)).getUTCDate() : 0;
    if (!parts || Number(parts[3]) < 1 || Number(parts[3]) > daysInMonth || !Number.isFinite(Date.parse(value as string))) throw new Error('Provider review source timestamp is invalid.');
    return value as string;
  };
  return {
    sourceStatus: row.source_status as ReviewSourcePresence['sourceStatus'] ?? null,
    sourceRemovedAt: timestamp('source_removed_at'),
    sourceLastSeenAt: timestamp('source_last_seen_at'),
    sourceRestoredAt: timestamp('source_restored_at'),
  };
}

/** A legacy/omitted status cannot erase a previously observed removal or restoration. */
export function reviewSourcePresenceUpdate(review: ReviewSourcePresence) {
  if (review.sourceStatus !== 'live' && review.sourceStatus !== 'removed') return {};
  return {
    source_status: review.sourceStatus,
    source_presence_observed_at: new Date(),
    ...(review.sourceRemovedAt !== undefined ? { source_removed_at: review.sourceRemovedAt ? new Date(review.sourceRemovedAt) : null } : {}),
    ...(review.sourceLastSeenAt !== undefined ? { source_last_seen_at: review.sourceLastSeenAt ? new Date(review.sourceLastSeenAt) : null } : {}),
    ...(review.sourceRestoredAt !== undefined ? { source_restored_at: review.sourceRestoredAt ? new Date(review.sourceRestoredAt) : null } : {}),
  };
}

export function requireReviewPresent(review: { source_status?: string | null } | undefined): void {
  if (review?.source_status === 'removed') {
    throw Object.assign(new Error('This review was reported removed from its review site. Its history is retained, but new replies are unavailable.'), { status: 409, code: 'REVIEW_REMOVED' });
  }
}
