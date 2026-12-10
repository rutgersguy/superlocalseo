const mockCreate = jest.fn(); const mockUpdate = jest.fn().mockResolvedValue(1);
let mockUser: any; let mockClient: any;
const mockDb = jest.fn((table: string) => ({ where: jest.fn().mockReturnValue({ first: jest.fn().mockImplementation(async () => table === 'users' ? mockUser : mockClient), update: mockUpdate }) }));
jest.mock('../../db/connection', () => ({ db: mockDb }));
jest.mock('stripe', () => ({ __esModule: true, default: jest.fn(() => ({ customers: { create: mockCreate } })) }));
import { getOrCreateStripeCustomer } from '../../services/stripe.service';
beforeEach(() => { jest.clearAllMocks(); mockUser = { id: 'user_qa', stripe_customer_id: null }; mockClient = { stripe_subscription_id: 'sub_history' }; mockCreate.mockResolvedValue({ id: 'cus_new' }); });
it('requires reconciliation instead of minting a new customer for an existing subscription history', async () => {
  await expect(getOrCreateStripeCustomer('user_qa', 'qa@example.invalid')).rejects.toMatchObject({ status: 409, code: 'BILLING_RECONCILIATION_REQUIRED' });
  expect(mockCreate).not.toHaveBeenCalled(); expect(mockUpdate).not.toHaveBeenCalled();
});
it('keeps the established customer for subscription reconciliation', async () => {
  mockUser.stripe_customer_id = 'cus_existing';
  await expect(getOrCreateStripeCustomer('user_qa', 'qa@example.invalid')).resolves.toBe('cus_existing'); expect(mockCreate).not.toHaveBeenCalled();
});
it('still creates a customer for a genuinely new billing account', async () => {
  mockClient.stripe_subscription_id = null;
  await expect(getOrCreateStripeCustomer('user_qa', 'qa@example.invalid')).resolves.toBe('cus_new'); expect(mockCreate).toHaveBeenCalledTimes(1);
});
