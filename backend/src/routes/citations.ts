import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { requireClient, requireTeamAdmin } from '../middleware/requireClient';
import { validateQuery } from '../middleware/validate';
import * as ctrl from '../controllers/citation.controller';

const router = Router();

router.get('/history', requireAuth, requireClient, validateQuery(ctrl.historyQuerySchema), ctrl.history);
router.get('/', requireAuth, requireClient, validateQuery(ctrl.listQuerySchema), ctrl.list);
router.get('/submissions', requireAuth, requireClient, ctrl.listSubmissions);
router.get('/setup', requireAuth, requireClient, ctrl.listingSetup);
router.post('/confirm-details', requireAuth, requireClient, ctrl.confirmDetails);

// Citation Builder Management API v1 endpoints
router.get('/credits', requireAuth, requireClient, ctrl.getCbCreditsHandler);
router.post('/campaign', requireAuth, requireClient, requireTeamAdmin, ctrl.createCampaign);
router.get('/campaign/:campaignId/lookup', requireAuth, requireClient, ctrl.getCampaignLookup);
router.post('/campaign/:campaignId/confirm', requireAuth, requireClient, requireTeamAdmin, ctrl.confirmCampaign);
router.get('/campaign/:campaignId', requireAuth, requireClient, ctrl.getCampaignStatus);

// Self-attested claims for the directories no search-based audit can reach.
router.post('/claim', requireAuth, requireClient, ctrl.claimDirectory);
router.post('/unclaim', requireAuth, requireClient, ctrl.unclaimDirectory);

export default router;
