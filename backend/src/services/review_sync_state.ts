import { randomUUID } from 'crypto';
import type { Knex } from 'knex';
import { db } from '../db/connection';
import { ProviderRoute, withProviderRoute } from './provider_routing';
import { googleReviewSourceState, importAfterGoogleSourceChange } from './google_review_source';
const key = (route: ProviderRoute) => ({client_id:route.clientId,provider_location_id:route.providerLocationId});
/** A completed snapshot covers notifications queued strictly before it began. */
export async function reviewNotificationCovered(route: ProviderRoute, queuedAt: number): Promise<boolean> {
  if (!Number.isFinite(queuedAt) || queuedAt <= 0) return false;
  return withProviderRoute(route, async trx => {
    const previous = await trx('review_sync_state').where(key(route)).first();
    const source = await googleReviewSourceState(route.clientId, trx);
    return Boolean(previous?.status === 'succeeded' && previous.started_at
      && importAfterGoogleSourceChange(previous.last_success_at, source)
      && Object.keys(route).every(k => previous.route?.[k] === route[k as keyof ProviderRoute])
      && new Date(previous.started_at).getTime() > queuedAt);
  });
}
export async function startReviewSync(route: ProviderRoute) {
  const generation=randomUUID();
  const startedAt=new Date();
  await withProviderRoute(route,async trx=>{
    const previous=await trx('review_sync_state').where(key(route)).first();
    const changed=previous&&Object.keys(route).some(k=>previous.route[k]!==route[k as keyof ProviderRoute]);
    await trx('review_sync_state').insert({...key(route),generation,route:JSON.stringify(route),started_at:startedAt,status:'running'})
      .onConflict(['client_id','provider_location_id']).merge({generation,route:JSON.stringify(route),started_at:startedAt,completed_at:null,status:'running',...(changed?{last_success_at:null,last_source_count:null}:{})});
  });
  return {generation,startedAt};
}
export async function currentReviewSync(trx:Knex.Transaction,route:ProviderRoute,generation:string) {
  return !!await trx('review_sync_state').where({...key(route),generation}).forUpdate().first();
}
export async function completeReviewSync(trx:Knex.Transaction,route:ProviderRoute,generation:string,count:number) {
  await trx('review_sync_state').where({...key(route),generation}).update({status:'succeeded',completed_at:new Date(),last_success_at:new Date(),last_source_count:count});
}
export async function failReviewSync(route:ProviderRoute,generation:string) {
  return db('review_sync_state').where({...key(route),generation}).update({status:'failed',completed_at:new Date()});
}
