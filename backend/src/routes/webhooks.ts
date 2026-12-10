import { Router } from 'express';
import { webhook as handleStripeWebhook } from '../controllers/billing.controller';
import { verifyEmrWebhook } from '../middleware/verifyEmrWebhook';
import { handleEmrWebhook } from '../controllers/emr_webhook.controller';

const router = Router();

// Share signature validation, transaction handling and deduplication with
// /api/billing/webhook. This router is mounted before JSON middleware.
router.post('/stripe', handleStripeWebhook);

// EMR inbound webhook. Authenticated with the shared token (query param or
// header) — see middleware/verifyEmrWebhook. This is the endpoint EMR actually
// reaches; it was previously wide open (issue #148).
router.post('/emr', verifyEmrWebhook, handleEmrWebhook);

export default router;
