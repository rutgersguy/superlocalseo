import {Request,Response,NextFunction} from 'express';
import {z} from 'zod';
import {db} from '../db/connection';
import {resolveProviderRoute} from '../services/provider_routing';
import {ok,err} from '../utils/response';
import {reviewSyncView} from '../services/review_sync_view';
export async function status(req:Request,res:Response,next:NextFunction) {
  try {
    const locationId=z.string().uuid().optional().parse(req.query.locationId);
    const locations=await db('active_locations as locations').where({client_id:req.clientId}).modify(q=>{if(locationId)q.where({id:locationId});});
    if(locationId&&!locations.length){err(res,'Location not found',404);return;}
    const states=[];
    for(const location of locations) {
      let route = null, mappingRequired = false;
      try { route = await resolveProviderRoute(req.clientId, location.id); } catch { mappingRequired = true; }
      states.push({ locationId: location.id, name: location.name, ...await reviewSyncView(req.clientId, route, mappingRequired) });
    }
    res.setHeader('Cache-Control','no-store');
    ok(res,{source:'EmbedMyReviews',locations:states});
  }catch(e){next(e);}
}
