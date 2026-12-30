import 'package:easy_localization/easy_localization.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/theme.dart';
import '../../data/country_names.dart';
import '../../data/format.dart';
import '../../data/models.dart';
import '../../data/repositories.dart';
import '../../shared/rova.dart';
import '../../shared/widgets.dart';

class HomeScreen extends ConsumerStatefulWidget {
  const HomeScreen({super.key});

  @override
  ConsumerState<HomeScreen> createState() => _HomeScreenState();
}

enum _Scope { all, local, regional }

class _HomeScreenState extends ConsumerState<HomeScreen> {
  final _searchCtrl = TextEditingController();
  String _query = '';
  _Scope _scope = _Scope.all;

  static const _popularCodes = [
    'TR',
    'US',
    'GB',
    'DE',
    'FR',
    'IT',
    'ES',
    'JP',
    'AE',
    'TH',
    'GR',
    'NL',
  ];

  @override
  Widget build(BuildContext context) {
    final regions = ref.watch(regionsProvider);
    return Scaffold(
      backgroundColor: AppColors.bg,
      body: regions.when(
        loading: () => const CenteredLoader(),
        error: (e, _) => EmptyState(
          icon: Icons.cloud_off,
          title: 'errors.load_failed'.tr(),
          subtitle: e.toString(),
          action: AuroraButton(
            label: 'common.retry'.tr(),
            onPressed: () => ref.invalidate(regionsProvider),
          ),
        ),
        data: (all) => _build(all),
      ),
    );
  }

