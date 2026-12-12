import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { db } from '../db/connection';
import { ok, err } from '../utils/response';
import { locationReadiness, readinessContext, recoveryActions } from '../services/admin_readiness';
import { restoreClientEMRCredentials } from '../services/emr_provisioning';
import { reviewSyncView } from '../services/review_sync_view';
import { mappingIdentity } from '../services/provider_mapping.service';
import type { Knex } from 'knex';
import { createAdminRecoveryQueue } from '../services/admin_recovery_queue';

const querySchema = z.object({ page: z.coerce.number().int().min(1).max(1000000).default(1), search: z.string().trim().max(100).default('') });
const recoverySchema = z.object({ clientId: z.string().uuid(), action: z.enum(['provisioning_retry', 'review_import_retry']),
  snapshot: z.string().regex(/^[a-f0-9]{64}$/), requestId: z.string().uuid(), note: z.string().trim().min(5).max(2000) }).strict();

export async function listReadiness(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const q = querySchema.parse(req.query);
    const base = db('active_locations as l').join('clients as c', 'c.id', 'l.client_id').join('users as u', 'u.id', 'c.user_id');
    if (q.search) {
      const pattern = `%${q.search.replace(/[\\%_]/g, '\\$&')}%`;
      base.andWhere(b => b.whereILike('c.business_name', pattern).orWhereILike('l.name', pattern).orWhereILike('l.city', pattern)
        .orWhereILike('u.email', pattern).orWhereRaw('c.id::text ILIKE ?', [pattern]).orWhereRaw('l.id::text ILIKE ?', [pattern]));
    }
    const total = Number((await base.clone().count('* as n').first())?.n ?? 0);
    const rows = await base.clone().select('l.*', 'u.email').orderBy('c.business_name').orderBy('l.id').limit(25).offset((q.page - 1) * 25);
    const locations = [];
    for (const row of rows) locations.push(await locationReadiness(row, row.email));
    ok(res, { locations, total, page: q.page, pageSize: 25, hasMore: q.page * 25 < total, observedAt: new Date().toISOString() });
  } catch (e) { next(e); }
}

