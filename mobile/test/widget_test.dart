import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:easy_localization/easy_localization.dart';
import 'package:esim_app/app/theme.dart';
import 'package:esim_app/data/models.dart';
import 'package:esim_app/features/checkout/checkout_screen.dart';
import 'package:esim_app/features/checkout/stripe_service.dart';
import 'package:esim_app/features/esim/esim_detail_screen.dart';
import 'package:esim_app/data/repositories.dart';
import 'package:esim_app/features/checkout/orders_screen.dart';
import 'package:esim_app/features/topup/topup_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Strings extends AssetLoader {
  const _Strings();

  @override
  Future<Map<String, dynamic>> load(String path, Locale locale) async =>
      jsonDecode(File('$path/${locale.languageCode}.json').readAsStringSync())
          as Map<String, dynamic>;
}

class _Orders extends Fake implements OrdersRepository {
  int calls = 0;
  bool offline = false;

  @override
  Future<OrderCreatedResponse> create(
          {required String slug, int count = 1, int? periodNum}) async =>
      OrderCreatedResponse(
          orderId: 'order',
          transactionId: 'txn',
          amountCents: 300,
          currency: 'usd',
          paymentIntentId: 'pi_fixture',
          clientSecret: 'fixture');

  @override
  Future<OrderSummary> status(String orderId) async {
    calls++;
    return OrderSummary.fromJson({
      'id': orderId,
      'amountCents': 300,
      'status': calls == 1 ? 'PAID' : 'PROVISIONED',
      'esims': ifReady(),
    });
  }

  @override
  Future<List<OrderSummary>> list() async {
    calls++;
    if (offline) throw Exception('Offline');
    return [
      OrderSummary.fromJson({
        'id': 'ab12cd34-order',
        'createdAt': DateTime.now().toUtc().toIso8601String(),
        'amountCents': 925,
        'items': [
          {'packageName': 'Türkiye 5 GB'}
        ],
        'status': calls == 1 ? 'PAID' : 'PROVISIONED',
        'esims': ifReady(),
      }),
    ];
  }

  List<Map<String, dynamic>> ifReady() => calls == 1
      ? []
      : [
          {'id': 'sim1'}
        ];
}

class _PaymentSheet extends Fake implements StripePaymentService {
  final presented = <String>[];

  @override
  Future<void> present(
      {required OrderCreatedResponse order,
      String merchantDisplayName = 'eSIM App'}) async {
    presented.add(order.paymentIntentId);
  }
}

class _Esims extends Fake implements EsimsRepository {
  int calls = 0;
  final pending = Completer<OrderCreatedResponse>();

  @override
  Future<Esim> one(String id) async => Esim.fromJson({
        'id': id,
        'iccid': 'test-iccid',
        'activationCode': r'LPA:1$test.invalid$fixed',
        'qrCodeUrl': 'https://example.invalid/qr',
        'esimStatus': 'GOT_RESOURCE',
        'smdpStatus': 'RELEASED',
        'totalVolume': '1073741824',
      });

  @override
  Future<List<PackageItem>> topUpsFor(String esimId) async => [
        PackageItem.fromJson({
          'slug': 'plan',
          'volume': 1073741824,
          'price': 20000,
          'duration': 7
        }),
      ];

  @override
  Future<OrderCreatedResponse> orderTopUp(String esimId, String slug) {
    calls++;
    return pending.future;
  }
}

