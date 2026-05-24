import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OrderStatus } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import { CatalogService } from '../catalog/catalog.service';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../payments/stripe.service';
import { CreateOrderDto } from './dto';

/**
 * Order lifecycle:
 *
 *   CREATED  ─stripe payment_intent.succeeded─▶  PAID
 *   PAID     ─provisionOrder() inside Stripe webhook─▶  esimaccess.placeOrder()
 *   PAID     ─eSIM Access ORDER_STATUS=GOT_RESOURCE─▶  PROVISIONED  (ICCID, QR, LPA fetched)
 *
 * transactionId is generated here (UUIDv4) and reused if the same Stripe event
 * is delivered twice — the provider treats matching transactionIds as the same
 * request, so we get free idempotency at the provider boundary.
 *
 * Provider returns prices in `value * 10000 = USD`. We store everything as
 * USD cents (USD * 100) in our DB to keep math simple with Stripe.
 */
@Injectable()
export class OrdersService {
  private readonly log = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogService,
    private readonly stripe: StripeService,
  ) {}

  async create(userId: string, userEmail: string, dto: CreateOrderDto) {
    // Resolve packages from catalog (slug → full plan with current price).
    const resolved = await Promise.all(
      dto.items.map(async (it) => {
        const pkg = await this.catalog.getPackageBySlug(it.slug);
        if (!pkg) throw new BadRequestException(`Unknown slug: ${it.slug}`);
        return { item: it, pkg };
      }),
    );

    // Compute total in USD cents.
    // CatalogService already applied our markup (PRICE_MARGIN + flat) and
    // rounded UP to a whole dollar. `price` is encoded as USD * 10_000.
    const amountCents = resolved.reduce((sum, { item, pkg }) => {
      const unitCents = Math.round((pkg.price ?? 0) / 100);
      return sum + unitCents * item.count;
    }, 0);

    if (amountCents <= 0) throw new BadRequestException('Order total must be > 0');

    const transactionId = uuidv4();

    // Create the order + items first, then the PaymentIntent referencing it.
    const customerId = await this.stripe.getOrCreateCustomer(userEmail, userId);

    const order = await this.prisma.order.create({
      data: {
        userId,
        transactionId,
        amountCents,
        currency: 'usd',
        status: OrderStatus.CREATED,
        items: {
          create: resolved.map(({ item, pkg }) => ({
            packageCode: pkg.packageCode!,
            slug: pkg.slug ?? null,
            packageName: pkg.name ?? '',
            count: item.count,
            unitPriceCents: Math.round((pkg.price ?? 0) / 100),
            periodNum: item.periodNum ?? null,
          })),
        },
      },
    });

    const intent = await this.stripe.createPaymentIntent({
      amountCents,
      currency: 'usd',
      customerId,
      metadata: {
        kind: 'order',
        orderId: order.id,
        userId,
        transactionId,
      },
    });

    await this.prisma.order.update({
      where: { id: order.id },
      data: { stripePaymentIntentId: intent.id },
    });

    return {
      orderId: order.id,
      transactionId,
      amountCents,
      currency: 'usd',
      paymentIntentId: intent.id,
      clientSecret: intent.client_secret,
    };
  }

  async getStatus(userId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: {
        items: true,
        esims: { select: { id: true, iccid: true, esimStatus: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');

    return {
      id: order.id,
      status: order.status,
      transactionId: order.transactionId,
      providerOrderNo: order.providerOrderNo,
      amountCents: order.amountCents,
      currency: order.currency,
      createdAt: order.createdAt,
      paidAt: order.paidAt,
      provisionedAt: order.provisionedAt,
      failedReason: order.failedReason,
      items: order.items,
      esims: order.esims,
    };
  }

  async listForUser(userId: string) {
    return this.prisma.order.findMany({
      where: { userId },
      include: { items: true, esims: { select: { id: true, iccid: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }
}
