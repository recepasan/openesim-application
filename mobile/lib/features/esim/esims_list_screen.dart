import 'package:easy_localization/easy_localization.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/theme.dart';
import '../../data/models.dart';
import '../../data/repositories.dart';
import '../../shared/widgets.dart';

class EsimsListScreen extends ConsumerWidget {
  const EsimsListScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final esimsAsync = ref.watch(myEsimsProvider);
    return Scaffold(
      backgroundColor: AppColors.bg,
      body: SafeArea(
        child: Column(
          children: [
            Padding(
                padding: const EdgeInsets.fromLTRB(22, 18, 16, 20),
                child: Row(children: [
                  Expanded(
                      child: Text('esims.title'.tr(),
                          style: const TextStyle(
                              fontSize: 28,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -1.4))),
                  IconButton(
                      onPressed: () => context.push('/esims/orders'),
                      tooltip: 'orders.title'.tr(),
                      icon: const Icon(Icons.receipt_long_outlined)),
                  IconButton.filledTonal(
                      onPressed: () => context.go('/'),
                      tooltip: 'esims.browse_plans'.tr(),
                      style: IconButton.styleFrom(
                          backgroundColor: AppColors.surfaceHigh,
                          foregroundColor: AppColors.ink),
                      icon: const Icon(Icons.add))
                ])),
            Expanded(
              child: esimsAsync.when(
                loading: () => const CenteredLoader(),
                error: (e, _) => EmptyState(
                  icon: Icons.cloud_off,
                  title: 'errors.load_failed'.tr(),
                  subtitle: e.toString(),
                  action: AuroraButton(
                    label: 'common.retry'.tr(),
                    onPressed: () => ref.invalidate(myEsimsProvider),
                  ),
                ),
                data: (list) => list.isEmpty
                    ? EmptyState(
                        icon: Icons.sim_card_outlined,
                        title: 'esims.empty'.tr(),
                        subtitle: 'esims.empty_subtitle'.tr(),
                        action: AuroraButton(
                          label: 'esims.browse_plans'.tr(),
                          icon: Icons.arrow_forward,
                          onPressed: () => context.go('/'),
                        ),
                      )
                    : RefreshIndicator(
                        onRefresh: () async => ref.invalidate(myEsimsProvider),
                        color: AppColors.auroraEnd,
                        backgroundColor: AppColors.surface,
                        child: ListView.separated(
                          physics: const AlwaysScrollableScrollPhysics(),
                          padding: const EdgeInsets.fromLTRB(20, 4, 20, 24),
                          itemCount: list.length,
                          separatorBuilder: (_, __) =>
                              const SizedBox(height: 14),
                          itemBuilder: (_, i) => _EsimCard(esim: list[i]),
                        ),
                      ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _EsimCard extends StatelessWidget {
  const _EsimCard({required this.esim});
  final Esim esim;

  ({Color color, String label, IconData icon}) _statusMeta() {
    switch (esim.esimStatus) {
      case 'IN_USE':
        return (
          color: AppColors.success,
          label: 'esim.status.in_use'.tr(),
          icon: Icons.bolt
        );
      case 'USED_UP':
        return (
          color: AppColors.warning,
          label: 'esim.status.used_up'.tr(),
          icon: Icons.error_outline
        );
      case 'USED_EXPIRED':
        return (
          color: AppColors.warning,
          label: 'esim.status.used_expired'.tr(),
          icon: Icons.history
        );
      case 'UNUSED_EXPIRED':
        return (
          color: AppColors.warning,
          label: 'esim.status.unused_expired'.tr(),
          icon: Icons.history
        );
      case 'CANCEL':
      case 'REVOKED':
        return (
          color: AppColors.danger,
          label: 'esim.status.revoked'.tr(),
          icon: Icons.cancel_outlined
        );
      case 'SUSPENDED':
        return (
          color: AppColors.ink3,
          label: 'esim.status.suspended'.tr(),
          icon: Icons.pause_circle_outline
        );
      default:
        return (
          color: AppColors.auroraEnd,
          label: 'esim.status.ready'.tr(),
          icon: Icons.qr_code_2
        );
    }
  }

  String amount(BigInt bytes) {
    final mb = bytes.toDouble() / 1048576;
    final gb = mb >= 1024;
    final value = gb ? mb / 1024 : mb;
    return '${value.toStringAsFixed(gb ? 2 : 1).replaceFirst(RegExp(r'\.?0+$'), '')} ${gb ? 'GB' : 'MB'}';
  }

  @override
  Widget build(BuildContext context) {
    final meta = _statusMeta();
    final total = esim.totalVolume;
    final days = esim.daysLeft;
    final left = total > BigInt.zero
        ? (esim.remainVolume ?? (total - esim.orderUsage))
            .toInt()
            .clamp(0, total.toInt())
        : null;
    final topUp = esim.provider != 'ESIMCARD' &&
        ['IN_USE', 'USED_UP'].contains(esim.esimStatus);
    final path = '/esims/${esim.id}';
    void open() => context.push(path);
    final id = esim.iccid;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Material(
          borderRadius: BorderRadius.circular(24),
          clipBehavior: Clip.antiAlias,
          child: Ink(
              decoration: const BoxDecoration(
                  gradient: LinearGradient(
                      begin: Alignment.topLeft,
                      end: Alignment.bottomRight,
                      colors: [
                    Color(0xff101e58),
                    Color(0xff143896),
                    Color(0xff285eff)
                  ])),
              child: InkWell(
                  onTap: open,
                  child: CustomPaint(
                      painter: const _Waves(),
                      child: DefaultTextStyle(
                          style: const TextStyle(
                              fontFamily: 'Jakarta',
                              color: Colors.white,
                              fontSize: 13,
                              fontWeight: FontWeight.w600),
                          child: Padding(
                              padding: const EdgeInsets.all(21),
                              child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Row(children: [
                                      const Icon(Icons.sim_card_outlined,
                                          color: Colors.white, size: 28),
                                      const SizedBox(width: 8),
                                      Expanded(
                                          flex: 3,
                                          child: FittedBox(
                                              alignment: Alignment.centerLeft,
                                              fit: BoxFit.scaleDown,
                                              child: Text(
                                                  'esims.iccid_short'.tr(args: [
                                                    id.length > 8
                                                        ? id.substring(
                                                            id.length - 8)
                                                        : id
                                                  ]),
                                                  style: const TextStyle(
                                                      fontWeight:
                                                          FontWeight.w800,
                                                      fontSize: 15)))),
                                      const SizedBox(width: 6),
                                      Flexible(
                                          flex: 2,
                                          fit: FlexFit.tight,
                                          child: Align(
                                              alignment: Alignment.centerRight,
                                              child: Container(
                                                  padding: const EdgeInsets
                                                      .symmetric(
                                                      horizontal: 9,
                                                      vertical: 6),
                                                  decoration: BoxDecoration(
                                                      color: const Color(
                                                          0x88132050),
                                                      borderRadius:
                                                          BorderRadius.circular(
                                                              16)),
                                                  child: Row(
                                                      mainAxisSize:
                                                          MainAxisSize.min,
                                                      children: [
                                                        Icon(meta.icon,
                                                            color: esim.esimStatus ==
                                                                    'IN_USE'
                                                                ? Colors
                                                                    .greenAccent
                                                                : Colors.white,
                                                            size: 14),
                                                        const SizedBox(
                                                            width: 4),
                                                        Flexible(
                                                            child: Text(
                                                                meta.label,
                                                                style:
                                                                    const TextStyle(
                                                                        fontSize:
                                                                            11)))
                                                      ])))),
                                    ]),
                                    const SizedBox(height: 26),
                                    Text((left == null
                                            ? 'esim.used'
                                            : 'rova.left')
                                        .tr()),
                                    FittedBox(
                                        fit: BoxFit.scaleDown,
                                        child: Text.rich(TextSpan(children: [
                                          TextSpan(
                                              text: amount(left == null
                                                  ? esim.orderUsage
                                                  : BigInt.from(left)),
                                              style: const TextStyle(
                                                  fontSize: 37,
                                                  fontWeight: FontWeight.w800,
                                                  letterSpacing: -1.4)),
                                          if (left != null)
                                            TextSpan(
                                                text: '  / ${amount(total)}',
                                                style: const TextStyle(
                                                    fontSize: 15))
                                        ]))),
                                    const SizedBox(height: 14),
                                    if (left != null)
                                      LinearProgressIndicator(
                                          value: left / total.toDouble(),
                                          minHeight: 8,
                                          color: Colors.white,
                                          backgroundColor: Colors.white24,
                                          borderRadius:
                                              BorderRadius.circular(8)),
                                    const SizedBox(height: 18),
                                    Row(children: [
                                      if (days != null && days >= 0) ...[
                                        const Icon(
                                            Icons.calendar_today_outlined,
                                            color: Colors.white,
                                            size: 15),
                                        const SizedBox(width: 7),
                                        Expanded(
                                            child: Text('esim.days_left'
                                                .tr(args: ['$days'])))
                                      ] else
                                        const Spacer(),
                                      Text(esim.provider,
                                          style: const TextStyle(fontSize: 11))
                                    ])
                                  ]))))))),
      const SizedBox(height: 18),
      Row(children: [
        if (topUp) ...[
          Expanded(
              child: FilledButton.icon(
                  onPressed: () => context.push('$path/topup'),
                  style: FilledButton.styleFrom(
                      backgroundColor: AppColors.auroraStart,
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(horizontal: 8)),
                  icon: const Icon(Icons.add_circle_outline, size: 18),
                  label: Text('rova.extra'.tr()))),
          const SizedBox(width: 12)
        ],
        Expanded(
            child: FilledButton.icon(
                onPressed: open,
                style: FilledButton.styleFrom(
                    backgroundColor: Theme.of(context)
                        .colorScheme
                        .primary
                        .withValues(alpha: .09),
                    foregroundColor: Theme.of(context).colorScheme.primary,
                    padding: const EdgeInsets.symmetric(horizontal: 8)),
                icon: const Icon(Icons.qr_code, size: 20),
                label: Text('rova.install'.tr())))
      ]),
      const SizedBox(height: 10),
      ListTile(
          onTap: open,
          contentPadding: EdgeInsets.zero,
          title: Text('esim.data_usage'.tr(),
              style: const TextStyle(fontWeight: FontWeight.w800)),
          subtitle: Text('${amount(esim.orderUsage)} ${'esims.used'.tr()}'),
          trailing: const Icon(Icons.chevron_right)),
      const Divider()
    ]);
  }
}

class _Waves extends CustomPainter {
  const _Waves();
  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 330, size.height / 224);
    final ink = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = .65
      ..color = Colors.white24;
    for (double i = 0; i < 36; i++) {
      canvas.drawPath(
          Path()
            ..moveTo(124 + i * 6, -40)
            ..cubicTo(
                335 + i * 2, 46, 190 - i * 3, 165 - i * 2, 400, 176 - i * 5),
          ink);
      if (i < 13) {
        canvas.drawPath(
            Path()
              ..moveTo(-10, 155 + i * 6)
              ..cubicTo(99, 270 + i * 5, 217, 156 + i * 4, 356, 164 + i * 5),
            ink);
      }
    }
  }

  @override
  bool shouldRepaint(_Waves old) => false;
}
