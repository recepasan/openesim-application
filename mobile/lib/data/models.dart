// Plain data models. We hand-roll the JSON glue here rather than pulling in
// build_runner for now to keep the dev loop simple; switch to freezed +
// json_serializable when the model count grows.

class Me {
  final String id;
  final String email;
  final bool emailVerified;
  final String locale;

  Me({
    required this.id,
    required this.email,
    required this.emailVerified,
    required this.locale,
  });

  factory Me.fromJson(Map<String, dynamic> j) => Me(
        id: j['id'] as String,
        email: j['email'] as String,
        emailVerified: j['emailVerified'] as bool? ?? false,
        locale: j['locale'] as String? ?? 'tr',
      );
}

class Region {
  final String locationCode;
  final String locationName;
  final String? locationLogo;
  final String? type;

  Region({
    required this.locationCode,
    required this.locationName,
    this.locationLogo,
    this.type,
  });

  factory Region.fromJson(Map<String, dynamic> j) => Region(
        locationCode: j['locationCode'] as String,
        locationName: j['locationName'] as String,
        locationLogo: j['locationLogo'] as String?,
        type: j['type'] as String?,
      );
}

class PackageItem {
  final String packageCode;
  final String slug;
  final String name;
  // Customer-facing price in vendor encoding (USD * 10000). Backend already
  // applied PRICE_MARGIN + flat fee + cent-level ceiling.
  final int price;
  // Bytes; sentinel `-1` means unlimited (carried through from the
  // esimcard reseller catalog where data is uncapped).
  final int volumeBytes;
  final int duration;
  final String durationUnit;
  final String location; // comma-separated Alpha-2
  final String description;
  final int dataType;
  final int? supportTopUpType;
  final String? speed;
  final String? fupPolicy;
  // Set by the backend when the package is from a provider that only sells
  // unlimited plans (currently esimcard). Lets the mobile show a distinct
  // "UNLIMITED" badge instead of a byte count.
  final bool unlimited;
  // Sub-tier within the unlimited grade: `'plus'` is the relaxed-FUP variant
  // (higher daily allowance + faster throttle). null = standard.
  final String? tier;
  // Which upstream supplied the row, e.g. `esimcard`. Useful for routing the
  // eventual purchase call to the right vendor; not surfaced in the UI.
  final String? provider;

  PackageItem({
    required this.packageCode,
    required this.slug,
    required this.name,
    required this.price,
    required this.volumeBytes,
    required this.duration,
    required this.durationUnit,
    required this.location,
    required this.description,
    required this.dataType,
    this.supportTopUpType,
    this.speed,
    this.fupPolicy,
    this.unlimited = false,
    this.tier,
    this.provider,
  });

  factory PackageItem.fromJson(Map<String, dynamic> j) {
    // Defensive parsing: upstream catalogs occasionally drop a field (we've
    // seen `price: null` on some eSIM Access TR rows). We coerce missing
    // numbers to 0 and missing strings to '' rather than throwing — the row
    // will look weird ($0) but won't crash the whole list render.
    final volumeRaw = (j['volume'] as num?)?.toInt() ?? 0;
    final unlimitedFlag = j['unlimited'] as bool? ?? false;
    return PackageItem(
      packageCode:
          (j['packageCode'] as String?) ?? (j['slug'] as String?) ?? '',
      slug: (j['slug'] as String?) ?? (j['packageCode'] as String?) ?? '',
      name: (j['name'] as String?) ?? '',
      price: (j['price'] as num?)?.toInt() ?? 0,
      volumeBytes: volumeRaw,
      duration: (j['duration'] as num?)?.toInt() ?? 0,
      durationUnit: j['durationUnit'] as String? ?? 'DAY',
      location: j['location'] as String? ?? '',
      description: j['description'] as String? ?? '',
      dataType: (j['dataType'] as num?)?.toInt() ?? 1,
      supportTopUpType: (j['supportTopUpType'] as num?)?.toInt(),
      speed: j['speed'] as String?,
      fupPolicy: j['fupPolicy'] as String?,
      unlimited: unlimitedFlag || volumeRaw < 0,
      tier: j['tier'] as String?,
      provider: j['provider'] as String?,
    );
  }

  bool get isPlus => tier == 'plus';

  /// Customer-facing price in USD. Backend rounds to cents.
  double get priceUsd => price / 10000.0;
  double get retailUsd => priceUsd;

  /// Human-readable data label. Locale-aware "Sınırsız" / "Unlimited" is
  /// applied via [volumeLabelFor]; this getter falls back to English so old
  /// call sites keep working.
  String get volumeLabel {
    if (unlimited) return 'Unlimited';
    if (volumeBytes <= 0) return '—';
    final gb = volumeBytes / (1024 * 1024 * 1024);
    if (gb >= 1) return '${_trim(gb)} GB';
    final mb = volumeBytes / (1024 * 1024);
    return '${_trim(mb)} MB';
  }

  /// Sort key for "most data first" ordering — unlimited counts as the
  /// largest possible bucket so it always lands at the top.
  int get volumeSortKey => unlimited ? 1 << 62 : volumeBytes;

  static String _trim(double v) {
    if (v == v.roundToDouble()) return v.toInt().toString();
    return v.toStringAsFixed(1);
  }
}

enum OrderStatus { created, paid, provisioned, failed, refunded, unknown }

