import request from 'supertest';
import app from '../app';
import { db } from '../db/connection';
import { config } from '../config';
jest.unmock('../services/stripe.service');
import * as stripeService from '../services/stripe.service';

const secret = 'whsec_isolated_route_test';
const original = config.stripe.webhookSecret;
let handle: jest.SpyInstance;
beforeAll(() => { Object.assign(config.stripe, { webhookSecret: secret }); handle = jest.spyOn(stripeService, 'handleWebhookEvent').mockResolvedValue(undefined); });
afterAll(() => { Object.assign(config.stripe, { webhookSecret: original }); jest.restoreAllMocks(); });

for (const path of ['/api/billing/webhook', '/webhooks/stripe']) {
  describe(path, () => {
    const id = `evt_242_${path.replace(/\W/g, '_')}`;
    const event = { id, type: 'test.route.parity', data: { object: {} } };
    const payload = JSON.stringify(event);
    const signature = () => stripeService.stripe.webhooks.generateTestHeaderString({ payload, secret });
    beforeEach(async () => { Object.assign(config.stripe, { webhookSecret: secret }); handle.mockClear(); await db('stripe_webhook_events').where({ id }).delete(); });
    afterAll(async () => { await db('stripe_webhook_events').where({ id }).delete(); });
    it('records one receipt and processes a duplicate signed event only once', async () => {
      for (let i = 0; i < 2; i++) await request(app).post(path).set('Content-Type', 'application/json').set('stripe-signature', signature()).send(payload).expect(200);
      expect(handle).toHaveBeenCalledTimes(1);
      expect(handle.mock.calls[0][1]).toEqual(expect.any(Function));
      expect(await db('stripe_webhook_events').where({ id })).toHaveLength(1);
    });
    it('rejects invalid signatures before any handler or receipt', async () => {
      await request(app).post(path).set('Content-Type', 'application/json').set('stripe-signature', 'invalid').send(payload).expect(400);
      expect(handle).not.toHaveBeenCalled();
      expect(await db('stripe_webhook_events').where({ id })).toHaveLength(0);
    });
    it('reports missing signing configuration as unavailable', async () => {
      Object.assign(config.stripe, { webhookSecret: '' });
      await request(app).post(path).set('Content-Type', 'application/json').send(payload).expect(503);
      expect(handle).not.toHaveBeenCalled();
    });
  });
}
