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

/// Sort options for the plan list. Each option has a sensible default
/// direction baked in (you want cheapest first, but most data first).
enum _SortBy { priceAsc, volumeDesc, durationDesc }

class _PlanEntry {
  const _PlanEntry.single(this.package) : variants = null;
  const _PlanEntry.unlimited(this.variants) : package = null;

  final PackageItem? package;
  final List<PackageItem>? variants;

  bool get isUnlimitedGroup => variants != null;
}

class CountryScreen extends ConsumerStatefulWidget {
  const CountryScreen({super.key, required this.code, this.name});
  final String code;
  final String? name;

  @override
  ConsumerState<CountryScreen> createState() => _CountryScreenState();
}

class _CountryScreenState extends ConsumerState<CountryScreen> {
  _SortBy _sortBy = _SortBy.priceAsc;
  // null = "all", any value = exact-match against the package field.
  int? _filterDuration;
  int? _filterVolumeBytes;

  String? _selectedSlug;
  void _open(PackageItem pkg) =>
      context.push('/package/${Uri.encodeComponent(pkg.slug)}');

  Future<void> _estimate(List<PackageItem> plans) async {
    int days = 7, level = 1;
    final choice = await showModalBottomSheet<PackageItem>(
        context: context,
        useRootNavigator: true,
        isScrollControlled: true,
        showDragHandle: true,
        builder: (sheet) => StatefulBuilder(builder: (ctx, update) {
              // Approximate daily consumption in GB for the three usage profiles.
              final gb = (days * const [.12, .6, 1.4][level] * 10).ceil() / 10;
              final matches = plans
                  .where((p) =>
                      p.durationUnit.toUpperCase() == 'DAY' &&
                      p.duration >= days &&
                      (p.unlimited || p.volumeBytes >= gb * 1073741824))
                  .toList()
                ..sort((a, b) => a.price.compareTo(b.price));
              final best = matches.firstOrNull;
              return SafeArea(
                  child: SingleChildScrollView(
                      padding: const EdgeInsets.fromLTRB(22, 0, 22, 24),
                      child: Column(
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Text('rova.estimate'.tr(),
                                style: const TextStyle(
                                    fontWeight: FontWeight.w800, fontSize: 22)),
                            const SizedBox(height: 18),
                            Text(
                                "${'rova.trip'.tr()} · ${formatDuration(days, 'DAY', ctx.locale.languageCode)}"),
                            Slider(
                                min: 1,
                                max: 30,
                                divisions: 29,
                                value: days.toDouble(),
                                onChanged: (v) =>
                                    update(() => days = v.round())),
                            for (final (i, key)
                                in ['light', 'daily', 'heavy'].indexed)
                              ListTile(
                                  contentPadding: EdgeInsets.zero,
                                  leading: Icon(i == level
                                      ? Icons.check_circle
                                      : Icons.circle_outlined),
                                  selected: i == level,
                                  title: Text('rova.$key'.tr()),
                                  onTap: () => update(() => level = i)),
                            const SizedBox(height: 12),
                            Text('rova.usage'.tr(args: [gb.toStringAsFixed(1)]),
                                style: const TextStyle(
                                    fontWeight: FontWeight.w800)),
                            const SizedBox(height: 12),
                            if (best == null)
                              Text('rova.none'.tr())
                            else
                              FilledButton(
                                  onPressed: () => Navigator.pop(sheet, best),
                                  child: Text(
                                      '${_quota(best)} · ${formatDuration(best.duration, best.durationUnit, ctx.locale.languageCode)} · ${formatPriceUsd(best.priceUsd)} →'))
                          ])));
            }));
    if (mounted && choice != null) _open(choice);
  }

  bool _matchesFilters(PackageItem p) {
    if (_filterDuration != null && p.duration != _filterDuration) return false;
    if (_filterVolumeBytes != null) {
      // `-1` is the sentinel for the "unlimited" chip; any other value is an
      // exact byte match against the package's volume.
      if (_filterVolumeBytes == -1) {
        if (!p.unlimited) return false;
      } else if (p.volumeBytes != _filterVolumeBytes) {
        return false;
      }
    }
    return true;
  }

  void _clearFilters() {
    setState(() {
      _filterDuration = null;
      _filterVolumeBytes = null;
    });
  }

  List<PackageItem> _processed(List<PackageItem> input) {
    final out = input.where(_matchesFilters).toList();
    switch (_sortBy) {
      case _SortBy.priceAsc:
        out.sort((a, b) => a.price.compareTo(b.price));
      case _SortBy.volumeDesc:
        // volumeSortKey maps unlimited (`-1`) → huge so it lands at the top.
        out.sort((a, b) => b.volumeSortKey.compareTo(a.volumeSortKey));
      case _SortBy.durationDesc:
        out.sort((a, b) => b.duration.compareTo(a.duration));
    }
    return out;
  }

  List<_PlanEntry> _groupUnlimitedVariants(List<PackageItem> packages) {
    final entries = <_PlanEntry>[];
    var addedStandard = false;
    var addedPlus = false;

    for (final package in packages) {
      final groupable = package.provider == 'esimcard' && package.unlimited;
      if (!groupable) {
        entries.add(_PlanEntry.single(package));
        continue;
      }

      final alreadyAdded = package.isPlus ? addedPlus : addedStandard;
      if (alreadyAdded) continue;

      final variants = packages
          .where((candidate) =>
              candidate.provider == 'esimcard' &&
              candidate.unlimited &&
              candidate.isPlus == package.isPlus)
          .toList()
        ..sort((a, b) {
          final durationOrder = a.duration.compareTo(b.duration);
          return durationOrder != 0
              ? durationOrder
              : a.price.compareTo(b.price);
        });
      entries.add(_PlanEntry.unlimited(variants));
      if (package.isPlus) {
        addedPlus = true;
      } else {
        addedStandard = true;
      }
    }

    return entries;
  }

  /// Distinct durations present in the result set, ordered ascending.
  /// Returns null when there's nothing meaningful to filter on (≤ 1 value).
  List<int>? _distinctDurations(List<PackageItem> input) {
    final set = <int>{for (final p in input) p.duration};
    if (set.length < 2) return null;
    return set.toList()..sort();
  }

  /// Distinct data volumes from the result set, ordered as the filter chips
  /// should render them: byte buckets ascending, then `-1` (Unlimited) last
  /// when any unlimited rows exist. The `-1` sentinel is intercepted by
  /// [_matchesFilters].
  List<int>? _distinctVolumes(List<PackageItem> input) {
    final bytes = <int>{
      for (final p in input)
        if (!p.unlimited && p.volumeBytes > 0) p.volumeBytes,
    };
    final hasUnlimited = input.any((p) => p.unlimited);
    if (bytes.length < 2 && !hasUnlimited) return null;
    final sorted = bytes.toList()..sort();
    if (hasUnlimited) sorted.add(-1);
    return sorted;
  }

  int get _activeFilterCount {
    var n = 0;
    if (_filterDuration != null) n++;
    if (_filterVolumeBytes != null) n++;
    return n;
  }

  String _sortLabel(_SortBy s) {
    switch (s) {
      case _SortBy.priceAsc:
        return 'catalog.sort_price'.tr();
      case _SortBy.volumeDesc:
        return 'catalog.sort_data'.tr();
      case _SortBy.durationDesc:
        return 'catalog.sort_duration'.tr();
    }
  }

  Future<void> _openFilterSheet(List<PackageItem> all) async {
    final durations = _distinctDurations(all);
    final volumes = _distinctVolumes(all);
    if (durations == null && volumes == null) return;

    final unit = all.isNotEmpty ? all.first.durationUnit : 'DAY';
    await showModalBottomSheet<void>(
      context: context,
      backgroundColor: AppColors.surface,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl)),
      ),
      builder: (sheetCtx) => SafeArea(
        top: false,
        child: _FilterSheetBody(
          durations: durations,
          volumes: volumes,
          initialDuration: _filterDuration,
          initialVolume: _filterVolumeBytes,
          durationUnit: unit,
          onChange: (d, v) {
            setState(() {
              _filterDuration = d;
              _filterVolumeBytes = v;
            });
          },
          onClear: _clearFilters,
        ),
      ),
    );
  }

  Future<void> _openSortSheet() async {
    await showModalBottomSheet<void>(
      context: context,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl)),
      ),
      builder: (sheetCtx) => _SortSheet(
        current: _sortBy,
        onSelect: (s) {
          setState(() => _sortBy = s);
          Navigator.pop(sheetCtx);
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final packages = ref.watch(packagesByCountryProvider(widget.code));

    return packages.when(
        loading: () => Scaffold(appBar: AppBar(), body: const CenteredLoader()),
        error: (e, _) => Scaffold(
            appBar: AppBar(),
            body: EmptyState(
                icon: Icons.cloud_off,
                title: 'errors.load_failed'.tr(),
                subtitle: e.toString(),
                action: AuroraButton(
                    label: 'common.retry'.tr(),
                    onPressed: () => ref
                        .invalidate(packagesByCountryProvider(widget.code))))),
        data: _body);
  }

  Widget _body(List<PackageItem> list) {
    final entries = _groupUnlimitedVariants(_processed(list));
    final regular = entries.map((e) => e.package).whereType<PackageItem>();
    final selected =
        regular.where((p) => p.slug == _selectedSlug).firstOrNull ??
            regular.firstOrNull;
    final name = localizedCountryName(
        code: widget.code,
        locale: context.locale.languageCode,
        fallback: widget.name ?? widget.code);
    final art = const {'JP': 'fuji', 'IT': 'italy'}[widget.code];
    return Scaffold(
        bottomNavigationBar: selected == null
            ? null
            : SafeArea(
                top: false,
                child: Container(
                    padding: const EdgeInsets.fromLTRB(20, 12, 20, 12),
                    decoration: BoxDecoration(
                        border:
                            Border(top: BorderSide(color: AppColors.stroke))),
                    child: FilledButton(
                        style: FilledButton.styleFrom(
                            backgroundColor: AppColors.auroraStart,
                            foregroundColor: Colors.white,
                            minimumSize: const Size.fromHeight(54),
                            shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(16))),
                        onPressed: () => _open(selected),
                        child: Row(children: [
                          Expanded(child: Text('rova.next'.tr())),
                          Text(formatPriceUsd(selected.priceUsd)),
                          const SizedBox(width: 10),
                          const Icon(Icons.arrow_forward, size: 20)
                        ])))),
        body: CustomScrollView(
          slivers: [
            SliverToBoxAdapter(
                child: Container(
                    height: MediaQuery.sizeOf(context).height * .29 +
                        MediaQuery.paddingOf(context).top,
                    decoration: BoxDecoration(
                        gradient: const LinearGradient(
                            colors: [Color(0xffb2dfff), Color(0xff3269ed)],
                            begin: Alignment.topLeft,
                            end: Alignment.bottomRight),
                        image: art == null
                            ? null
                            : DecorationImage(
                                image: AssetImage('assets/rova/$art.webp'),
                                fit: BoxFit.cover)),
                    child: Stack(children: [
                      if (art == null)
                        const Positioned(
                            right: 25,
                            top: 46,
                            child: CustomPaint(
                                size: Size(196, 126), painter: RovaArt(false))),
                      const Positioned.fill(
                          child: DecoratedBox(
                              decoration: BoxDecoration(
                                  gradient: LinearGradient(
                                      begin: Alignment.topCenter,
                                      end: Alignment.bottomCenter,
                                      colors: [
                            Colors.transparent,
                            Color(0xcc06122c)
                          ],
                                      stops: [
                            .4,
                            1
                          ])))),
                      SafeArea(
                          child: Padding(
                              padding: const EdgeInsets.only(top: 8, left: 18),
                              child: BackButton(
                                  style: IconButton.styleFrom(
                                      backgroundColor: Colors.white,
                                      foregroundColor: Colors.black),
                                  onPressed: () => context.pop()))),
                      Positioned(
                          bottom: 42,
                          left: 22,
                          right: 20,
                          child: Row(children: [
                            routeFlag(widget.code),
                            const SizedBox(width: 12),
                            Expanded(
                                child: Text(name,
                                    maxLines: 2,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                        fontSize: 33,
                                        fontWeight: FontWeight.w800,
                                        color: Colors.white,
                                        letterSpacing: -1.4)))
                          ])),
                      Positioned(
                          bottom: 0,
                          left: 0,
                          right: 0,
                          child: Container(
                              height: 26,
                              decoration: BoxDecoration(
                                  color: AppColors.bg,
                                  borderRadius: const BorderRadius.vertical(
                                      top: Radius.circular(30)))))
                    ]))),
            if (list.isNotEmpty)
              SliverToBoxAdapter(
                  child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 20),
                      child: Wrap(
                          alignment: WrapAlignment.spaceBetween,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            Text('rova.choose'.tr(),
                                style: const TextStyle(
                                    fontSize: 22,
                                    fontWeight: FontWeight.w800,
                                    letterSpacing: -.9)),
                            TextButton.icon(
                                onPressed: () => _estimate(list),
                                icon: const Icon(Icons.help_outline, size: 16),
                                label: Text('rova.estimate'.tr(),
                                    style: const TextStyle(fontSize: 12)))
                          ]))),
            if (list.isEmpty)
              SliverFillRemaining(
                hasScrollBody: false,
                child: EmptyState(
                    icon: Icons.inbox_outlined,
                    title: 'catalog.no_packages'.tr()),
              )
            else ...[
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(20, 4, 20, 12),
                  child: _Toolbar(
                    activeFilterCount: _activeFilterCount,
                    sortLabel: _sortLabel(_sortBy),
                    onFilter: () => _openFilterSheet(list),
                    onSort: _openSortSheet,
                  ),
                ),
              ),
              if (entries.isEmpty)
                SliverFillRemaining(
                  hasScrollBody: false,
                  child: EmptyState(
                    icon: Icons.filter_alt_off,
                    title: 'catalog.no_matches'.tr(),
                    subtitle: 'catalog.no_matches_hint'.tr(),
                    action: GhostButton(
                      label: 'catalog.clear_filter'.tr(),
                      onPressed: _clearFilters,
                    ),
                  ),
                )
              else
                SliverPadding(
                  padding: const EdgeInsets.fromLTRB(20, 0, 20, 22),
                  sliver: SliverList.separated(
                    itemCount: entries.length,
                    separatorBuilder: (_, __) => const SizedBox(height: 12),
                    itemBuilder: (_, i) {
                      final entry = entries[i];
                      if (entry.isUnlimitedGroup) {
                        return _UnlimitedGroupCard(variants: entry.variants!);
                      }
                      return _PlanCard(
                        pkg: entry.package!,
                        selected: entry.package == selected,
                        onTap: () =>
                            setState(() => _selectedSlug = entry.package!.slug),
                      );
                    },
                  ),
                ),
            ],
          ],
        ));
  }
}

