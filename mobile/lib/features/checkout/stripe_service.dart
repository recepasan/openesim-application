import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_stripe/flutter_stripe.dart';

import '../../data/models.dart';

final stripePaymentServiceProvider = Provider<StripePaymentService>(
  (_) => StripePaymentService(),
);

/// Thin wrapper around flutter_stripe's Payment Sheet flow.
///
/// We get a PaymentIntent client secret from the backend, hand it to Stripe,
/// and Stripe runs the entire UX (Apple Pay / Google Pay / card). When the
/// future resolves, the payment is confirmed *on Stripe's side*. Provisioning
/// then happens server-side via the Stripe webhook — we just poll our order
/// status for the eSIM to land.
class StripePaymentService {
  Future<void> present({
    required OrderCreatedResponse order,
    String merchantDisplayName = 'eSIM App',
  }) async {
    await Stripe.instance.initPaymentSheet(
      paymentSheetParameters: SetupPaymentSheetParameters(
        paymentIntentClientSecret: order.clientSecret,
        merchantDisplayName: merchantDisplayName,
        allowsDelayedPaymentMethods: false,
        appearance: const PaymentSheetAppearance(),
      ),
    );
    await Stripe.instance.presentPaymentSheet();
  }
}