  bool alphabetical = false;
  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  static const cities = {
    'JP': 'tokyo tokio osaka kyoto',
    'IT': 'roma rome milano milan venedik venezia',
    'US': 'new york los angeles miami abd',
    'GB': 'london londra',
    'FR': 'paris nice',
    'TR': 'istanbul antalya ankara izmir',
    'DE': 'berlin munich münih',
    'AE': 'dubai abu dhabi',
    'ES': 'madrid barcelona barselona',
    'NL': 'amsterdam',
    'TH': 'bangkok phuket',
    'GR': 'atina athens'
  };
  String normalize(String s) =>
      s.replaceAll('İ', 'i').toLowerCase().replaceAll('ı', 'i');
  Widget _build(List<Region> all) {
    final lang = context.locale.languageCode;
    String name(Region r) => localizedCountryName(
        code: r.locationCode, locale: lang, fallback: r.locationName);
    void open(Region r) {
      FocusScope.of(context).unfocus();
      context.push('/country/${Uri.encodeComponent(r.locationCode)}',
          extra: name(r));
    }

    int rank(Region r) {
      final n = _popularCodes.indexOf(r.locationCode);
      return n < 0 ? 999 : n;
    }

    final filtered = all.where((r) {
      final code = r.locationCode;
      final regional = code.startsWith('!') || code.length != 2;
      if (_scope != _Scope.all && regional != (_scope == _Scope.regional)) {
        return false;
      }
      return _query.isEmpty ||
          [name(r), r.locationName, code, cities[code] ?? '']
              .any((v) => normalize(v).contains(_query));
    }).toList()
      ..sort((a, b) {
        final d = alphabetical ? 0 : rank(a).compareTo(rank(b));
        return d != 0 ? d : normalize(name(a)).compareTo(normalize(name(b)));
      });
    final featured = [
      for (final code in ['JP', 'IT'])
        ...filtered.where((r) => r.locationCode == code).take(1)
    ];
    final landing = _query.isEmpty && _scope == _Scope.all;
    const title = TextStyle(
        fontSize: 20, fontWeight: FontWeight.w800, letterSpacing: -.9);
    return SafeArea(
        bottom: false,
        child: RefreshIndicator(
            onRefresh: () async {
              for (final r in featured) {
                ref.invalidate(packagesByCountryProvider(r.locationCode));
              }
              ref.invalidate(regionsProvider);
            },
            child: CustomScrollView(
                keyboardDismissBehavior:
                    ScrollViewKeyboardDismissBehavior.onDrag,
                physics: const AlwaysScrollableScrollPhysics(),
                slivers: [
                  SliverPadding(
                      padding: const EdgeInsets.fromLTRB(22, 12, 22, 0),
                      sliver: SliverToBoxAdapter(
                          child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                            Row(children: [
                              const CustomPaint(
                                  size: Size(34, 29), painter: RovaArt(true)),
                              const SizedBox(width: 5),
                              const Text('rova',
                                  style: TextStyle(
                                      fontSize: 28,
                                      fontWeight: FontWeight.w800,
                                      letterSpacing: -1.8)),
                              const Spacer(),
                              IconButton.filledTonal(
                                  style: IconButton.styleFrom(
                                      backgroundColor: AppColors.surfaceHigh,
                                      foregroundColor: AppColors.ink),
                                  tooltip: 'orders.title'.tr(),
                                  onPressed: () =>
                                      context.push('/esims/orders'),
                                  icon: const Icon(Icons.receipt_long_outlined,
                                      size: 21))
                            ]),
                            if (landing)
                              Padding(
                                  padding: const EdgeInsets.only(
                                      top: 14, bottom: 18),
                                  child: Stack(children: [
                                    const Positioned(
                                        right: 0,
                                        top: 0,
                                        child: CustomPaint(
                                            size: Size(113, 74),
                                            painter: RovaArt(false))),
                                    FractionallySizedBox(
                                        widthFactor: .81,
                                        child: FittedBox(
                                            alignment: Alignment.centerLeft,
                                            fit: BoxFit.scaleDown,
                                            child: Text.rich(
                                                TextSpan(children: [
                                                  TextSpan(
                                                      text:
                                                          '${'rova.first'.tr()}\n${'rova.second'.tr()}'),
                                                  TextSpan(
                                                      text: 'rova.last'.tr(),
                                                      style: TextStyle(
                                                          color:
                                                              Theme.of(context)
                                                                  .colorScheme
                                                                  .primary))
                                                ]),
                                                style: const TextStyle(
                                                    fontSize: 40,
                                                    height: 1.09,
                                                    fontWeight: FontWeight.w800,
                                                    letterSpacing: -2.1))))
                                  ]))
                            else
                              const SizedBox(height: 14),
                            TextField(
                                controller: _searchCtrl,
                                onTapOutside: (_) =>
                                    FocusScope.of(context).unfocus(),
                                onChanged: (v) => setState(
                                    () => _query = normalize(v.trim())),
                                style: const TextStyle(fontSize: 14),
                                decoration: InputDecoration(
                                    hintText: 'rova.search'.tr(),
                                    hintStyle: TextStyle(
                                        color: AppColors.ink3, fontSize: 13),
                                    filled: true,
                                    fillColor: AppColors.surfaceHigh,
                                    prefixIcon:
                                        const Icon(Icons.search, size: 22),
                                    suffixIcon: Row(
                                        mainAxisSize: MainAxisSize.min,
                                        children: [
                                          if (_searchCtrl.text.isNotEmpty)
                                            IconButton(
                                                onPressed: () {
                                                  _searchCtrl.clear();
                                                  setState(() => _query = '');
                                                },
                                                icon: const Icon(Icons.close)),
                                          PopupMenuButton<_Scope>(
                                              tooltip: 'catalog.filter'.tr(),
                                              initialValue: _scope,
                                              onSelected: (v) =>
                                                  setState(() => _scope = v),
                                              icon: Icon(Icons.tune,
                                                  size: 20,
                                                  color: _scope == _Scope.all
                                                      ? AppColors.ink3
                                                      : AppColors.auroraStart),
                                              itemBuilder: (_) => [
                                                    for (final v
                                                        in _Scope.values)
                                                      PopupMenuItem(
                                                          value: v,
                                                          child: Text(
                                                              'home.scope_${v.name}'
                                                                  .tr()))
                                                  ])
                                        ]))),
                            if (landing && featured.isNotEmpty) ...[
                              const SizedBox(height: 22),
                              Text('rova.popular'.tr(), style: title),
                              const SizedBox(height: 12),
                              Row(children: [
                                for (final r in featured) ...[
                                  if (r != featured.first)
                                    const SizedBox(width: 12),
                                  Expanded(
                                      child: _RouteCard(
                                          code: r.locationCode,
                                          name: name(r),
                                          onTap: () => open(r)))
                                ]
                              ])
                            ],
                            const SizedBox(height: 12),
                            Row(children: [
                              Expanded(
                                  child: Text(
                                      (_scope != _Scope.all
                                              ? 'home.scope_${_scope.name}'
                                              : landing
                                                  ? 'rova.countries'
                                                  : 'home.results')
                                          .tr(),
                                      style: title)),
                              TextButton.icon(
                                  onPressed: () => setState(
                                      () => alphabetical = !alphabetical),
                                  icon: Icon(
                                      alphabetical
                                          ? Icons.sort_by_alpha
                                          : Icons.swap_vert,
                                      size: 17),
                                  label: Text(
                                      alphabetical ? 'A–Z' : 'rova.sort'.tr(),
                                      style: const TextStyle(fontSize: 12)))
                            ])
                          ]))),
                  if (filtered.isEmpty)
                    SliverToBoxAdapter(
                        child: EmptyState(
                            icon: Icons.search_off,
                            title: 'home.no_results'.tr())),
                  SliverPadding(
                      padding: const EdgeInsets.fromLTRB(22, 0, 22, 24),
                      sliver: SliverList.separated(
                          itemCount: filtered.length,
                          separatorBuilder: (_, __) =>
                              Divider(height: 1, color: AppColors.stroke),
                          itemBuilder: (_, i) {
                            final r = filtered[i];
                            return ListTile(
                                contentPadding: EdgeInsets.zero,
                                leading: routeFlag(r.locationCode),
                                title: Text(name(r),
                                    style: const TextStyle(
                                        fontSize: 15,
                                        fontWeight: FontWeight.w700)),
                                trailing: Icon(Icons.chevron_right,
                                    size: 19, color: AppColors.ink3),
                                onTap: () => open(r));
                          }))
                ])));
  }
}

