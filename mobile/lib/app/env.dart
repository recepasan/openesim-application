// Build-time environment, injected via --dart-define.
//
// Example:
//   flutter run --dart-define=API_BASE_URL=http://10.0.2.2:3000 \
//               --dart-define=STRIPE_PUBLISHABLE_KEY=pk_test_...

class Env {
  static const String apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'http://10.0.2.2:3000',
  );

  static const String stripePublishableKey = String.fromEnvironment(
    'STRIPE_PUBLISHABLE_KEY',
    defaultValue: '',
  );
}