export async function recoverReadiness(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const locationId = z.string().uuid().parse(req.params.locationId), input = recoverySchema.parse(req.body);
    // One checked-out session holds the mapping lock across the durable audit/queue
    // boundary. Waiting requests never consume a second pooled connection.
    const connection = await db.client.acquireConnection();
    let transactionOpen = false, reusable = true;
    const raw = (sql: string, bindings: any[] = []) => db.raw(sql, bindings).connection(connection);
    const query = ((table: string) => db(table).connection(connection)) as unknown as Knex;
    let producer: ReturnType<typeof createAdminRecoveryQueue> | undefined;
    const run = async () => {
      await raw("SELECT pg_advisory_lock(hashtext('provider-location-mapping-v1'))");
      await raw('BEGIN'); transactionOpen = true;
      await query('clients').where({ id: input.clientId }).forUpdate().first();
      const location = await query('active_locations').where({ id: locationId, client_id: input.clientId }).forShare().first();
      if (!location) return { code: 404, message: 'Location not found.' };
      const prior = await query('admin_readiness_recovery_events').where({ id: input.requestId }).first();
      if (prior && (prior.client_id !== input.clientId || prior.location_id !== locationId || prior.action !== input.action || prior.snapshot !== input.snapshot || prior.actor_id !== req.userId || prior.note !== input.note))
        return { code: 409, message: 'This recovery request ID is already in use. Refresh before retrying.' };
      if (prior && ['succeeded', 'queued'].includes(prior.status)) return { code: prior.status === 'queued' ? 202 : 200, eventId: prior.id, status: prior.status };
      const jobId = `admin-review-import-${locationId}`;
      let job;
      if (input.action === 'review_import_retry') {
        try {
          producer = createAdminRecoveryQueue();
          job = await producer.run(queue => queue.getJob(jobId));
          // Reconcile accepted intent before mutable readiness gates. The worker may already
          // be running, finished, or observing a changed identity; none warrants repeating it.
          if (prior && job?.data?.recoveryEventId === input.requestId) {
            await query('admin_readiness_recovery_events').where({ id: input.requestId }).update({ status: 'queued', updated_at: new Date() });
            await raw('COMMIT'); transactionOpen = false;
            return { code: 202, eventId: input.requestId, status: 'queued' };
          }
          if (job && !['completed', 'failed'].includes(await producer.run(() => job!.getState())))
            return { code: 409, message: 'A review import is already queued or active for this location.' };
        } catch { return { code: 503, message: 'The review queue is unavailable. Retry after checking the queue.' }; }
      }
      await raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`google-review-source:${input.clientId}`]);
      const context = await readinessContext(location, query);
      if (context.snapshot !== input.snapshot) return { code: 409, message: 'Location identity, mapping, or integration changed. Refresh before retrying.' };
      const sync = await reviewSyncView(input.clientId, context.route, Boolean(context.routeError), query);
      const decision = recoveryActions(context, sync.status)[input.action];
      if (!decision.allowed || !context.route) return { code: 409, message: decision.reason ?? 'Provider mapping is required.' };
      const event = { id: input.requestId, client_id: input.clientId, location_id: locationId, actor_id: req.userId,
        action: input.action, snapshot: input.snapshot, route: JSON.stringify(context.route), note: input.note, status: 'requested' };
      if (input.action === 'provisioning_retry') {
        await restoreClientEMRCredentials(input.clientId, query);
        await query('admin_readiness_recovery_events').insert({ ...event, status: 'succeeded' });
        await raw('COMMIT'); transactionOpen = false;
        return { code: 200, eventId: input.requestId, status: 'succeeded' };
      }
      if (job?.data?.recoveryEventId) {
        // Persist the old receipt before reusing its stable queue slot. A late retry of that
        // old request must still be idempotent after BullMQ no longer holds its job.
        await query('admin_readiness_recovery_events').where({ id: job.data.recoveryEventId, location_id: locationId, client_id: input.clientId })
          .update({ status: 'queued', updated_at: new Date() });
      }
      if (!prior) await query('admin_readiness_recovery_events').insert(event);
      await raw('COMMIT'); transactionOpen = false;
      try {
        if (job) await producer!.run(() => job!.remove());
        await producer!.run(queue => queue.add('admin-readiness-import', { clientId: input.clientId, locationId, recoveryEventId: input.requestId, emrOnly: true, skipCampaigns: true,
          expectedProviderRoute: context.route, expectedLocationIdentity: mappingIdentity(location) },
        { jobId, attempts: 1, removeOnComplete: false, removeOnFail: false }));
        await query('admin_readiness_recovery_events').where({ id: input.requestId }).update({ status: 'queued', updated_at: new Date() });
        return { code: 202, eventId: input.requestId, status: 'queued' };
      } catch {
        await query('admin_readiness_recovery_events').where({ id: input.requestId }).update({ status: 'queue_unknown', updated_at: new Date() });
        return { code: 503, message: 'Queue acknowledgement was not confirmed. Check this location’s queue before retrying.' };
      }
    };
    let result;
    try { result = await run(); }
    finally {
      producer?.close();
      try {
        if (transactionOpen) await raw('ROLLBACK');
        await raw("SELECT pg_advisory_unlock(hashtext('provider-location-mapping-v1'))");
      } catch { reusable = false; await db.client.destroyConnection(connection); }
      if (reusable) await db.client.releaseConnection(connection);
    }
    if (result.code !== 200 && result.code !== 202) { err(res, result.message!, result.code, result.code === 503 ? 'RECOVERY_QUEUE_UNAVAILABLE' : 'RECOVERY_BLOCKED'); return; }
    ok(res, { eventId: result.eventId, action: input.action, status: result.status, queued: result.status === 'queued' }, result.code);
  } catch (e) { next(e); }
}