/// Compact toolbar above the plan list — left filter button (with active
/// count), right sort button (showing current sort). Both open bottom sheets.
class _Toolbar extends StatelessWidget {
  const _Toolbar({
    required this.activeFilterCount,
    required this.sortLabel,
    required this.onFilter,
    required this.onSort,
  });

  final int activeFilterCount;
  final String sortLabel;
  final VoidCallback onFilter;
  final VoidCallback onSort;

  @override
  Widget build(BuildContext context) {
    return Wrap(
      alignment: WrapAlignment.spaceBetween,
      runSpacing: 6,
      children: [
        _ToolbarButton(
          icon: Icons.tune,
          label: 'catalog.filter'.tr(),
          badge: activeFilterCount > 0 ? '$activeFilterCount' : null,
          onTap: onFilter,
        ),
        _ToolbarButton(
          icon: Icons.sort,
          label: '${'catalog.sort_by'.tr()}: $sortLabel',
          onTap: onSort,
        ),
      ],
    );
  }
}

class _ToolbarButton extends StatelessWidget {
  const _ToolbarButton({
    required this.icon,
    required this.label,
    required this.onTap,
    this.badge,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final String? badge;

  @override
  Widget build(BuildContext context) {
    final hasBadge = badge != null;
    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadii.pill),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(
            color: AppColors.surface,
            borderRadius: BorderRadius.circular(AppRadii.pill),
            border: Border.all(
              color: hasBadge ? AppColors.auroraEnd : AppColors.stroke,
              width: hasBadge ? 1.2 : 1,
            ),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 16, color: AppColors.ink),
              const SizedBox(width: 8),
              Text(
                label,
                style: TextStyle(
                  color: AppColors.ink,
                  fontWeight: FontWeight.w700,
                  fontSize: 13,
                  letterSpacing: 0.1,
                ),
              ),
              if (hasBadge) ...[
                const SizedBox(width: 8),
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 7, vertical: 1),
                  decoration: BoxDecoration(
                    gradient: AppGradients.aurora,
                    borderRadius: BorderRadius.circular(AppRadii.pill),
                  ),
                  child: Text(
                    badge!,
                    style: const TextStyle(
                      color: Colors.white,
                      fontSize: 11,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// Human-friendly volume label from bytes. "500 MB" / "1 GB" / "1.5 GB".
/// `-1` is the sentinel for "Unlimited" — yields the localized label.
String _humanVolume(int bytes) {
  if (bytes < 0) return 'catalog.unlimited'.tr();
  final gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) {
    return gb == gb.roundToDouble()
        ? '${gb.toInt()} GB'
        : '${gb.toStringAsFixed(1)} GB';
  }
  final mb = bytes / (1024 * 1024);
  return '${mb.toInt()} MB';
}

// ─── Bottom sheets ────────────────────────────────────────────────────────

/// Top drag handle shared by both sheets.
class _SheetGrip extends StatelessWidget {
  const _SheetGrip();
  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 10, bottom: 6),
      child: Container(
        width: 40,
        height: 4,
        decoration: BoxDecoration(
          color: AppColors.strokeStrong,
          borderRadius: BorderRadius.circular(2),
        ),
      ),
    );
  }
}

class _FilterSheetBody extends StatefulWidget {
  const _FilterSheetBody({
    required this.durations,
    required this.volumes,
    required this.initialDuration,
    required this.initialVolume,
    required this.durationUnit,
    required this.onChange,
    required this.onClear,
  });

