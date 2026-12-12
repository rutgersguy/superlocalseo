import type { Knex } from 'knex';
import { db } from '../db/connection';

/** Both importers and local disconnect serialize their commits, never their remote reads. */
export async function lockGoogleReviewSource(trx: Knex.Transaction, clientId: string): Promise<void> {
  await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`google-review-source:${clientId}`]);
}

export async function googleReviewSourceState(clientId: string, query: Knex | Knex.Transaction = db) {
  const direct = await query('integrations').where({ client_id: clientId, provider: 'google' }).first();
  const retained = await query('reviews').where({ client_id: clientId, source: 'gbp' }).whereRaw('lower(platform) = ?', ['google']).first('id');
  const connected = Boolean(direct?.status === 'connected' && direct.oauth_access_token);
  return {
    conflict: connected || Boolean(retained),
    canDisconnectDirectGoogle: connected && !retained,
    disconnectedAt: direct?.status === 'disconnected' ? direct.updated_at : null,
    message: retained
      ? 'Saved direct Google reviews need source reconciliation. Contact support; your existing reviews are retained.'
      : 'Direct Google access is also connected. Disconnect unused direct access before using this Google review connection.',
  };
}

export function googleSourceConflict(message: string) {
  return Object.assign(new Error(message), { status: 409, code: 'GOOGLE_SOURCE_CONFLICT' });
}

export async function requireEmrGoogleSource(clientId: string, query: Knex | Knex.Transaction = db): Promise<void> {
  const source = await googleReviewSourceState(clientId, query);
  if (source.conflict) throw googleSourceConflict(source.message);
}

/** Old skipped snapshots remain in history but cannot prove recovery after disconnect. */
export function importAfterGoogleSourceChange(lastSuccess: Date | string | null | undefined, source: { disconnectedAt: Date | string | null }): boolean {
  return Boolean(lastSuccess && (!source.disconnectedAt || new Date(lastSuccess) > new Date(source.disconnectedAt)));
}
