import 'package:easy_localization/easy_localization.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

class AppShell extends StatelessWidget {
  const AppShell({super.key, required this.navigationShell});
  final StatefulNavigationShell navigationShell;
  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Scaffold(
        body: navigationShell,
        bottomNavigationBar: MediaQuery.viewInsetsOf(context).bottom > 0
            ? null
            : DecoratedBox(
                decoration: BoxDecoration(
                    border: Border(
                        top: BorderSide(
                            color:
                                colors.outlineVariant.withValues(alpha: .45)))),
                child: SafeArea(
                    top: false,
                    child: Row(children: [
                      for (final (i, entry) in [
                        (Icons.explore_outlined, 'nav.discover'),
                        (Icons.sim_card_outlined, 'nav.esims'),
                        (Icons.person_outline_rounded, 'nav.profile')
                      ].indexed)
                        Expanded(
                            child: Semantics(
                                selected: i == navigationShell.currentIndex,
                                button: true,
                                child: InkWell(
                                    onTap: () => navigationShell.goBranch(i,
                                        initialLocation:
                                            i == navigationShell.currentIndex),
                                    child: Padding(
                                        padding: const EdgeInsets.symmetric(
                                            vertical: 11),
                                        child: Column(
                                            mainAxisSize: MainAxisSize.min,
                                            children: [
                                              Icon(entry.$1,
                                                  size: 25,
                                                  color: i ==
                                                          navigationShell
                                                              .currentIndex
                                                      ? colors.primary
                                                      : colors
                                                          .onSurfaceVariant),
                                              const SizedBox(height: 4),
                                              Text(entry.$2.tr(),
                                                  style: TextStyle(
                                                      fontSize: 12,
                                                      fontWeight:
                                                          FontWeight.w700,
                                                      color: i ==
                                                              navigationShell
                                                                  .currentIndex
                                                          ? colors.primary
                                                          : colors
                                                              .onSurfaceVariant))
                                            ])))))
                    ]))));
  }
}