  final List<int>? durations;
  final List<int>? volumes;
  final int? initialDuration;
  final int? initialVolume;
  final String durationUnit;
  final void Function(int? duration, int? volume) onChange;
  final VoidCallback onClear;

  @override
  State<_FilterSheetBody> createState() => _FilterSheetBodyState();
}

class _FilterSheetBodyState extends State<_FilterSheetBody> {
  late int? _duration = widget.initialDuration;
  late int? _volume = widget.initialVolume;

  void _apply() {
    widget.onChange(_duration, _volume);
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Align(alignment: Alignment.center, child: _SheetGrip()),
          Padding(
            padding: const EdgeInsets.only(top: 6, bottom: 18),
            child: Row(
              children: [
                Icon(Icons.tune, size: 18, color: AppColors.ink),
                const SizedBox(width: 8),
                Text(
                  'catalog.filter'.tr(),
                  style: TextStyle(
                    color: AppColors.ink,
                    fontWeight: FontWeight.w800,
                    fontSize: 18,
                    letterSpacing: -0.3,
                  ),
                ),
                const Spacer(),
                if (_duration != null || _volume != null)
                  TextButton(
                    onPressed: () {
                      setState(() {
                        _duration = null;
                        _volume = null;
                      });
                      widget.onClear();
                    },
                    style: TextButton.styleFrom(
                      foregroundColor: AppColors.ink2,
                      padding: const EdgeInsets.symmetric(horizontal: 8),
                    ),
                    child: Text('catalog.clear_filter'.tr()),
                  ),
              ],
            ),
          ),
          if (widget.durations != null) ...[
            _SheetSectionLabel(label: 'catalog.filter_duration'.tr()),
            const SizedBox(height: 10),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                _SheetChip(
                  selected: _duration == null,
                  label: 'catalog.filter_all'.tr(),
                  onTap: () {
                    setState(() => _duration = null);
                    _apply();
                  },
                ),
                for (final d in widget.durations!)
                  _SheetChip(
                    selected: _duration == d,
                    label: formatDuration(
                      d,
                      widget.durationUnit,
                      context.locale.languageCode,
                    ),
                    onTap: () {
                      setState(() => _duration = d);
                      _apply();
                    },
                  ),
              ],
            ),
            const SizedBox(height: 22),
          ],
          if (widget.volumes != null) ...[
            _SheetSectionLabel(label: 'catalog.filter_volume'.tr()),
            const SizedBox(height: 10),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                _SheetChip(
                  selected: _volume == null,
                  label: 'catalog.filter_all'.tr(),
                  onTap: () {
                    setState(() => _volume = null);
                    _apply();
                  },
                ),
                for (final v in widget.volumes!)
                  _SheetChip(
                    selected: _volume == v,
                    label: _humanVolume(v),
                    onTap: () {
                      setState(() => _volume = v);
                      _apply();
                    },
                  ),
              ],
            ),
            const SizedBox(height: 14),
          ],
          const SizedBox(height: 4),
          AuroraButton(
            label: 'common.done'.tr(),
            onPressed: () => Navigator.pop(context),
          ),
        ],
      ),
    );
  }
}

