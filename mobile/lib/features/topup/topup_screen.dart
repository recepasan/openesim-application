import 'package:easy_localization/easy_localization.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_stripe/flutter_stripe.dart' as stripe;
import 'package:go_router/go_router.dart';

import '../../app/theme.dart';
import '../../data/format.dart';
import '../../data/models.dart';
import '../../data/repositories.dart';
import '../../shared/widgets.dart';
import '../checkout/stripe_service.dart';

class TopUpScreen extends ConsumerStatefulWidget {
  const TopUpScreen({super.key, required this.esimId});
  final String esimId;

  @override
  ConsumerState<TopUpScreen> createState() => _TopUpScreenState();
}

class _TopUpScreenState extends ConsumerState<TopUpScreen> {
  String? _busySlug;

  Future<void> _buy(PackageItem pkg) async {
    if (_busySlug != null) return;
    setState(() => _busySlug = pkg.slug);
    try {
      final created =
          await ref.read(esimsRepoProvider).orderTopUp(widget.esimId, pkg.slug);
      if (!mounted) return;
      try {
        await ref.read(stripePaymentServiceProvider).present(order: created);
      } on stripe.StripeException catch (e) {
        if (e.error.code != stripe.FailureCode.Canceled) rethrow;
        return;
      }

      if (!mounted) return;
      final provisioned = await _waitForTopUp(created.orderId);
      if (!mounted) return;
      ref.invalidate(myEsimsProvider);
      ref.invalidate(esimByIdProvider(widget.esimId));
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            provisioned ? 'topup.success'.tr() : 'topup.success_pending'.tr(),
          ),
        ),
      );
      context.go('/esims/${widget.esimId}');
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text('topup.failed'.tr())));
    } finally {
      if (mounted) setState(() => _busySlug = null);
    }
  }

  Future<bool> _waitForTopUp(String topUpId) async {
    final repository = ref.read(esimsRepoProvider);
    final deadline = DateTime.now().add(const Duration(seconds: 90));
    while (mounted && DateTime.now().isBefore(deadline)) {
      try {
        final status = await repository.topUpStatus(widget.esimId, topUpId);
        if (status.status == 'PROVISIONED') return true;
        if (status.status == 'FAILED' || status.status == 'REFUNDED') {
          throw StateError('Top-up provisioning failed');
        }
      } on StateError {
        rethrow;
      } catch (_) {
        // A temporary status request failure must not turn a successful
        // payment into a false failure. Keep polling until the deadline.
      }
      await Future<void>.delayed(const Duration(seconds: 3));
    }
    return false;
  }

  @override
  Widget build(BuildContext context) {
    final topups = ref.watch(esimTopUpsProvider(widget.esimId));
    return Scaffold(
      backgroundColor: AppColors.bg,
      appBar: AppBar(
        leading: IconButton(
          icon: const Icon(Icons.arrow_back_ios_new, size: 18),
          onPressed: () => context.pop(),
        ),
        title: Text('topup.title'.tr()),
      ),
      body: topups.when(
        loading: () => const CenteredLoader(),
        error: (_, __) => EmptyState(
          icon: Icons.cloud_off,
          title: 'errors.load_failed'.tr(),
          action: AuroraButton(
            label: 'common.retry'.tr(),
            onPressed: () => ref.invalidate(esimTopUpsProvider(widget.esimId)),
          ),
        ),
        data: (list) => list.isEmpty
            ? EmptyState(
                icon: Icons.inbox_outlined,
                title: 'topup.no_plans'.tr(),
              )
            : Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(20, 4, 20, 12),
                    child: Container(
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(
                        gradient: AppGradients.auroraSoft,
                        borderRadius: BorderRadius.circular(AppRadii.md),
                        border: Border.all(color: AppColors.stroke),
                      ),
                      child: Row(
                        children: [
                          const Icon(
                            Icons.info_outline,
                            color: AppColors.auroraEnd,
                            size: 18,
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Text(
                              'topup.hint'.tr(),
                              style: TextStyle(
                                color: AppColors.ink2,
                                fontSize: 12,
                                height: 1.4,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  Expanded(
                    child: ListView.separated(
                      padding: const EdgeInsets.fromLTRB(20, 4, 20, 32),
                      itemCount: list.length,
                      separatorBuilder: (_, __) => const SizedBox(height: 12),
                      itemBuilder: (_, i) => _row(list[i]),
                    ),
                  ),
                ],
              ),
      ),
    );
  }

  Widget _row(PackageItem p) {
    final busy = _busySlug == p.slug;
    final disabled = _busySlug != null;
    return SoftCard(
      onTap: disabled ? null : () => _buy(p),
      padding: const EdgeInsets.all(16),
      child: Row(
        children: [
          Container(
            width: 44,
            height: 44,
            decoration: BoxDecoration(
              gradient: AppGradients.auroraSoft,
              borderRadius: BorderRadius.circular(AppRadii.sm),
              border: Border.all(color: AppColors.stroke),
            ),
            alignment: Alignment.center,
            child: const Icon(
              Icons.refresh,
              color: AppColors.auroraEnd,
              size: 20,
            ),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  p.volumeLabel,
                  style: TextStyle(
                    color: AppColors.ink,
                    fontWeight: FontWeight.w800,
                    fontSize: 18,
                    letterSpacing: 0,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  formatDuration(
                    p.duration,
                    p.durationUnit,
                    context.locale.languageCode,
                  ),
                  style: TextStyle(
                    color: AppColors.ink2,
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          if (busy)
            const SizedBox(
              width: 26,
              height: 26,
              child: CircularProgressIndicator(strokeWidth: 2.4),
            )
          else
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                gradient: AppGradients.aurora,
                borderRadius: BorderRadius.circular(AppRadii.sm),
                boxShadow: [
                  BoxShadow(
                    color: AppColors.auroraStart.withValues(alpha: 0.30),
                    blurRadius: 14,
                    spreadRadius: -2,
                    offset: const Offset(0, 4),
                  ),
                ],
              ),
              child: Text(
                formatPriceUsd(p.priceUsd),
                style: const TextStyle(
                  color: Colors.white,
                  fontWeight: FontWeight.w800,
                  fontSize: 16,
                ),
              ),
            ),
        ],
      ),
    );
  }
}
