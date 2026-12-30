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
import { Prisma } from '@prisma/client';
import { Queue } from 'bullmq';
import type { Request } from 'express';
import Stripe from 'stripe';
import { StripeService } from '../payments/stripe.service';
import { PrismaService } from '../prisma/prisma.service';
import { Q_PROVISION } from '../queue/queue.module';

/** Stripe signature verification + durable inbox. Processing happens in BullMQ. */
@Controller('webhooks/stripe')
export class StripeWebhookController {
  private readonly log = new Logger(StripeWebhookController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeService,
    @Inject(Q_PROVISION) private readonly queue: Queue,
  ) {}

  @Post()
  @HttpCode(200)
  async receive(@Req() req: Request, @Headers('stripe-signature') sig: string) {
    if (!sig) throw new BadRequestException('Missing stripe-signature header');

    let event: Stripe.Event;
    try {
      event = this.stripe.constructEvent(req.body as Buffer, sig);
    } catch (error) {
      this.log.warn(`Stripe signature verification failed: ${(error as Error).message}`);
      throw new BadRequestException('Bad signature');
    }

    let stored = await this.prisma.webhookEvent.findUnique({
      where: { notifyId: event.id },
    });
    if (stored && stored.source !== 'stripe') {
      throw new BadRequestException('Webhook event identifier collision');
    }

    if (!stored) {
      try {
        stored = await this.prisma.webhookEvent.create({
          data: {
            source: 'stripe',
            notifyId: event.id,
            notifyType: event.type,
            payload: event as unknown as Prisma.InputJsonValue,
          },
        });
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
          throw error;
        }
        stored = await this.prisma.webhookEvent.findUnique({ where: { notifyId: event.id } });
      }
    }

    if (stored?.processedAt) return { received: true, duplicate: true };

    // If enqueue fails we intentionally return 5xx. Stripe retries, finds the
    // unprocessed inbox row, and safely attempts enqueue again.
    await this.queue.add(
      event.type,
      { notifyId: event.id },
      {
        jobId: `stripe-${event.id}`,
        attempts: 12,
        backoff: { type: 'exponential', delay: 15_000 },
        removeOnComplete: 1000,
        removeOnFail: 5000,
      },
    );

    return { received: true };
  }
}