class _SheetSectionLabel extends StatelessWidget {
  const _SheetSectionLabel({required this.label});
  final String label;

  @override
  Widget build(BuildContext context) {
    return Text(
      label,
      style: TextStyle(
        color: AppColors.ink3,
        fontWeight: FontWeight.w700,
        fontSize: 11,
        letterSpacing: 1.0,
      ),
    );
  }
}

class _SheetChip extends StatelessWidget {
  const _SheetChip({
    required this.selected,
    required this.label,
    required this.onTap,
  });

  final bool selected;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      behavior: HitTestBehavior.opaque,
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 140),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
        decoration: BoxDecoration(
          color: selected ? AppColors.ink : AppColors.surfaceHigh,
          borderRadius: BorderRadius.circular(AppRadii.pill),
          border: Border.all(
            color: selected ? AppColors.ink : AppColors.stroke,
          ),
        ),
        child: Text(
          label,
          style: TextStyle(
            color: selected ? AppColors.inkInverse : AppColors.ink,
            fontWeight: FontWeight.w700,
            fontSize: 13,
          ),
        ),
      ),
    );
  }
}

class _SortSheet extends StatelessWidget {
  const _SortSheet({required this.current, required this.onSelect});
  final _SortBy current;
  final ValueChanged<_SortBy> onSelect;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(0, 0, 0, 12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const _SheetGrip(),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 6, 20, 14),
              child: Row(
                children: [
                  Icon(Icons.sort, size: 18, color: AppColors.ink),
                  const SizedBox(width: 8),
                  Text(
                    'catalog.sort_by'.tr(),
                    style: TextStyle(
                      color: AppColors.ink,
                      fontWeight: FontWeight.w800,
                      fontSize: 18,
                      letterSpacing: -0.3,
                    ),
                  ),
                ],
              ),
            ),
            _SortRow(
              icon: Icons.attach_money,
              label: 'catalog.sort_price'.tr(),
              hint: 'catalog.sort_price_hint'.tr(),
              selected: current == _SortBy.priceAsc,
              onTap: () => onSelect(_SortBy.priceAsc),
            ),
            _SortRow(
              icon: Icons.cloud_outlined,
              label: 'catalog.sort_data'.tr(),
              hint: 'catalog.sort_data_hint'.tr(),
              selected: current == _SortBy.volumeDesc,
              onTap: () => onSelect(_SortBy.volumeDesc),
            ),
            _SortRow(
              icon: Icons.schedule,
              label: 'catalog.sort_duration'.tr(),
              hint: 'catalog.sort_duration_hint'.tr(),
              selected: current == _SortBy.durationDesc,
              onTap: () => onSelect(_SortBy.durationDesc),
            ),
          ],
        ),
      ),
    );
  }
}

