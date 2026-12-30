import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Provider } from '@prisma/client';
import Stripe from 'stripe';

@Injectable()
export class StripeService {
  private readonly log = new Logger(StripeService.name);
  readonly client: Stripe;
  readonly webhookSecret: string;

  private readonly live: boolean;

  constructor(private readonly config: ConfigService) {
    const key = config.get<string>('STRIPE_SECRET_KEY');
    if (!key) this.log.warn('STRIPE_SECRET_KEY not set — Stripe calls will fail.');
    this.live = /^(?:sk|rk)_live_/.test(key ?? '');
    this.client = new Stripe(key ?? '', { apiVersion: '2023-10-16' });
    this.webhookSecret = config.get<string>('STRIPE_WEBHOOK_SECRET') ?? '';
  }

  // Stripe test payments must never spend the balance of a live reseller.
  // Keep catalog reads available, but stop before checkout and before dispatch.
  assertFulfillmentAllowed(provider: Provider): void {
    if (this.live) return;
    const base = this.config.get<string>(provider === Provider.ESIMCARD
      ? 'ESIMCARD_BASE_URL' : 'ESIMACCESS_BASE_URL');
    if (!base || !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname)) {
      throw new ServiceUnavailableException(
        'Stripe test payments require a local eSIM simulator',
      );
    }
  }

  assertMode(event: Stripe.Event): void {
    if (event.livemode !== this.live ||
        (event.type.startsWith('payment_intent.') &&
          (event.data.object as Stripe.PaymentIntent).livemode !== this.live)) {
      throw new Error('Stripe webhook mode mismatch');
    }
  }

  async createPaymentIntent(params: {
    amountCents: number;
    currency: string;
    customerId?: string;
    metadata: Record<string, string>;
    idempotencyKey: string;
  }): Promise<Stripe.PaymentIntent> {
    return this.client.paymentIntents.create(
      {
        amount: params.amountCents,
        currency: params.currency,
        automatic_payment_methods: { enabled: true },
        customer: params.customerId,
        metadata: params.metadata,
      },
      { idempotencyKey: params.idempotencyKey },
    );
  }

  async getOrCreateCustomer(email: string, userId: string): Promise<string> {
    const existing = await this.client.customers.list({ email, limit: 1 });
    if (existing.data[0]) return existing.data[0].id;
    const created = await this.client.customers.create(
      {
        email,
        metadata: { userId },
      },
      { idempotencyKey: `user:${userId}:stripe-customer:v1` },
    );
    return created.id;
  }

  async refundPaymentIntent(params: {
    paymentIntentId: string;
    idempotencyKey: string;
    reason?: string;
  }): Promise<Stripe.Refund> {
    return this.client.refunds.create(
      {
        payment_intent: params.paymentIntentId,
        reason: 'requested_by_customer',
        metadata: params.reason ? { reason: params.reason.slice(0, 500) } : {},
      },
      { idempotencyKey: params.idempotencyKey },
    );
  }

  /**
   * Verifies the Stripe signature and returns the typed event.
   * The raw body buffer must be preserved (see main.ts).
   */
  constructEvent(rawBody: Buffer, signature: string): Stripe.Event {
    if (!this.webhookSecret) {
      throw new Error('STRIPE_WEBHOOK_SECRET is not configured');
    }
    const event = this.client.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
    this.assertMode(event);
    return event;
  }
}
