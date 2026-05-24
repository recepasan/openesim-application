import { Body, Controller, HttpCode, Inject, Logger, Post } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { Q_WEBHOOK } from '../queue/queue.module';

/**
 * Envelope shape per docs:
 *   { notifyType, notifyId, eventGenerateTime, content }
 *
 * Strategy:
 *  1. Insert row keyed on notifyId UNIQUE. If insert fails on uniqueness,
 *     the event is a duplicate — return 200 OK without further work.
 *  2. Otherwise, enqueue for background processing and return 200 OK fast.
 *     The processor calls /esim/query, updates eSIMs, sends push, etc.
 */
export interface EsimAccessWebhookBody {
  notifyType: string;
  notifyId: string;
  eventGenerateTime?: string;
  content?: Record<string, unknown>;
}

@Controller('webhooks/esimaccess')
export class EsimAccessWebhookController {
  private readonly log = new Logger(EsimAccessWebhookController.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(Q_WEBHOOK) private readonly queue: Queue,
  ) {}

  @Post()
  @HttpCode(200)
  async receive(@Body() body: EsimAccessWebhookBody) {
    if (!body?.notifyId || !body?.notifyType) {
      this.log.warn('Malformed webhook (missing notifyId/notifyType)');
      return { ok: true };
    }

    try {
      await this.prisma.webhookEvent.create({
        data: {
          source: 'esimaccess',
          notifyId: body.notifyId,
          notifyType: body.notifyType,
          payload: body as unknown as Prisma.InputJsonValue,
        },
      });
    } catch (e: unknown) {
      // P2002 = unique constraint violation = duplicate
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        this.log.debug(`Duplicate webhook notifyId=${body.notifyId} — skipping.`);
        return { ok: true, duplicate: true };
      }
      throw e;
    }

    // Filter out high-volume SMDP_EVENT noise from background work to keep the
    // queue small; we already logged the row in webhook_events for audit.
    if (body.notifyType === 'SMDP_EVENT' || body.notifyType === 'CHECK_HEALTH') {
      this.log.debug(`Received ${body.notifyType} notifyId=${body.notifyId} (not enqueued)`);
      return { ok: true };
    }

    await this.queue.add(body.notifyType, body, {
      attempts: 5,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    });

    return { ok: true };
  }
}
