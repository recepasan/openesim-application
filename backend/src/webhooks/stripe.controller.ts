import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Logger,
  Post,
  Req,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { OrderStatus, Prisma, TopUpStatus } from '@prisma/client';
import type { Request } from 'express';
import Stripe from 'stripe';
import { EsimAccessService } from '../esimaccess/esimaccess.service';
import { PrismaService } from '../prisma/prisma.service';
import { Q_PROVISION } from '../queue/queue.module';
import { StripeService } from '../payments/stripe.service';

/**
 * Stripe → us.
 *
 * Critical: main.ts mounts `raw({ type: 'application/json' })` for this path so
 * `req.body` is a Buffer, required for signature verification.
 *
 * Idempotency: Stripe may deliver the same event multiple times. We dedup on
 * `event.id` via the same WebhookEvent table used for the provider.
 */
@Controller('webhooks/stripe')
export class StripeWebhookController {
  private readonly log = new Logger(StripeWebhookController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeService,
    private readonly esimAccess: EsimAccessService,
    @Inject(Q_PROVISION) private readonly queue: Queue,
  ) {}

  @Post()
  @HttpCode(200)
  async receive(@Req() req: Request, @Headers('stripe-signature') sig: string) {
    if (!sig) throw new BadRequestException('Missing stripe-signature header');

    let event: Stripe.Event;
    try {
      event = this.stripe.constructEvent(req.body as Buffer, sig);
    } catch (e) {
      this.log.error(`Stripe signature verification failed: ${(e as Error).message}`);
      throw new BadRequestException('Bad signature');
    }

    // Dedup
    try {
      await this.prisma.webhookEvent.create({
        data: {
          source: 'stripe',
          notifyId: event.id,
          notifyType: event.type,
          payload: event as unknown as Prisma.InputJsonValue,
        },
      });
    } catch (e: unknown) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        this.log.debug(`Duplicate Stripe event ${event.id} — skipping.`);
        return { received: true };
      }
      throw e;
    }

    switch (event.type) {
      case 'payment_intent.succeeded':
        await this.onPaymentIntentSucceeded(event.data.object as Stripe.PaymentIntent);
        break;
      case 'payment_intent.payment_failed':
        await this.onPaymentIntentFailed(event.data.object as Stripe.PaymentIntent);
        break;
      default:
        this.log.debug(`Unhandled Stripe event type ${event.type}`);
    }

    await this.prisma.webhookEvent.update({
      where: { notifyId: event.id },
      data: { processedAt: new Date() },
    });

    return { received: true };
  }

  private async onPaymentIntentSucceeded(pi: Stripe.PaymentIntent): Promise<void> {
    const kind = pi.metadata?.kind; // "order" | "topup"
    if (kind === 'order') {
      await this.provisionOrder(pi);
    } else if (kind === 'topup') {
      await this.provisionTopUp(pi);
    } else {
      this.log.warn(`payment_intent.succeeded with unknown metadata.kind=${kind}`);
    }
  }

  private async onPaymentIntentFailed(pi: Stripe.PaymentIntent): Promise<void> {
    const kind = pi.metadata?.kind;
    if (kind === 'order') {
      await this.prisma.order.updateMany({
        where: { stripePaymentIntentId: pi.id },
        data: { status: OrderStatus.FAILED, failedReason: pi.last_payment_error?.message ?? null },
      });
    } else if (kind === 'topup') {
      await this.prisma.topUp.updateMany({
        where: { stripePaymentIntentId: pi.id },
        data: { status: TopUpStatus.FAILED, failedReason: pi.last_payment_error?.message ?? null },
      });
    }
  }

  // ===== Place the order with eSIM Access =====
  // We use the same transactionId stored on our Order row so retries (or
  // duplicate Stripe deliveries) end up idempotent at the provider.
  private async provisionOrder(pi: Stripe.PaymentIntent): Promise<void> {
    const order = await this.prisma.order.findUnique({
      where: { stripePaymentIntentId: pi.id },
      include: { items: true },
    });
    if (!order) {
      this.log.error(`No order found for paymentIntent ${pi.id}`);
      return;
    }
    if (order.status !== OrderStatus.CREATED) {
      this.log.debug(`Order ${order.id} already in status ${order.status} — skipping.`);
      return;
    }

    await this.prisma.order.update({
      where: { id: order.id },
      data: { status: OrderStatus.PAID, paidAt: new Date() },
    });

    try {
      const res = await this.esimAccess.placeOrder({
        transactionId: order.transactionId,
        packageInfoList: order.items.map((it) => ({
          packageCode: it.packageCode,
          count: it.count,
          ...(it.periodNum ? { periodNum: it.periodNum } : {}),
        })),
      });
      await this.prisma.order.update({
        where: { id: order.id },
        data: { providerOrderNo: res.orderNo },
      });
      // ORDER_STATUS webhook will arrive shortly; processor will fetch ICCID.
    } catch (e) {
      this.log.error(`Provisioning failed for order ${order.id}: ${(e as Error).message}`);
      await this.prisma.order.update({
        where: { id: order.id },
        data: { status: OrderStatus.FAILED, failedReason: (e as Error).message },
      });
    }
  }

  private async provisionTopUp(pi: Stripe.PaymentIntent): Promise<void> {
    const topUp = await this.prisma.topUp.findUnique({
      where: { stripePaymentIntentId: pi.id },
      include: { esim: true },
    });
    if (!topUp) {
      this.log.error(`No topup found for paymentIntent ${pi.id}`);
      return;
    }
    if (topUp.status !== TopUpStatus.CREATED) return;

    await this.prisma.topUp.update({
      where: { id: topUp.id },
      data: { status: TopUpStatus.PAID, paidAt: new Date() },
    });

    try {
      const res = await this.esimAccess.topUp({
        transactionId: topUp.transactionId,
        iccid: topUp.esim.iccid,
        packageCode: topUp.packageCode,
      });
      await this.prisma.topUp.update({
        where: { id: topUp.id },
        data: {
          providerOrderNo: res.orderNo,
          status: TopUpStatus.PROVISIONED,
          provisionedAt: new Date(),
        },
      });
    } catch (e) {
      this.log.error(`Top-up provisioning failed: ${(e as Error).message}`);
      await this.prisma.topUp.update({
        where: { id: topUp.id },
        data: { status: TopUpStatus.FAILED, failedReason: (e as Error).message },
      });
    }
  }
}
