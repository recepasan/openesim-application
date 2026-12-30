import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Inject,
  Logger,
  Post,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { Q_WEBHOOK } from '../queue/queue.module';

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
      throw new BadRequestException('Missing notifyId or notifyType');
    }

    let stored = await this.prisma.webhookEvent.findUnique({
      where: { notifyId: body.notifyId },
    });
    if (stored && stored.source !== 'esimaccess') {
      throw new BadRequestException('Webhook event identifier collision');
    }

    if (!stored) {
      try {
        stored = await this.prisma.webhookEvent.create({
          data: {
            source: 'esimaccess',
            notifyId: body.notifyId,
            notifyType: body.notifyType,
            payload: body as unknown as Prisma.InputJsonValue,
          },
        });
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
          throw error;
        }
        stored = await this.prisma.webhookEvent.findUnique({
          where: { notifyId: body.notifyId },
        });
      }
    }

    if (stored?.processedAt) return { ok: true, duplicate: true };

    const notifyType = stored?.notifyType ?? body.notifyType;
    if (notifyType === 'SMDP_EVENT' || notifyType === 'CHECK_HEALTH') {
      await this.prisma.webhookEvent.update({
        where: { notifyId: body.notifyId },
        data: { processedAt: new Date(), error: null },
      });
      return { ok: true };
    }

    // Queue failure intentionally propagates as 5xx. Provider redelivery then
    // reuses this unprocessed inbox row instead of losing the event.
    await this.queue.add(notifyType, { notifyId: body.notifyId }, {
      jobId: `esimaccess-${body.notifyId}`,
      attempts: 12,
      backoff: { type: 'exponential', delay: 15_000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    });

    return { ok: true };
  }
}