class _RouteCard extends ConsumerWidget {
  const _RouteCard(
      {required this.name, required this.code, required this.onTap});
  final String name, code;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final plans = ref.watch(packagesByCountryProvider(code)).valueOrNull;
    final p = plans == null || plans.isEmpty
        ? null
        : plans.reduce((a, b) => a.price <= b.price ? a : b);
    return Material(
        borderRadius: BorderRadius.circular(22),
        clipBehavior: Clip.antiAlias,
        child: Ink(
            height: 170,
            decoration: BoxDecoration(
                image: DecorationImage(
                    image: AssetImage(
                        'assets/rova/${code == 'JP' ? 'japan' : 'italy'}.webp'),
                    fit: BoxFit.cover)),
            child: Ink(
                decoration: const BoxDecoration(
                    gradient: LinearGradient(
                        begin: Alignment.topCenter,
                        end: Alignment.bottomCenter,
                        colors: [Colors.transparent, Color(0xdd00112d)],
                        stops: [.42, 1])),
                child: InkWell(
                    onTap: onTap,
                    child: Padding(
                        padding: const EdgeInsets.all(14),
                        child: Column(
                            mainAxisAlignment: MainAxisAlignment.end,
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(name,
                                  style: const TextStyle(
                                      color: Colors.white,
                                      fontSize: 20,
                                      fontWeight: FontWeight.w800,
                                      letterSpacing: -.7)),
                              const SizedBox(height: 3),
                              FittedBox(
                                  fit: BoxFit.scaleDown,
                                  child: Text(
                                      p == null
                                          ? 'rova.plans'.tr()
                                          : '${p.unlimited ? 'catalog.unlimited'.tr() : p.volumeLabel} · ${formatPriceUsd(p.priceUsd)}',
                                      style: const TextStyle(
                                          color: Colors.white,
                                          fontSize: 13,
                                          fontWeight: FontWeight.w600)))
                            ]))))));
  }
}
