import 'dart:async';

import 'package:easy_localization/easy_localization.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_stripe/flutter_stripe.dart' as stripe;
import 'package:go_router/go_router.dart';

import '../../app/theme.dart';
import '../../data/models.dart';
import '../../data/repositories.dart';
import '../../shared/widgets.dart';
import 'stripe_service.dart';

/// Full checkout for a single package:
///   1) Backend creates an Order + PaymentIntent.
///   2) Stripe Payment Sheet handles the UX. On success the future resolves.
///   3) We poll /orders/:id for up to 90s waiting for status=PROVISIONED.
///      When it lands, we route the user to the eSIM detail screen.
///   4) If the user cancels Stripe, we surface a soft error and stay put.
class CheckoutScreen extends ConsumerStatefulWidget {
  const CheckoutScreen({super.key, required this.slug});
  final String slug;

  @override
  ConsumerState<CheckoutScreen> createState() => _CheckoutScreenState();
}

enum _Phase { paying, waiting, ready, failed, cancelled }

class _CheckoutScreenState extends ConsumerState<CheckoutScreen> {
  _Phase _phase = _Phase.paying;
  String? _errorDetail;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _run());
  }

  Future<void> _run() async {
    if (!mounted) return;
    final orders = ref.read(ordersRepoProvider);
    OrderCreatedResponse created;
    try {
      created = await orders.create(slug: widget.slug);
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _phase = _Phase.failed;
        _errorDetail = 'checkout.create_failed'.tr();
      });
      return;
    }
    if (!mounted) return;
    try {
      await ref.read(stripePaymentServiceProvider).present(order: created);
    } on stripe.StripeException catch (e) {
      if (!mounted) return;
      if (e.error.code == stripe.FailureCode.Canceled) {
        setState(() => _phase = _Phase.cancelled);
        return;
      }
      setState(() {
        _phase = _Phase.failed;
        _errorDetail = e.error.message;
      });
      return;
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _phase = _Phase.failed;
        _errorDetail = 'checkout.payment_failed'.tr();
      });
      return;
    }

    if (!mounted) return;
    setState(() => _phase = _Phase.waiting);
    await _pollUntilReady(created.orderId);
  }

  Future<void> _pollUntilReady(String orderId) async {
    if (!mounted) return;
    final orders = ref.read(ordersRepoProvider);
    final deadline = DateTime.now().add(const Duration(seconds: 90));
    while (mounted && DateTime.now().isBefore(deadline)) {
      OrderSummary? order;
      try {
        order = await orders.status(orderId);
      } catch (_) {
        // Transient network failures do not establish a payment outcome.
      }
      if (!mounted) return;
      if (order?.status == OrderStatus.provisioned &&
          order!.esimIds.isNotEmpty) {
        ref.invalidate(myEsimsProvider);
        context.go('/esims/${order.esimIds.first}');
        return;
      }
      if (order?.status == OrderStatus.failed ||
          order?.status == OrderStatus.refunded) {
        setState(() {
          _phase = _Phase.failed;
          _errorDetail = order?.status == OrderStatus.refunded
              ? 'checkout.refunded'.tr()
              : 'checkout.provision_failed'.tr();
        });
        return;
      }
      await Future<void>.delayed(const Duration(seconds: 3));
    }
    if (!mounted) return;
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(SnackBar(content: Text('checkout.still_processing'.tr())));
    ref.invalidate(myEsimsProvider);
    context.go('/esims/orders');
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.bg,
      appBar: AppBar(title: Text('checkout.title'.tr())),
      body: Stack(
        children: [
          const Positioned.fill(
            child: DecoratedBox(
              decoration: BoxDecoration(gradient: AppGradients.heroGlow),
            ),
          ),
          const Positioned.fill(child: SignalLineBackground()),
          SafeArea(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(24, 24, 24, 24),
              child: switch (_phase) {
                _Phase.paying => _PhaseView(
                    icon: Icons.payments_outlined,
                    accent: AppColors.auroraEnd,
                    title: 'checkout.paying'.tr(),
                    subtitle: 'checkout.paying_hint'.tr(),
                    busy: true,
                  ),
                _Phase.waiting => _PhaseView(
                    icon: Icons.cloud_sync_outlined,
                    accent: AppColors.auroraEnd,
                    title: 'checkout.waiting'.tr(),
                    subtitle: 'checkout.waiting_hint'.tr(),
                    busy: true,
                  ),
                _Phase.ready => _PhaseView(
                    icon: Icons.check_circle_outline,
                    accent: AppColors.success,
                    title: 'checkout.ready'.tr(),
                    subtitle: '',
                  ),
                _Phase.failed => _FailedView(detail: _errorDetail),
                _Phase.cancelled => _CancelledView(),
              },
            ),
          ),
        ],
      ),
    );
  }
}

