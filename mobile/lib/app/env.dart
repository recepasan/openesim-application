import 'package:flutter/foundation.dart';

class Env {
  static const String appEnvironment = String.fromEnvironment(
    'APP_ENV',
    defaultValue: 'development',
  );

  static const String apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'http://10.0.2.2:3000',
  );

  static const String stripePublishableKey = String.fromEnvironment(
    'STRIPE_PUBLISHABLE_KEY',
    defaultValue: '',
  );

  static void validate() {
    if (!kReleaseMode) return;

    final apiUri = Uri.tryParse(apiBaseUrl);
    if (apiUri == null || apiUri.scheme != 'https' || apiUri.host.isEmpty) {
      throw StateError('Release builds require an HTTPS API_BASE_URL');
    }
    if (!stripePublishableKey.startsWith('pk_test_') &&
        !stripePublishableKey.startsWith('pk_live_')) {
      throw StateError('Release builds require a valid Stripe publishable key');
    }
    if (appEnvironment == 'production' &&
        !stripePublishableKey.startsWith('pk_live_')) {
      throw StateError('Production builds require a pk_live_ Stripe key');
    }
  }
}
