import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { OrderStatus, Prisma, Provider, TopUpStatus } from '@prisma/client';
import { Queue } from 'bullmq';
import { EsimcardProvisioningService } from '../esimcard/esimcard-provisioning.service';
import { PrismaService } from '../prisma/prisma.service';
import { Q_PROVISION, Q_WEBHOOK } from '../queue/queue.module';
import { EsimAccessWebhookProcessor } from './esimaccess.processor';

/**
 * Recovers durable inbox rows whose BullMQ job disappeared or exhausted its
 * retries. Business handlers remain idempotent, so re-enqueue is safe.
 */
@Injectable()
export class WebhookReconciliationService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly log = new Logger(WebhookReconciliationService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(Q_PROVISION) private readonly provisionQueue: Queue,
    @Inject(Q_WEBHOOK) private readonly providerQueue: Queue,
    private readonly providerProcessor: EsimAccessWebhookProcessor,
    private readonly esimcardProvisioning: EsimcardProvisioningService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.reconcile();
    this.timer = setInterval(() => void this.reconcile(), 60_000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async reconcile(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const cutoff = new Date(Date.now() - 60_000);
      const deadLetterCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const events = await this.prisma.webhookEvent.findMany({
        where: {
          processedAt: null,
          receivedAt: { lt: cutoff },
          OR: [{ error: null }, { error: { not: { startsWith: 'DEAD_LETTER:' } } }],
        },
        orderBy: { receivedAt: 'asc' },
        take: 100,
      });

      for (const event of events) {
        if (event.receivedAt < deadLetterCutoff) {
          await this.deadLetter(event);
          continue;
        }

        const queue = event.source === 'stripe' ? this.provisionQueue : this.providerQueue;
        if (event.source !== 'stripe' && event.source !== 'esimaccess') {
          this.log.error(`Unknown webhook source ${event.source} for ${event.notifyId}`);
          continue;
        }

        const jobId = `${event.source === 'stripe' ? 'stripe' : 'esimaccess'}-${event.notifyId}`;
        const existing = await queue.getJob(jobId);
        if (existing) {
          const state = await existing.getState();
          if (state !== 'failed' && state !== 'completed') continue;
          await existing.remove();
        }

        await queue.add(event.notifyType, { notifyId: event.notifyId }, {
          jobId,
          attempts: 12,
          backoff: { type: 'exponential', delay: 15_000 },
          removeOnComplete: 1000,
          removeOnFail: 5000,
        });
        this.log.warn(
          `Re-enqueued unprocessed ${event.source} event ${event.notifyId}` +
            (event.error ? ` after error: ${event.error}` : ''),
        );
      }

      const paidOrders = await this.prisma.order.findMany({
        where: {
          status: OrderStatus.PAID,
          paidAt: { lt: cutoff },
          OR: [
            {
              provider: Provider.ESIMACCESS,
              providerOrderNo: { not: null },
            },
            {
              provider: Provider.ESIMCARD,
              providerRequestStartedAt: { not: null },
            },
          ],
        },
        select: { id: true, provider: true, paidAt: true },
        orderBy: { paidAt: 'asc' },
        take: 50,
      });
      for (const order of paidOrders) {
        try {
          const recovered =
            order.provider === Provider.ESIMCARD
              ? await this.esimcardProvisioning.reconcilePaidOrder(order.id)
              : await this.providerProcessor.reconcilePaidOrder(order.id);
          if (recovered) {
            this.log.warn(`Recovered paid ${order.provider} order ${order.id}`);
            continue;
          }
          if (
            order.provider === Provider.ESIMCARD &&
            order.paidAt &&
            order.paidAt < deadLetterCutoff
          ) {
            await this.prisma.order.updateMany({
              where: { id: order.id, status: OrderStatus.PAID },
              data: {
                status: OrderStatus.FAILED,
                providerStatus: 'MANUAL_REVIEW',
                failedReason:
                  'eSIMCard fulfillment was not identifiable after 24h; manual provider reconciliation and refund review required',
              },
            });
          }
        } catch (error) {
          this.log.warn(
            `Paid ${order.provider} order ${order.id} is not ready for reconciliation: ${(error as Error).message}`,
          );
        }
      }
    } catch (error) {
      this.log.error(`Webhook reconciliation failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  private async deadLetter(event: {
    notifyId: string;
    source: string;
    payload: Prisma.JsonValue;
    error: string | null;
  }): Promise<void> {
    const reason = `Manual review required after 24h: ${event.error ?? 'processing timeout'}`;
    if (event.source === 'stripe') {
      const payload = event.payload as Record<string, any>;
      const paymentIntent = payload.data?.object as Record<string, any> | undefined;
      const paymentIntentId = paymentIntent?.id as string | undefined;
      const kind = paymentIntent?.metadata?.kind as string | undefined;
      if (paymentIntentId && kind === 'order') {
        await this.prisma.order.updateMany({
          where: {
            stripePaymentIntentId: paymentIntentId,
            status: { in: [OrderStatus.CREATED, OrderStatus.PAID] },
          },
          data: { status: OrderStatus.FAILED, failedReason: reason },
        });
      } else if (paymentIntentId && kind === 'topup') {
        await this.prisma.topUp.updateMany({
          where: {
            stripePaymentIntentId: paymentIntentId,
            status: { in: [TopUpStatus.CREATED, TopUpStatus.PAID] },
          },
          data: { status: TopUpStatus.FAILED, failedReason: reason },
        });
      }
    }

    await this.prisma.webhookEvent.update({
      where: { notifyId: event.notifyId },
      data: { error: `DEAD_LETTER: ${reason}`.slice(0, 2000) },
    });
    this.log.error(
      `DEAD_LETTER webhook ${event.source}/${event.notifyId}; operator must reconcile provider and refund if fulfillment failed`,
    );
  }
}
