import 'dart:convert';
import 'dart:io';
import 'package:flutter/services.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:easy_localization/easy_localization.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:esim_app/app/theme.dart';
import 'package:esim_app/app/router.dart';
import 'package:esim_app/data/models.dart';
import 'package:esim_app/data/repositories.dart';
import 'package:esim_app/features/catalog/package_detail_screen.dart';

class _Auth extends Fake implements AuthRepository {
  @override
  Future<bool> isLoggedIn() async => true;
}

class _Strings extends AssetLoader {
  @override
  Future<Map<String, dynamic>> load(String path, Locale locale) async =>
      jsonDecode(File('$path/tr.json').readAsStringSync())
          as Map<String, dynamic>;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(() async {
    SharedPreferences.setMockInitialValues({});
    await EasyLocalization.ensureInitialized();
    await (FontLoader('Jakarta')
          ..addFont(rootBundle.load('assets/rova/Jakarta.ttf')))
        .load();
  });
  for (final mode in Brightness.values) {
    testWidgets('Search, choose plan, view SIM in $mode', (tester) async {
      tester.view.physicalSize =
          Size(mode == Brightness.light ? 390 : 340, 820);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      syncAppPalette(mode);
      addTearDown(() => syncAppPalette(Brightness.dark));
      final plans = [
        for (final i in [1, 3, 5, 10])
          PackageItem.fromJson({
            'slug': 'jp-$i',
            'name': 'Japan $i',
            'location': 'JP',
            'price': 15000 + i * 20000,
            'volume': i * 1073741824,
            'duration': i == 1 ? 7 : 30
          })
      ];
      await tester.pumpWidget(EasyLocalization(
          supportedLocales: const [Locale('tr')],
          path: 'assets/i18n',
          assetLoader: _Strings(),
          saveLocale: false,
          child: ProviderScope(
              overrides: [
                authRepoProvider.overrideWithValue(_Auth()),
                regionsProvider.overrideWith((ref) async => [
                      for (final code in ['JP', 'IT', 'TR', 'US', 'DE'])
                        Region(locationCode: code, locationName: code)
                    ]),
                packagesByCountryProvider
                    .overrideWith((ref, code) async => plans),
                packageBySlugProvider.overrideWith((ref, slug) async =>
                    plans.firstWhere((p) => p.slug == slug)),
                myEsimsProvider.overrideWith((ref) async => [
                      for (final provider in ['ESIMACCESS', 'ESIMCARD'])
                        Esim.fromJson({
                          'id': provider,
                          'provider': provider,
                          'iccid': '12345678',
                          'activationCode': '',
                          'qrCodeUrl': '',
                          'esimStatus': 'IN_USE',
                          'smdpStatus': 'ENABLED',
                          'totalVolume': 10737418240,
                          'orderUsage': 2791728742,
                          'expiredTime': DateTime.now()
                              .add(const Duration(days: 23))
                              .toIso8601String()
                        })
                    ])
              ],
              child: Consumer(
                  builder: (context, ref, _) => MaterialApp.router(
                      debugShowCheckedModeBanner: false,
                      theme: mode == Brightness.light
                          ? buildLightTheme()
                          : buildDarkTheme(),
                      locale: context.locale,
                      supportedLocales: context.supportedLocales,
                      localizationsDelegates: context.localizationDelegates,
                      routerConfig: ref.watch(routerProvider))))));
      await tester.pumpAndSettle();
      expect(find.text('rova'), findsOneWidget);
      expect(find.text('Favoriler'), findsNothing);
      await tester.enterText(find.byType(TextField), 'Tokyo');
      await tester.pumpAndSettle();
      expect(find.text('İtalya'), findsNothing);
      await tester.tap(find.text('Japonya'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('5 GB'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Kaç GB yeter?'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Tahmini kullanım'), findsOneWidget);
      await tester.tapAt(const Offset(20, 30));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Devam et'));
      await tester.pumpAndSettle();
      expect(
          tester
              .widget<PackageDetailScreen>(find.byType(PackageDetailScreen))
              .slug,
          'jp-5');
      await tester.tap(find.text('eSIM’lerim'));
      await tester.pumpAndSettle();
      expect(find.text('Ek paket al'), findsOneWidget);
      expect(find.text('Kurulum'), findsNWidgets(2));
    });
  }
}
