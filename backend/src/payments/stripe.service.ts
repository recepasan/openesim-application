import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';

@Injectable()
export class StripeService {
  private readonly log = new Logger(StripeService.name);
  readonly client: Stripe;
  readonly webhookSecret: string;

  constructor(config: ConfigService) {
    const key = config.get<string>('STRIPE_SECRET_KEY');
    if (!key) this.log.warn('STRIPE_SECRET_KEY not set — Stripe calls will fail.');
    this.client = new Stripe(key ?? '', { apiVersion: '2023-10-16' });
    this.webhookSecret = config.get<string>('STRIPE_WEBHOOK_SECRET') ?? '';
  }

  async createPaymentIntent(params: {
    amountCents: number;
    currency: string;
    customerId?: string;
    metadata: Record<string, string>;
  }): Promise<Stripe.PaymentIntent> {
    return this.client.paymentIntents.create({
      amount: params.amountCents,
      currency: params.currency,
      automatic_payment_methods: { enabled: true },
      customer: params.customerId,
      metadata: params.metadata,
    });
  }

  async getOrCreateCustomer(email: string, userId: string): Promise<string> {
    const existing = await this.client.customers.list({ email, limit: 1 });
    if (existing.data[0]) return existing.data[0].id;
    const created = await this.client.customers.create({
      email,
      metadata: { userId },
    });
    return created.id;
  }

  /**
   * Verifies the Stripe signature and returns the typed event.
   * The raw body buffer must be preserved (see main.ts).
   */
  constructEvent(rawBody: Buffer, signature: string): Stripe.Event {
    if (!this.webhookSecret) {
      throw new Error('STRIPE_WEBHOOK_SECRET is not configured');
    }
    return this.client.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
  }
}