class _SortRow extends StatelessWidget {
  const _SortRow({
    required this.icon,
    required this.label,
    required this.hint,
    required this.selected,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final String hint;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
          child: Row(
            children: [
              Container(
                width: 36,
                height: 36,
                decoration: BoxDecoration(
                  gradient: selected ? AppGradients.aurora : null,
                  color: selected ? null : AppColors.surfaceHigh,
                  borderRadius: BorderRadius.circular(AppRadii.sm),
                  border: Border.all(
                    color: selected ? Colors.transparent : AppColors.stroke,
                  ),
                ),
                child: Icon(
                  icon,
                  color: selected ? Colors.white : AppColors.ink2,
                  size: 18,
                ),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      label,
                      style: TextStyle(
                        color: AppColors.ink,
                        fontWeight: FontWeight.w700,
                        fontSize: 15,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      hint,
                      style: TextStyle(
                        color: AppColors.ink3,
                        fontSize: 12,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ],
                ),
              ),
              if (selected)
                const Icon(Icons.check_circle,
                    color: AppColors.auroraEnd, size: 20),
            ],
          ),
        ),
      ),
    );
  }
}

class _UnlimitedGroupCard extends StatelessWidget {
  const _UnlimitedGroupCard({required this.variants});

  final List<PackageItem> variants;

