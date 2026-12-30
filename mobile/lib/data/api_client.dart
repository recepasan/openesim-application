import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../app/env.dart';
import 'auth_tokens.dart';

final secureStorageProvider = Provider<FlutterSecureStorage>(
  (_) => const FlutterSecureStorage(),
);

final apiClientProvider = Provider<Dio>((ref) {
  final storage = ref.watch(secureStorageProvider);
  final dio = Dio(
    BaseOptions(
      baseUrl: Env.apiBaseUrl,
      connectTimeout: const Duration(seconds: 15),
      receiveTimeout: const Duration(seconds: 30),
      contentType: 'application/json',
    ),
  );

  dio.interceptors.add(_AuthInterceptor(storage, dio));
  return dio;
});

// A queued error handler cannot await another request on the same queue:
// an error from the refresh or retry would wait behind the original 401.
class _AuthInterceptor extends Interceptor {
  _AuthInterceptor(this._storage, this._dio);

  final FlutterSecureStorage _storage;
  final Dio _dio;
  Future<String?>? _refreshFuture;
  String? _refreshingHeader;

  @override
  Future<void> onRequest(
    RequestOptions options,
    RequestInterceptorHandler handler,
  ) async {
    if (options.extra['skipAuth'] != true) {
      final access = await _storage.read(key: kAccessKey);
      if (access != null && access.isNotEmpty) {
        options.headers['Authorization'] = 'Bearer $access';
      }
    }
    handler.next(options);
  }

  @override
  Future<void> onError(
    DioException err,
    ErrorInterceptorHandler handler,
  ) async {
    final status = err.response?.statusCode;
    final isAuthCall = err.requestOptions.path.startsWith('/auth/');
    if (status != 401 ||
        isAuthCall ||
        err.requestOptions.extra['retried'] == true) {
      return handler.next(err);
    }

    final request = err.requestOptions;
    final header = request.headers['Authorization'];
    if (header is! String || request.extra['skipAuth'] == true) {
      return handler.next(err);
    }

    try {
      if (_refreshFuture == null) {
        _refreshingHeader = header;
        _refreshFuture = _refreshAccessToken(header).whenComplete(() {
          _refreshFuture = null;
          _refreshingHeader = null;
        });
      }
      // Never replay an earlier account's request under another session.
      if (_refreshingHeader != header) return handler.next(err);
      final access = await _refreshFuture;
      if (access == null || await _storage.read(key: kAccessKey) != access) {
        return handler.next(err);
      }

      request.extra['retried'] = true;
      request.extra['skipAuth'] = true;
      request.headers['Authorization'] = 'Bearer $access';
      final retried = await _dio.fetch<dynamic>(request);
      return handler.resolve(retried);
    } on DioException catch (failure) {
      return handler.next(failure);
    } catch (_) {
      return handler.next(err);
    }
  }

  Future<String?> _refreshAccessToken(String header) async {
    final refresh = await _storage.read(key: kRefreshKey);
    if ('Bearer ${await _storage.read(key: kAccessKey)}' != header) return null;
    if (refresh == null || refresh.isEmpty) {
      await _clearTokens();
      return null;
    }

    Future<bool> sameSession() async =>
        await _storage.read(key: kRefreshKey) == refresh &&
        'Bearer ${await _storage.read(key: kAccessKey)}' == header;

    try {
      final response = await _dio.post<Map<String, dynamic>>(
        '/auth/refresh',
        data: {'refreshToken': refresh},
        options: Options(extra: {'skipAuth': true}),
      );
      if (!await sameSession()) return null;
      final body = response.data;
      final access = body?['accessToken'] as String?;
      final rotatedRefresh = body?['refreshToken'] as String?;
      if (access == null || rotatedRefresh == null) {
        await _clearTokens();
        return null;
      }
      await _storage.write(key: kRefreshKey, value: rotatedRefresh);
      await _storage.write(key: kAccessKey, value: access);
      return access;
    } on DioException catch (failure) {
      // Keep the refresh token on transient network and server failures.
      if (failure.response?.statusCode == 401 && await sameSession()) {
        await _clearTokens();
      }
      return null;
    }
  }

  Future<void> _clearTokens() async {
    await _storage.delete(key: kAccessKey);
    await _storage.delete(key: kRefreshKey);
  }
}
