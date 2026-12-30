import 'dart:async';

import 'package:easy_localization/easy_localization.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/theme.dart';
import '../../data/format.dart';
import '../../data/models.dart';
import '../../data/repositories.dart';
import '../../shared/widgets.dart';

// Refresh recent purchases while the screen is open. A cancelled payment
// sheet may leave CREATED orders indefinitely, so bound automatic polling.
final orderHistoryProvider =
    FutureProvider.autoDispose<List<OrderSummary>>((ref) async {
  Timer? timer;
  var disposed = false;
  ref.onDispose(() {
    disposed = true;
    timer?.cancel();
  });
  final orders = await ref.watch(ordersRepoProvider).list();
  final cutoff = DateTime.now().subtract(const Duration(minutes: 15));
  if (!disposed &&
      orders.any((order) =>
          (order.status == OrderStatus.paid ||
              order.status == OrderStatus.created) &&
          (order.createdAt?.isAfter(cutoff) ?? false))) {
    timer = Timer(const Duration(seconds: 10), ref.invalidateSelf);
  }
  return orders;
});

class OrdersScreen extends ConsumerWidget {
  const OrdersScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final history = ref.watch(orderHistoryProvider);
    ref.listen(orderHistoryProvider, (previous, next) {
      if (next is! AsyncData<List<OrderSummary>>) return;
      final oldIds =
          previous?.valueOrNull?.expand((o) => o.esimIds).toSet() ?? <String>{};
      if (next.value
          .expand((o) => o.esimIds)
          .any((id) => !oldIds.contains(id))) {
        ref.invalidate(myEsimsProvider);
      }
    });

    void refresh() => ref.invalidate(orderHistoryProvider);
    return Scaffold(
      backgroundColor: AppColors.bg,
      appBar: AppBar(
        title: Text('orders.title'.tr()),
        actions: [
          IconButton(
            tooltip: 'orders.refresh'.tr(),
            onPressed: history.isLoading ? null : refresh,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: SafeArea(
        child: history.when(
          loading: () => const CenteredLoader(),
          error: (_, __) => EmptyState(
            icon: Icons.cloud_off,
            title: 'orders.error'.tr(),
            action:
                AuroraButton(label: 'common.retry'.tr(), onPressed: refresh),
          ),
          data: (orders) => orders.isEmpty
              ? EmptyState(
                  icon: Icons.receipt_long_outlined,
                  title: 'orders.empty'.tr(),
                  action: AuroraButton(
                    label: 'esims.browse_plans'.tr(),
                    onPressed: () => context.go('/'),
                  ),
                )
              : ListView.separated(
                  padding: const EdgeInsets.fromLTRB(20, 8, 20, 32),
                  itemCount: orders.length,
                  separatorBuilder: (_, __) => const SizedBox(height: 14),
                  itemBuilder: (_, i) => _OrderCard(order: orders[i]),
                ),
        ),
      ),
    );
  }
}

class _OrderCard extends StatelessWidget {
  const _OrderCard({required this.order});
  final OrderSummary order;

  @override
  Widget build(BuildContext context) {
    final (icon, color) = switch (order.status) {
      OrderStatus.created => (Icons.schedule, AppColors.ink2),
      OrderStatus.paid => (Icons.cloud_sync_outlined, AppColors.primary),
      OrderStatus.provisioned => (
          Icons.check_circle_outline,
          AppColors.success
        ),
      OrderStatus.failed => (Icons.error_outline, AppColors.danger),
      OrderStatus.refunded => (Icons.undo, AppColors.auroraEnd),
      OrderStatus.unknown => (Icons.help_outline, AppColors.ink2),
    };
    final single = order.esimIds.length == 1;
    final canOpen =
        order.status == OrderStatus.provisioned && order.esimIds.isNotEmpty;
    final date = order.createdAt;
    return SoftCard(
      onTap: canOpen
          ? () =>
              context.go(single ? '/esims/${order.esimIds.first}' : '/esims')
          : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            Icon(icon, size: 18, color: color),
            const SizedBox(width: 8),
            Expanded(
                child: Text('orders.${order.status.name}'.tr(),
                    style: TextStyle(
                        color: AppColors.ink, fontWeight: FontWeight.w600))),
            const SizedBox(width: 8),
            Text(formatPriceUsd(order.amountCents / 100),
                style: TextStyle(
                    color: AppColors.ink,
                    fontWeight: FontWeight.w800,
                    fontSize: 18)),
          ]),
          const SizedBox(height: 12),
          Text(
              order.packageNames.isEmpty
                  ? 'orders.plan'.tr()
                  : order.packageNames.join(' · '),
              style: TextStyle(
                  color: AppColors.ink,
                  fontSize: 16,
                  fontWeight: FontWeight.w700)),
          const SizedBox(height: 6),
          Text(
              [
                if (date != null)
                  DateFormat.yMMMd(context.locale.languageCode)
                      .add_Hm()
                      .format(date),
                '#${order.id.split('-').first}',
              ].join('   ·   '),
              style: TextStyle(color: AppColors.ink2, fontSize: 12)),
          if (canOpen) ...[
            Divider(height: 26, color: AppColors.stroke),
            Row(children: [
              Expanded(
                  child: Text((single ? 'orders.open' : 'orders.open_all').tr(),
                      style: TextStyle(
                          color: AppColors.ink, fontWeight: FontWeight.w600))),
              Icon(Icons.arrow_forward, size: 18, color: AppColors.ink2),
            ]),
          ],
        ],
      ),
    );
  }
}
