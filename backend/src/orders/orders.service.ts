import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OrderStatus, Prisma, Provider } from '@prisma/client';
import { CatalogService } from '../catalog/catalog.service';
import { EsimcardService } from '../esimcard/esimcard.service';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../payments/stripe.service';
import { CreateOrderDto } from './dto';

// Keep provider snapshots, payment references and internal error details private.
const customerOrder = {
  id: true,
  status: true,
  provider: true,
  providerStatus: true,
  transactionId: true,
  providerOrderNo: true,
  amountCents: true,
  currency: true,
  createdAt: true,
  paidAt: true,
  provisionedAt: true,
  items: true,
  esims: { select: { id: true, iccid: true, esimStatus: true } },
} satisfies Prisma.OrderSelect;

/**
 * Order lifecycle:
 *
 *   CREATED  ─stripe payment_intent.succeeded─▶  PAID
 *   PAID     ─provider router─▶  eSIM Access order or eSIMCard purchase
 *   PAID     ─provider webhook/polling─▶  PROVISIONED  (ICCID + install data stored)
 *
 * transactionId is generated here as an internal correlation key. eSIM Access
 * also uses it as its provider idempotency key; eSIMCard has no documented
 * idempotency key and is protected by a persisted one-shot purchase claim.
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
    private readonly esimcard: EsimcardService,
    private readonly stripe: StripeService,
  ) {}

  async create(userId: string, userEmail: string, dto: CreateOrderDto) {
    // Resolve packages from catalog (slug → full plan with current price).
    const resolved = await Promise.all(
      dto.items.map(async (it) => {
        const catalogPackage = await this.catalog.getPackageBySlug(it.slug);
        if (!catalogPackage) {
          throw new BadRequestException(`Unknown slug: ${it.slug}`);
        }
        const pkg =
          catalogPackage.provider === 'esimcard'
            ? await this.esimcard.getPackageForPurchase(it.slug)
            : catalogPackage;
        return { item: it, pkg };
      }),
    );

    const providers = new Set(
      resolved.map(({ pkg }) =>
        pkg.provider === 'esimcard' ? Provider.ESIMCARD : Provider.ESIMACCESS,
      ),
    );
    if (providers.size !== 1) {
      throw new BadRequestException('Packages from different providers cannot be mixed');
    }
    const provider = [...providers][0]!;
    this.stripe.assertFulfillmentAllowed(provider);
    if (
      provider === Provider.ESIMCARD &&
      (resolved.length !== 1 || resolved[0].item.count !== 1)
    ) {
      throw new BadRequestException(
        'eSIMCard checkout supports exactly one package per order',
      );
    }

    // Compute total in USD cents.
    // CatalogService already applied our markup (PRICE_MARGIN + flat) and
    // rounded UP to a cent. `price` is encoded as USD * 10_000.
    const amountCents = resolved.reduce((sum, { item, pkg }) => {
      const unitCents = Math.round((pkg.price ?? 0) / 100);
      return sum + unitCents * item.count;
    }, 0);

    if (amountCents <= 0) throw new BadRequestException('Order total must be > 0');

    const transactionId = randomUUID();

    // Create the order + items first, then the PaymentIntent referencing it.
    const customerId = await this.stripe.getOrCreateCustomer(userEmail, userId);

    const order = await this.prisma.order.create({
      data: {
        userId,
        transactionId,
        provider,
        amountCents,
        currency: 'usd',
        status: OrderStatus.CREATED,
        items: {
          create: resolved.map(({ item, pkg }) => ({
            provider,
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
      idempotencyKey: `order:${order.id}:payment-intent:v1`,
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
      select: customerOrder,
    });
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  async listForUser(userId: string) {
    return this.prisma.order.findMany({
      where: { userId },
      select: customerOrder,
      orderBy: { createdAt: 'desc' },
    });
  }
}