class _PhaseView extends StatelessWidget {
  const _PhaseView({
    required this.icon,
    required this.accent,
    required this.title,
    required this.subtitle,
    this.busy = false,
  });

  final IconData icon;
  final Color accent;
  final String title;
  final String subtitle;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 120,
            height: 120,
            decoration: BoxDecoration(
              gradient: AppGradients.auroraSoft,
              shape: BoxShape.circle,
              border: Border.all(color: AppColors.stroke),
              boxShadow: [
                BoxShadow(
                  color: accent.withValues(alpha: 0.32),
                  blurRadius: 40,
                  spreadRadius: -8,
                ),
              ],
            ),
            alignment: Alignment.center,
            child: Icon(icon, size: 52, color: accent),
          ),
          const SizedBox(height: 28),
          Text(
            title,
            textAlign: TextAlign.center,
            style: TextStyle(
              color: AppColors.ink,
              fontWeight: FontWeight.w800,
              fontSize: 24,
              letterSpacing: 0,
              height: 1.2,
            ),
          ),
          if (subtitle.isNotEmpty) ...[
            const SizedBox(height: 10),
            Text(
              subtitle,
              textAlign: TextAlign.center,
              style: TextStyle(
                color: AppColors.ink2,
                fontSize: 14,
                height: 1.5,
              ),
            ),
          ],
          if (busy) ...[
            const SizedBox(height: 28),
            const SizedBox(
              width: 32,
              height: 32,
              child: CircularProgressIndicator(strokeWidth: 2.5),
            ),
          ],
        ],
      ),
    );
  }
}

class _FailedView extends StatelessWidget {
  const _FailedView({this.detail});
  final String? detail;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 96,
            height: 96,
            decoration: BoxDecoration(
              color: AppColors.danger.withValues(alpha: 0.14),
              shape: BoxShape.circle,
              border: Border.all(
                color: AppColors.danger.withValues(alpha: 0.3),
              ),
            ),
            child: const Icon(
              Icons.error_outline,
              color: AppColors.danger,
              size: 44,
            ),
          ),
          const SizedBox(height: 24),
          Text(
            'checkout.failed'.tr(),
            style: TextStyle(
              color: AppColors.ink,
              fontWeight: FontWeight.w800,
              fontSize: 22,
              letterSpacing: 0,
            ),
          ),
          if (detail != null) ...[
            const SizedBox(height: 10),
            Text(
              detail!,
              textAlign: TextAlign.center,
              style: TextStyle(
                color: AppColors.ink2,
                fontSize: 13,
                height: 1.5,
              ),
            ),
          ],
          const SizedBox(height: 28),
          AuroraButton(
            label: 'common.back_to_home'.tr(),
            onPressed: () => context.go('/'),
          ),
        ],
      ),
    );
  }
}

class _CancelledView extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 96,
            height: 96,
            decoration: BoxDecoration(
              color: AppColors.ink3.withValues(alpha: 0.14),
              shape: BoxShape.circle,
              border: Border.all(color: AppColors.stroke),
            ),
            child: Icon(Icons.cancel_outlined, color: AppColors.ink2, size: 44),
          ),
          const SizedBox(height: 24),
          Text(
            'checkout.cancelled'.tr(),
            style: TextStyle(
              color: AppColors.ink,
              fontWeight: FontWeight.w800,
              fontSize: 22,
              letterSpacing: 0,
            ),
          ),
          const SizedBox(height: 28),
          AuroraButton(
            label: 'common.back'.tr(),
            onPressed: () => Navigator.of(context).pop(),
          ),
        ],
      ),
    );
  }
}
