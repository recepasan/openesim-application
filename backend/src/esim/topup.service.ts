import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Provider, TopUpStatus } from '@prisma/client';
import { CatalogService } from '../catalog/catalog.service';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../payments/stripe.service';

/**
 * Top-up flow (mirrors Order flow):
 *
 *   POST /esims/:id/topups {slug} → TopUp row (CREATED) + Stripe PaymentIntent (kind=topup)
 *   Stripe webhook (payment_intent.succeeded) → esimaccess.topUp(transactionId, iccid, packageCode)
 *   → profile quota and expiry saved atomically with status PROVISIONED
 *
 * DATA_USAGE webhooks for the same eSIM will reflect the added bytes; the
 * provider keeps the same `orderNo` after top-ups.
 */
@Injectable()
export class TopUpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogService,
    private readonly stripe: StripeService,
  ) {}

  async listAvailable(userId: string, esimId: string) {
    const esim = await this.prisma.esim.findFirst({
      where: { id: esimId, userId },
      select: { iccid: true, provider: true },
    });
    if (!esim) throw new NotFoundException('eSIM not found');
    if (esim.provider === Provider.ESIMCARD) return [];
    return this.catalog.listTopUpsForIccid(esim.iccid);
  }

  async create(userId: string, userEmail: string, esimId: string, slug: string) {
    const esim = await this.prisma.esim.findFirst({
      where: { id: esimId, userId },
    });
    if (!esim) throw new NotFoundException('eSIM not found');
    if (esim.provider === Provider.ESIMCARD) {
      throw new BadRequestException(
        'eSIMCard top-up purchase is not available in the provider API',
      );
    }

    this.stripe.assertFulfillmentAllowed(esim.provider);
    const topups = await this.catalog.listTopUpsForIccid(esim.iccid);
    const pkg = topups.find((p) => p.slug === slug || p.packageCode === slug);
    if (!pkg) throw new BadRequestException(`Top-up plan not available: ${slug}`);

    const amountCents = Math.round((pkg.price ?? 0) / 100);
    if (amountCents <= 0) throw new BadRequestException('Top-up total must be > 0');

    const transactionId = randomUUID();
    const customerId = await this.stripe.getOrCreateCustomer(userEmail, userId);

    const topUp = await this.prisma.topUp.create({
      data: {
        esimId: esim.id,
        provider: esim.provider,
        transactionId,
        packageCode: pkg.packageCode!,
        slug: pkg.slug ?? null,
        amountCents,
        currency: 'usd',
        status: TopUpStatus.CREATED,
      },
    });

    const intent = await this.stripe.createPaymentIntent({
      idempotencyKey: `topup:${topUp.id}:payment-intent:v1`,
      amountCents,
      currency: 'usd',
      customerId,
      metadata: {
        kind: 'topup',
        topUpId: topUp.id,
        userId,
        esimId: esim.id,
        transactionId,
      },
    });

    await this.prisma.topUp.update({
      where: { id: topUp.id },
      data: { stripePaymentIntentId: intent.id },
    });

    return {
      topUpId: topUp.id,
      transactionId,
      amountCents,
      currency: 'usd',
      paymentIntentId: intent.id,
      clientSecret: intent.client_secret,
    };
  }

  async getStatus(userId: string, esimId: string, topUpId: string) {
    const topUp = await this.prisma.topUp.findFirst({
      where: { id: topUpId, esimId, esim: { userId } },
    });
    if (!topUp) throw new NotFoundException('Top-up not found');

    return {
      id: topUp.id,
      status: topUp.status,
      transactionId: topUp.transactionId,
      providerOrderNo: topUp.providerOrderNo,
      amountCents: topUp.amountCents,
      currency: topUp.currency,
      createdAt: topUp.createdAt,
      paidAt: topUp.paidAt,
      provisionedAt: topUp.provisionedAt,
      failedReason: topUp.failedReason,
    };
  }
}