Widget app(Widget screen, List<Override> overrides) => EasyLocalization(
      path: 'assets/i18n',
      assetLoader: const _Strings(),
      supportedLocales: const [Locale('tr'), Locale('en')],
      startLocale: const Locale('tr'),
      saveLocale: false,
      child: ProviderScope(
        overrides: overrides,
        child: Builder(
            builder: (context) => MaterialApp(
                  localizationsDelegates: context.localizationDelegates,
                  supportedLocales: context.supportedLocales,
                  locale: context.locale,
                  home: screen,
                )),
      ),
    );

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(() async {
    SharedPreferences.setMockInitialValues({});
    await EasyLocalization.ensureInitialized();
  });

  for (final brightness in Brightness.values) {
    testWidgets(
        'checkout delivers a readable QR and manual code in $brightness',
        (tester) async {
      syncAppPalette(brightness);
      addTearDown(() => syncAppPalette(Brightness.dark));
      final payment = _PaymentSheet();
      final orders = _Orders();
      final router = GoRouter(routes: [
        GoRoute(
            path: '/', builder: (_, __) => const CheckoutScreen(slug: 'fixed')),
        GoRoute(
            path: '/esims/:id',
            builder: (_, state) =>
                EsimDetailScreen(id: state.pathParameters['id']!)),
      ]);
      addTearDown(router.dispose);
      await tester.pumpWidget(app(
        Router.withConfig(config: router),
        [
          ordersRepoProvider.overrideWithValue(orders),
          esimsRepoProvider.overrideWithValue(_Esims()),
          stripePaymentServiceProvider.overrideWithValue(payment),
        ],
      ));
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(milliseconds: 50));
      }
      expect(payment.presented, ['pi_fixture']);
      expect(find.text('eSIM hazırlanıyor'), findsOneWidget);
      await tester.pump(const Duration(seconds: 3));
      await tester.pumpAndSettle();
      expect(router.state.uri.path, '/esims/sim1');
      expect(find.text('test.invalid'), findsOneWidget);
      expect(find.text('fixed'), findsOneWidget);
      final qr = tester.widget<QrImageView>(find.byType(QrImageView));
      expect(qr.eyeStyle.color!.computeLuminance(), lessThan(0.1));
      expect(qr.dataModuleStyle.color!.computeLuminance(), lessThan(0.1));
    });
  }

  test('order history accepts missing optional fields and unknown states', () {
    final order = OrderSummary.fromJson(
        {'id': 'abc', 'status': 'NEW_STATE', 'amountCents': 100});
    expect(order.status, OrderStatus.unknown);
    expect(order.packageNames, isEmpty);
    expect(order.esimIds, isEmpty);
    expect(order.createdAt, isNull);
  });

  test('order translations cover every status in Turkish and English',
      () async {
    for (final locale in ['tr', 'en']) {
      final labels = await const _Strings().load('assets/i18n', Locale(locale));
      for (final status in OrderStatus.values) {
        expect(labels['orders'][status.name], isNotEmpty);
      }
    }
  });

  testWidgets('paid order refreshes and stops polling when ready',
      (tester) async {
    final orders = _Orders();
    await tester.pumpWidget(app(const OrdersScreen(), [
      ordersRepoProvider.overrideWithValue(orders),
    ]));
    await tester.pumpAndSettle();
    expect(find.text('Türkiye 5 GB'), findsOneWidget);
    expect(find.text(r'$9.25'), findsOneWidget);
    expect(find.text('eSIM hazırlanıyor'), findsOneWidget);
    expect(find.text('eSIM’i görüntüle'), findsNothing);
    await tester.pump(const Duration(seconds: 10));
    await tester.pumpAndSettle();
    expect(find.text('Kuruluma hazır'), findsOneWidget);
    expect(find.text('eSIM’i görüntüle'), findsOneWidget);
    await tester.pump(const Duration(seconds: 20));
    expect(orders.calls, 2);
  });

  testWidgets('leaving order history cancels scheduled refresh',
      (tester) async {
    final orders = _Orders();
    await tester.pumpWidget(app(const OrdersScreen(), [
      ordersRepoProvider.overrideWithValue(orders),
    ]));
    await tester.pumpAndSettle();
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump(const Duration(seconds: 12));
    expect(orders.calls, 1);
  });

  testWidgets('history can recover after a network error', (tester) async {
    final orders = _Orders()..offline = true;
    await tester.pumpWidget(app(const OrdersScreen(), [
      ordersRepoProvider.overrideWithValue(orders),
    ]));
    await tester.pumpAndSettle();
    expect(find.text('Siparişler yüklenemedi'), findsOneWidget);
    orders.offline = false;
    await tester.tap(find.byIcon(Icons.refresh));
    await tester.pumpAndSettle();
    expect(find.text('Türkiye 5 GB'), findsOneWidget);
  });

  testWidgets(
      'rapid duplicate taps create only one top-up and unlock after failure',
      (tester) async {
    final esims = _Esims();
    await tester.pumpWidget(app(const TopUpScreen(esimId: 'sim1'), [
      esimsRepoProvider.overrideWithValue(esims),
    ]));
    await tester.pumpAndSettle();
    await tester.tap(find.text('1 GB'));
    await tester.tap(find.text('1 GB'));
    await tester.pump();
    await tester.tap(find.text('1 GB'));
    expect(esims.calls, 1);
    esims.pending.completeError(Exception('Offline'));
    await tester.pumpAndSettle();
    expect(find.text(r'$2'), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsNothing);
  });
}
