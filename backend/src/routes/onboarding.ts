import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db/connection';
import { validUnsubscribeToken } from '../services/onboarding_email';

const router = Router();
router.all('/unsubscribe', async (req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const user = z.string().uuid().safeParse(req.query.user), token = z.string().safeParse(req.query.token);
    if (!user.success || !token.success || !validUnsubscribeToken(user.data, token.data)) { res.status(400).send('This unsubscribe link is invalid.'); return; }
    if (req.method === 'GET') {
      // Mail scanners may open links. Only a deliberate form or one-click POST opts out.
      res.type('html').send('<!doctype html><html><head><title>Setup emails</title></head><body><h1>Setup emails</h1><p>Stop SuperLocalSEO setup reminders and status emails.</p><form method="post"><button type="submit">Stop setup emails</button></form></body></html>'); return;
    }
    if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); res.sendStatus(405); return; }
    await db('users').where({ id: user.data }).whereNull('onboarding_unsubscribed_at').update({ onboarding_unsubscribed_at: new Date() });
    res.type('html').send('<!doctype html><html><head><title>Setup emails stopped</title></head><body><p>Your SuperLocalSEO setup reminder and status emails have been stopped.</p></body></html>');
  } catch (e) { next(e); }
});
export default router;
