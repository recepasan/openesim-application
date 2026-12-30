import { Injectable, Logger } from '@nestjs/common';
import { OrderStatus, Prisma, Provider } from '@prisma/client';
import { FcmService } from '../notifications/fcm.service';
import { StripeService } from '../payments/stripe.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  EsimcardPurchaseRejectedError,
  EsimcardService,
} from './esimcard.service';
import { EsimcardPurchaseResponse, EsimcardSimSummary } from './esimcard.types';

interface ProviderSnapshot {
  packageId?: string;
  packageName?: string;
  purchaseResponse?: Prisma.JsonValue;
}

@Injectable()
export class EsimcardProvisioningService {
  private readonly log = new Logger(EsimcardProvisioningService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly esimcard: EsimcardService,
    private readonly stripe: StripeService,
    private readonly fcm: FcmService,
  ) {}

  async provisionPaidOrder(orderId: string): Promise<void> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { items: true },
    });
    if (!order || order.provider !== Provider.ESIMCARD) {
      throw new Error(`eSIMCard order ${orderId} not found`);
    }
    if (order.status !== OrderStatus.PAID) return;
    if (order.providerStatus === 'REJECTED') {
      await this.refundRejectedOrder(order.id, order.stripePaymentIntentId);
      return;
    }
    if (order.providerRequestStartedAt) {
      await this.reconcilePaidOrder(order.id);
      return;
    }
    if (order.items.length !== 1 || order.items[0].count !== 1) {
      throw new Error('eSIMCard orders must contain exactly one package');
    }

    // Persist the claim before the non-idempotent POST. A package name or
    // inventory change cannot identify the owner of a newly allocated SIM.
    const snapshot: ProviderSnapshot = {
      packageId: order.items[0].packageCode,
      packageName: order.items[0].packageName,
    };
    const startedAt = new Date();
    const claimed = await this.prisma.order.updateMany({
      where: {
        id: order.id,
        status: OrderStatus.PAID,
        providerRequestStartedAt: null,
      },
      data: {
        providerRequestStartedAt: startedAt,
        providerStatus: 'PURCHASE_STARTED',
        providerPayload: snapshot as Prisma.InputJsonValue,
      },
    });
    if (claimed.count === 0) {
      await this.reconcilePaidOrder(order.id);
      return;
    }

    try {
      const response = await this.esimcard.purchasePackage(order.items[0].packageCode);
      const providerEsimId = response.data?.sim?.id ?? null;
      await this.prisma.order.updateMany({
        where: { id: order.id, status: OrderStatus.PAID },
        data: {
          providerOrderNo: providerEsimId,
          providerStatus: response.data?.sim_applied ? 'ALLOCATED' : 'PENDING',
          providerPayload: {
            ...snapshot,
            purchaseResponse: response as unknown as Prisma.InputJsonValue,
          } as Prisma.InputJsonValue,
          failedReason: null,
        },
      });
    } catch (error) {
      if (error instanceof EsimcardPurchaseRejectedError) {
        await this.prisma.order.updateMany({
          where: { id: order.id, status: OrderStatus.PAID },
          data: {
            providerStatus: 'REJECTED',
            failedReason: error.message.slice(0, 2000),
          },
        });
        await this.refundRejectedOrder(order.id, order.stripePaymentIntentId);
        return;
      }

      // Timeout, network failure, 429 and 5xx are unknown outcomes. Never
      // repeat purchase. An unidentified SIM requires manual review.
      const message = (error as Error).message;
      await this.prisma.order.updateMany({
        where: { id: order.id, status: OrderStatus.PAID },
        data: {
          providerStatus: 'UNKNOWN',
          failedReason: `Provider outcome unknown; manual review required: ${message}`.slice(0, 2000),
        },
      });
      this.log.error(`Unknown eSIMCard purchase outcome for ${order.id}: ${message}`);
      return;
    }

    // A lookup failure must not overwrite an accepted purchase as UNKNOWN.
    await this.reconcilePaidOrder(order.id);
  }

  async reconcilePaidOrder(orderId: string): Promise<boolean> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { items: true },
    });
    if (!order || order.provider !== Provider.ESIMCARD) return false;
    if (order.status === OrderStatus.PROVISIONED) return true;
    if (order.status !== OrderStatus.PAID) return false;
    if (order.providerStatus === 'REJECTED') {
      await this.refundRejectedOrder(order.id, order.stripePaymentIntentId);
      return false;
    }
    if (!order.providerRequestStartedAt) return false;

    const simId = order.providerOrderNo;
    if (!simId) return false;
    const snapshot = (order.providerPayload ?? {}) as unknown as ProviderSnapshot;
    const purchased = (snapshot.purchaseResponse as EsimcardPurchaseResponse | undefined)?.data?.sim;
    if (purchased?.id && purchased.id !== simId) return false;

    const detail = await this.esimcard.getMyEsim(simId);
    const sim = detail?.sim;
    if (!sim || sim.id !== simId || !sim.iccid || !sim.status) return false;
    if (purchased?.iccid && purchased.iccid !== sim.iccid) return false;
    const link = sim.universal_link || purchased?.universal_link;
    if (!link) return false;
    return this.materialize(
      order.id,
      order.userId,
      { ...sim, universal_link: link },
      detail?.in_use_packages ?? [],
    );
  }

  private async materialize(
    orderId: string,
    userId: string,
    sim: EsimcardSimSummary & { universal_link: string },
    inUsePackages: Array<{ id: string; package: string; status: string }>,
  ): Promise<boolean> {
    const activationCode = activationCodeFromUniversalLink(sim.universal_link);
    const normalizedStatus = /^(installed|active)$/i.test(sim.status.trim())
      ? 'IN_USE'
      : 'GOT_RESOURCE';

    const completed = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.order.updateMany({
        where: {
          id: orderId, userId, provider: Provider.ESIMCARD,
          status: OrderStatus.PAID, providerOrderNo: sim.id,
        },
        data: {
          providerStatus: 'PROVISIONED',
          status: OrderStatus.PROVISIONED,
          provisionedAt: new Date(),
          failedReason: null,
        },
      });
      if (!claim.count) return false;
      // Unique constraints reject a SIM already assigned to another order.
      // The status change above rolls back with the insert on conflict.
      await tx.esim.create({
        data: {
          userId,
          orderId,
          provider: Provider.ESIMCARD,
          providerEsimId: sim.id,
          iccid: sim.iccid,
          esimTranNo: sim.id,
          activationCode,
          qrCodeUrl: sim.universal_link,
          shortUrl: sim.universal_link,
          esimStatus: normalizedStatus,
          smdpStatus: sim.status.toUpperCase(),
          totalVolume: BigInt(0),
          orderUsage: BigInt(0),
          packageListJson: {
            sim: sim as unknown as Prisma.InputJsonValue,
            inUsePackages: inUsePackages as unknown as Prisma.InputJsonValue,
          } as Prisma.InputJsonValue,
        },
      });
      return true;
    });
    if (!completed) return false;

    await this.fcm.sendToUser(
      userId,
      'eSIM hazır',
      'eSIM\'iniz cihazınıza kurulmaya hazır.',
      { type: 'order_ready', orderId },
    );
    return true;
  }

  private async refundRejectedOrder(
    orderId: string,
    paymentIntentId: string | null,
  ): Promise<void> {
    if (!paymentIntentId) throw new Error(`Order ${orderId} has no PaymentIntent to refund`);
    const refund = await this.stripe.refundPaymentIntent({
      paymentIntentId,
      idempotencyKey: `order:${orderId}:provider-rejection-refund:v1`,
      reason: 'eSIMCard rejected fulfillment',
    });
    await this.prisma.order.updateMany({
      where: { id: orderId, status: OrderStatus.PAID, providerStatus: 'REJECTED' },
      data: {
        status: OrderStatus.REFUNDED,
        providerStatus: 'REFUNDED',
        failedReason: `Provider rejected fulfillment; Stripe refund ${refund.id}`,
      },
    });
  }
}

function activationCodeFromUniversalLink(link: string): string {
  try {
    const cardData = new URL(link).searchParams.get('carddata');
    return cardData ? decodeURIComponent(cardData) : link;
  } catch {
    return link;
  }
}
