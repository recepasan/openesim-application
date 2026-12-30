import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OrderStatus, Provider, TopUpStatus } from '@prisma/client';
import { Job, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import Stripe from 'stripe';
import { EsimAccessService } from '../esimaccess/esimaccess.service';
import { EsimcardProvisioningService } from '../esimcard/esimcard-provisioning.service';
import { StripeService } from '../payments/stripe.service';
import { PrismaService } from '../prisma/prisma.service';
import { Q_PROVISION, REDIS } from '../queue/queue.module';

interface StripeJobData {
  notifyId: string;
}

/** Durable Stripe event processor. Provider calls run outside the webhook request. */
@Injectable()
export class StripeWebhookProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(StripeWebhookProcessor.name);
  private worker?: Worker<StripeJobData>;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly prisma: PrismaService,
    private readonly esimAccess: EsimAccessService,
    private readonly esimcardProvisioning: EsimcardProvisioningService,
    private readonly stripe: StripeService,
  ) {}

  onModuleInit(): void {
    this.worker = new Worker<StripeJobData>(
      Q_PROVISION,
      async (job) => this.handle(job),
      { connection: this.redis, concurrency: 4 },
    );
    this.worker.on('failed', (job, error) => {
      this.log.error(`Stripe job ${job?.id} failed: ${error.message}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }

  private async handle(job: Job<StripeJobData>): Promise<void> {
    const row = await this.prisma.webhookEvent.findUnique({
      where: { notifyId: job.data.notifyId },
    });
    if (!row || row.source !== 'stripe') {
      throw new Error(`Stripe webhook event ${job.data.notifyId} not found`);
    }
    if (row.processedAt) return;

    const event = row.payload as unknown as Stripe.Event;
    try {
      this.stripe.assertMode(event);
      switch (event.type) {
        case 'payment_intent.succeeded':
          await this.onSucceeded(event.data.object as Stripe.PaymentIntent);
          break;
        case 'payment_intent.payment_failed':
          await this.onFailed(event.data.object as Stripe.PaymentIntent);
          break;
        default:
          this.log.debug(`Unhandled Stripe event type ${event.type}`);
      }

      await this.prisma.webhookEvent.update({
        where: { notifyId: row.notifyId },
        data: { processedAt: new Date(), error: null },
      });
    } catch (error) {
      await this.prisma.webhookEvent.update({
        where: { notifyId: row.notifyId },
        data: { error: (error as Error).message.slice(0, 2000) },
      });
      throw error;
    }
  }

  private async onSucceeded(pi: Stripe.PaymentIntent): Promise<void> {
    if (pi.metadata?.kind === 'order') {
      await this.provisionOrder(pi);
      return;
    }
    if (pi.metadata?.kind === 'topup') {
      await this.provisionTopUp(pi);
      return;
    }
    throw new Error(`Unknown payment metadata.kind=${pi.metadata?.kind ?? 'missing'}`);
  }

  private async onFailed(pi: Stripe.PaymentIntent): Promise<void> {
    const reason = pi.last_payment_error?.message ?? 'Payment failed';
    if (pi.metadata?.kind === 'order') {
      await this.prisma.order.updateMany({
        where: { stripePaymentIntentId: pi.id, status: OrderStatus.CREATED },
        data: { status: OrderStatus.FAILED, failedReason: reason },
      });
    } else if (pi.metadata?.kind === 'topup') {
      await this.prisma.topUp.updateMany({
        where: { stripePaymentIntentId: pi.id, status: TopUpStatus.CREATED },
        data: { status: TopUpStatus.FAILED, failedReason: reason },
      });
    }
  }

  private validatePayment(
    pi: Stripe.PaymentIntent,
    expected: { id: string; transactionId: string; amountCents: number; currency: string },
    metadataIdKey: 'orderId' | 'topUpId',
  ): void {
    if (pi.status !== 'succeeded') throw new Error(`PaymentIntent ${pi.id} is ${pi.status}`);
    if (pi.amount !== expected.amountCents || pi.amount_received !== expected.amountCents) {
      throw new Error(`PaymentIntent ${pi.id} amount mismatch`);
    }
    if (pi.currency.toLowerCase() !== expected.currency.toLowerCase()) {
      throw new Error(`PaymentIntent ${pi.id} currency mismatch`);
    }
    if (
      pi.metadata?.[metadataIdKey] !== expected.id ||
      pi.metadata?.transactionId !== expected.transactionId
    ) {
      throw new Error(`PaymentIntent ${pi.id} metadata mismatch`);
    }
  }

  private async provisionOrder(pi: Stripe.PaymentIntent): Promise<void> {
    const order = await this.prisma.order.findUnique({
      where: { stripePaymentIntentId: pi.id },
      include: { items: true },
    });
    if (!order) throw new Error(`No order found for PaymentIntent ${pi.id}`);
    if (order.status === OrderStatus.PROVISIONED) return;
    if (order.status === OrderStatus.REFUNDED) {
      throw new Error(`Refusing to provision refunded order ${order.id}`);
    }

    this.validatePayment(pi, order, 'orderId');
    this.stripe.assertFulfillmentAllowed(order.provider);
    // A late payment event must not reopen a completed or refunded purchase.
    // A failed card attempt can still succeed before any payment was recorded.
    const accepted = await this.prisma.order.updateMany({
      where: {
        id: order.id,
        OR: [
          { status: { in: [OrderStatus.CREATED, OrderStatus.PAID] } },
          { status: OrderStatus.FAILED, paidAt: null },
        ],
      },
      data: {
        status: OrderStatus.PAID,
        paidAt: order.paidAt ?? new Date(),
        failedReason: null,
      },
    });
    if (!accepted.count) return;

    if (order.provider === Provider.ESIMCARD) {
      await this.esimcardProvisioning.provisionPaidOrder(order.id);
      return;
    }

    if (order.providerOrderNo) return;

    const response = await this.esimAccess.placeOrder({
      transactionId: order.transactionId,
      packageInfoList: order.items.map((item) => ({
        packageCode: item.packageCode,
        count: item.count,
        ...(item.periodNum ? { periodNum: item.periodNum } : {}),
      })),
    });
    await this.prisma.order.updateMany({
      where: { id: order.id, status: OrderStatus.PAID, providerOrderNo: null },
      data: { providerOrderNo: response.orderNo },
    });
  }

  private async provisionTopUp(pi: Stripe.PaymentIntent): Promise<void> {
    const topUp = await this.prisma.topUp.findUnique({
      where: { stripePaymentIntentId: pi.id },
      include: { esim: true },
    });
    if (!topUp) throw new Error(`No top-up found for PaymentIntent ${pi.id}`);
    if (topUp.status === TopUpStatus.PROVISIONED) return;
    if (topUp.status === TopUpStatus.REFUNDED) {
      throw new Error(`Refusing to provision refunded top-up ${topUp.id}`);
    }

    this.validatePayment(pi, topUp, 'topUpId');
    this.stripe.assertFulfillmentAllowed(Provider.ESIMACCESS);
    // A late payment event must not reopen a completed or refunded purchase.
    // A failed card attempt can still succeed before any payment was recorded.
    const accepted = await this.prisma.topUp.updateMany({
      where: {
        id: topUp.id,
        OR: [
          { status: { in: [TopUpStatus.CREATED, TopUpStatus.PAID] } },
          { status: TopUpStatus.FAILED, paidAt: null },
        ],
      },
      data: {
        status: TopUpStatus.PAID,
        paidAt: topUp.paidAt ?? new Date(),
        failedReason: null,
      },
    });
    if (!accepted.count) return;

    if (topUp.providerOrderNo) return;

    const response = await this.esimAccess.topUp({
      transactionId: topUp.transactionId,
      iccid: topUp.esim.iccid,
      packageCode: topUp.packageCode,
    });
    if (response.transactionId !== topUp.transactionId || response.iccid !== topUp.esim.iccid ||
        !Number.isSafeInteger(response.totalVolume) || !Number.isSafeInteger(response.orderUsage) ||
        response.totalVolume < 0 || response.orderUsage < 0) {
      throw new Error('Invalid or mismatched top-up result');
    }

    const appliedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      const claim = await tx.topUp.updateMany({
        where: { id: topUp.id, status: TopUpStatus.PAID, providerOrderNo: null },
        data: {
          providerOrderNo: response.orderNo ?? null,
          status: TopUpStatus.PROVISIONED,
          provisionedAt: appliedAt,
        },
      });
      if (!claim.count) return;
      await tx.esim.update({
        where: { id: topUp.esimId, iccid: response.iccid, provider: Provider.ESIMACCESS },
        data: {
          totalVolume: BigInt(response.totalVolume),
          orderUsage: BigInt(response.orderUsage),
          remainVolume: BigInt(Math.max(0, response.totalVolume - response.orderUsage)),
          totalDuration: response.totalDuration,
          expiredTime: response.expiredTime ? new Date(response.expiredTime) : undefined,
          lastUsageUpdate: appliedAt,
        },
      });
    });
    await this.redis.del(`usage:${Provider.ESIMACCESS}:${topUp.esim.iccid}`);
  }
}