OrderStatus _orderStatus(String? s) {
  switch (s) {
    case 'CREATED':
      return OrderStatus.created;
    case 'PAID':
      return OrderStatus.paid;
    case 'PROVISIONED':
      return OrderStatus.provisioned;
    case 'FAILED':
      return OrderStatus.failed;
    case 'REFUNDED':
      return OrderStatus.refunded;
    default:
      return OrderStatus.unknown;
  }
}

class OrderCreatedResponse {
  final String orderId;
  final String transactionId;
  final int amountCents;
  final String currency;
  final String paymentIntentId;
  final String clientSecret;

  OrderCreatedResponse({
    required this.orderId,
    required this.transactionId,
    required this.amountCents,
    required this.currency,
    required this.paymentIntentId,
    required this.clientSecret,
  });

  factory OrderCreatedResponse.fromJson(Map<String, dynamic> j) =>
      OrderCreatedResponse(
        orderId: j['orderId'] as String,
        transactionId: j['transactionId'] as String,
        amountCents: (j['amountCents'] as num).toInt(),
        currency: j['currency'] as String,
        paymentIntentId: j['paymentIntentId'] as String,
        clientSecret: j['clientSecret'] as String,
      );
}

class OrderSummary {
  final String id;
  final OrderStatus status;
  final String? providerOrderNo;
  final int amountCents;
  final List<String> esimIds;
  final List<String> packageNames;
  final DateTime? createdAt;

  OrderSummary({
    required this.id,
    required this.status,
    required this.providerOrderNo,
    required this.amountCents,
    required this.esimIds,
    this.packageNames = const [],
    this.createdAt,
  });

  factory OrderSummary.fromJson(Map<String, dynamic> j) => OrderSummary(
        id: j['id'] as String,
        status: _orderStatus(j['status'] as String?),
        providerOrderNo: j['providerOrderNo'] as String?,
        amountCents: (j['amountCents'] as num).toInt(),
        createdAt:
            DateTime.tryParse(j['createdAt'] as String? ?? '')?.toLocal(),
        packageNames: ((j['items'] as List?) ?? const [])
            .map((item) => (item['packageName'] as String? ?? '').trim())
            .where((name) => name.isNotEmpty)
            .toList(),
        esimIds: ((j['esims'] as List?) ?? const [])
            .map((e) => (e as Map<String, dynamic>)['id'] as String)
            .toList(),
      );
}

class TopUpSummary {
  final String id;
  final String status;
  final String? providerOrderNo;
  final String? failedReason;

  TopUpSummary({
    required this.id,
    required this.status,
    this.providerOrderNo,
    this.failedReason,
  });

  factory TopUpSummary.fromJson(Map<String, dynamic> j) => TopUpSummary(
        id: j['id'] as String,
        status: j['status'] as String? ?? 'UNKNOWN',
        providerOrderNo: j['providerOrderNo'] as String?,
        failedReason: j['failedReason'] as String?,
      );
}

class Esim {
  final String id;
  final String provider;
  final String iccid;
  final String activationCode; // LPA:1$smdp$matching
  final String qrCodeUrl;
  final String? shortUrl;
  final String esimStatus;
  final String smdpStatus;
  final BigInt totalVolume;
  final BigInt orderUsage;
  final BigInt? remainVolume;
  final int? totalDuration;
  final String? durationUnit;
  final DateTime? expiredTime;
  final String? apn;

  Esim({
    required this.id,
    required this.provider,
    required this.iccid,
    required this.activationCode,
    required this.qrCodeUrl,
    required this.shortUrl,
    required this.esimStatus,
    required this.smdpStatus,
    required this.totalVolume,
    required this.orderUsage,
    required this.remainVolume,
    required this.totalDuration,
    required this.durationUnit,
    required this.expiredTime,
    required this.apn,
  });

  factory Esim.fromJson(Map<String, dynamic> j) => Esim(
        id: j['id'] as String,
        provider: j['provider'] as String? ?? 'ESIMACCESS',
        iccid: j['iccid'] as String,
        activationCode: j['activationCode'] as String,
        qrCodeUrl: j['qrCodeUrl'] as String,
        shortUrl: j['shortUrl'] as String?,
        esimStatus: j['esimStatus'] as String,
        smdpStatus: j['smdpStatus'] as String,
        totalVolume: BigInt.parse((j['totalVolume'] ?? '0').toString()),
        orderUsage: BigInt.parse((j['orderUsage'] ?? '0').toString()),
        remainVolume: j['remainVolume'] == null
            ? null
            : BigInt.parse(j['remainVolume'].toString()),
        totalDuration: (j['totalDuration'] as num?)?.toInt(),
        durationUnit: j['durationUnit'] as String?,
        expiredTime: j['expiredTime'] is String
            ? DateTime.tryParse(j['expiredTime'] as String)
            : null,
        apn: j['apn'] as String?,
      );

  bool get isReady => esimStatus != 'GOT_RESOURCE' || smdpStatus != 'RELEASED'
      ? true
      : true; // any state with activationCode is installable

  double get usagePercent {
    if (totalVolume == BigInt.zero) return 0;
    final used = orderUsage.toDouble();
    final total = totalVolume.toDouble();
    return (used / total).clamp(0.0, 1.0);
  }

  int? get daysLeft {
    if (expiredTime == null) return null;
    final diff = expiredTime!.difference(DateTime.now()).inHours;
    return (diff / 24).ceil();
  }
}