  @override
  Widget build(BuildContext context) {
    final isPlus = variants.first.isPlus;
    final minPrice = variants
        .map((variant) => variant.priceUsd)
        .reduce((a, b) => a < b ? a : b);

    return SoftCard(
      onTap: () => _openVariants(context),
      padding: const EdgeInsets.fromLTRB(18, 16, 16, 16),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Text(
                      'catalog.unlimited'.tr(),
                      style: TextStyle(
                        fontSize: 22,
                        fontWeight: FontWeight.w800,
                        height: 1,
                        color: AppColors.ink,
                      ),
                    ),
                    if (isPlus) ...[
                      const SizedBox(width: 8),
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 7,
                          vertical: 3,
                        ),
                        decoration: BoxDecoration(
                          color: AppColors.surfaceHigh,
                          borderRadius: BorderRadius.circular(AppRadii.sm),
                          border: Border.all(color: AppColors.stroke),
                        ),
                        child: Text(
                          'PLUS',
                          style: TextStyle(
                            color: AppColors.ink2,
                            fontSize: 10,
                            fontWeight: FontWeight.w800,
                            letterSpacing: 0.8,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
                const SizedBox(height: 7),
                Text(
                  'catalog.duration_options'.tr(
                    args: ['${variants.length}'],
                  ),
                  style: TextStyle(
                    color: AppColors.ink2,
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 12),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Text(
                'catalog.from_price'.tr(args: [formatPriceUsd(minPrice)]),
                style: TextStyle(
                  color: AppColors.ink,
                  fontWeight: FontWeight.w800,
                  fontSize: 15,
                ),
              ),
              const SizedBox(height: 6),
              Icon(Icons.expand_more, color: AppColors.ink2, size: 20),
            ],
          ),
        ],
      ),
    );
  }

  Future<void> _openVariants(BuildContext context) {
    return showModalBottomSheet<void>(
      context: context,
      backgroundColor: AppColors.surface,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl)),
      ),
      builder: (sheetContext) => SafeArea(
        top: false,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: MediaQuery.sizeOf(sheetContext).height * 0.75,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 18, 12, 10),
                child: Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            variants.first.isPlus
                                ? '${'catalog.unlimited'.tr()} Plus'
                                : 'catalog.unlimited'.tr(),
                            style: TextStyle(
                              color: AppColors.ink,
                              fontSize: 20,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            'catalog.select_duration'.tr(),
                            style: TextStyle(
                              color: AppColors.ink2,
                              fontSize: 13,
                            ),
                          ),
                        ],
                      ),
                    ),
                    IconButton(
                      onPressed: () => Navigator.of(sheetContext).pop(),
                      icon: const Icon(Icons.close),
                    ),
                  ],
                ),
              ),
              Divider(height: 1, color: AppColors.stroke),
              Flexible(
                child: ListView.separated(
                  shrinkWrap: true,
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  itemCount: variants.length,
                  separatorBuilder: (_, __) =>
                      Divider(height: 1, color: AppColors.stroke),
                  itemBuilder: (_, index) {
                    final variant = variants[index];
                    return ListTile(
                      contentPadding:
                          const EdgeInsets.symmetric(horizontal: 20),
                      title: Text(
                        formatDuration(
                          variant.duration,
                          variant.durationUnit,
                          context.locale.languageCode,
                        ),
                        style: TextStyle(
                          color: AppColors.ink,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      subtitle: variant.fupPolicy == null
                          ? null
                          : Text(
                              variant.fupPolicy!,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                      trailing: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            formatPriceUsd(variant.priceUsd),
                            style: TextStyle(
                              color: AppColors.ink,
                              fontWeight: FontWeight.w800,
                              fontSize: 16,
                            ),
                          ),
                          const SizedBox(width: 8),
                          Icon(
                            Icons.arrow_forward_ios,
                            size: 14,
                            color: AppColors.ink3,
                          ),
                        ],
                      ),
                      onTap: () {
                        Navigator.of(sheetContext).pop();
                        context.push('/package/${variant.slug}');
                      },
                    );
                  },
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

String _quota(PackageItem p) => p.unlimited
    ? '${'catalog.unlimited'.tr()}${p.isPlus ? ' PLUS' : ''}'
    : p.volumeLabel;

class _PlanCard extends StatelessWidget {
  const _PlanCard(
      {required this.pkg, required this.selected, required this.onTap});
  final PackageItem pkg;
  final bool selected;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final blue = Theme.of(context).colorScheme.primary;
    return Semantics(
        selected: selected,
        button: true,
        child: Material(
            color: selected ? blue.withValues(alpha: .06) : AppColors.surface,
            shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(17),
                side: BorderSide(
                    color: selected ? blue : AppColors.stroke,
                    width: selected ? 2 : 1.3)),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
                onTap: onTap,
                child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Row(children: [
                      Icon(
                          selected ? Icons.check_circle : Icons.circle_outlined,
                          color: selected ? blue : AppColors.strokeStrong,
                          size: 23),
                      const SizedBox(width: 12),
                      Expanded(
                          child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                            Text(_quota(pkg),
                                style: const TextStyle(
                                    fontWeight: FontWeight.w800, fontSize: 18)),
                            Text(
                                formatDuration(pkg.duration, pkg.durationUnit,
                                    context.locale.languageCode),
                                style: TextStyle(
                                    color: AppColors.ink2,
                                    fontSize: 12,
                                    fontWeight: FontWeight.w600))
                          ])),
                      Text(formatPriceUsd(pkg.priceUsd),
                          style: TextStyle(
                              fontSize: 19,
                              fontWeight: FontWeight.w800,
                              color: selected ? blue : AppColors.ink))
                    ])))));
  }
}
