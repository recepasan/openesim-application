import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:esim_app/data/api_client.dart';
import 'package:esim_app/data/auth_tokens.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

class _Adapter implements HttpClientAdapter {
  int refreshStatus = 200;
  int retryStatus = 200;
  int refreshes = 0;
  int retries = 0;
  final started = Completer<void>();
  final release = Completer<void>();

  @override
  Future<ResponseBody> fetch(RequestOptions options,
      Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    int status;
    var data = <String, String>{};
    if (options.path == '/auth/refresh') {
      refreshes++;
      if (!started.isCompleted) started.complete();
      await release.future;
      status = refreshStatus;
      data = {'accessToken': 'new', 'refreshToken': 'rotated'};
    } else if (options.headers['Authorization'] == 'Bearer new') {
      retries++;
      status = retryStatus;
    } else {
      status = 401;
    }
    return ResponseBody.fromString(jsonEncode(data), status, headers: {
      Headers.contentTypeHeader: ['application/json']
    });
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  late Dio dio;
  late _Adapter adapter;
  const storage = FlutterSecureStorage();
  setUp(() {
    FlutterSecureStorage.setMockInitialValues(
        {kAccessKey: 'old', kRefreshKey: 'refresh'});
    final container = ProviderContainer();
    addTearDown(container.dispose);
    dio = container.read(apiClientProvider);
    adapter = _Adapter();
    dio.httpClientAdapter = adapter;
  });

  test('concurrent 401s share one refresh and both retry once', () async {
    final requests = Future.wait([dio.get('/orders'), dio.get('/esims')]);
    await adapter.started.future;
    await Future<void>.delayed(Duration.zero);
    adapter.release.complete();
    await requests.timeout(const Duration(seconds: 2));
    expect(adapter.refreshes, 1);
    expect(adapter.retries, 2);
    expect(await storage.read(key: kRefreshKey), 'rotated');
  });

  for (final code in [401, 503]) {
    test('refresh HTTP $code finishes without blocking the original request',
        () async {
      adapter.refreshStatus = code;
      adapter.release.complete();
      await expectLater(dio.get('/orders').timeout(const Duration(seconds: 2)),
          throwsA(isA<DioException>()));
      expect(await storage.read(key: kRefreshKey),
          code == 401 ? isNull : 'refresh');
    });
  }

  test('a failed retry returns its own error and does not loop', () async {
    adapter.retryStatus = 503;
    adapter.release.complete();
    await expectLater(
        dio.get('/orders').timeout(const Duration(seconds: 2)),
        throwsA(isA<DioException>()
            .having((e) => e.response?.statusCode, 'status', 503)));
    expect(adapter.refreshes, 1);
    expect(adapter.retries, 1);
  });

  test('a delayed refresh cannot replace a different session', () async {
    final request = dio.get('/orders');
    await adapter.started.future;
    await storage.write(key: kAccessKey, value: 'other');
    await storage.write(key: kRefreshKey, value: 'otherRefresh');
    adapter.release.complete();
    await expectLater(request, throwsA(isA<DioException>()));
    expect(await storage.read(key: kAccessKey), 'other');
    expect(await storage.read(key: kRefreshKey), 'otherRefresh');
    expect(adapter.retries, 0);
  });
}
