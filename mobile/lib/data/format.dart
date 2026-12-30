/// Formatting helpers for catalog-side values that come back from the
/// provider in English ("DAY", "HOUR") but need to render in the active
/// app locale.
library;

/// USD price format. Backend rounds up to cents (2 decimal places), so we
/// mirror that precision. Whole dollars drop the trailing `.00` for cleaner
/// reading.
///
///   7.67 → "$7.67"
///   0.45 → "$0.45"
///   10.0 → "$10"
///   1.50 → "$1.50"
String formatPriceUsd(double usd, {String prefix = r'$'}) {
  if (usd == usd.roundToDouble()) {
    return '$prefix${usd.toStringAsFixed(0)}';
  }
  return '$prefix${usd.toStringAsFixed(2)}';
}

/// "30 DAY" → "30 gün" / "30 days" (singular/plural in EN is folded into
/// "30 days" since English package counts always go above 1 in practice).
String formatDuration(num count, String unit, String locale) {
  final n = count.toString();
  final u = unit.toUpperCase();
  if (locale == 'tr') {
    switch (u) {
      case 'DAY':
        return '$n gün';
      case 'HOUR':
        return '$n saat';
      case 'MINUTE':
        return '$n dakika';
      case 'WEEK':
        return '$n hafta';
      case 'MONTH':
        return '$n ay';
      case 'YEAR':
        return '$n yıl';
    }
    return '$n ${unit.toLowerCase()}';
  }
  switch (u) {
    case 'DAY':
      return '$n days';
    case 'HOUR':
      return '$n hours';
    case 'MINUTE':
      return '$n minutes';
    case 'WEEK':
      return '$n weeks';
    case 'MONTH':
      return '$n months';
    case 'YEAR':
      return '$n years';
  }
  return '$n ${unit.toLowerCase()}';
}

/// Compact form used in tight UI: "30d" / "30 g" — both single-letter so it
/// doesn't wrap. We use "g" for Turkish (gün) and "d" for English.
String formatDurationShort(num count, String unit, String locale) {
  final n = count.toString();
  final u = unit.toUpperCase();
  final char = _shortChar(u, locale);
  return '$n$char';
}

String _shortChar(String upperUnit, String locale) {
  final tr = locale == 'tr';
  switch (upperUnit) {
    case 'DAY':
      return tr ? 'g' : 'd';
    case 'HOUR':
      return tr ? 's' : 'h';
    case 'MINUTE':
      return 'm';
    case 'WEEK':
      return tr ? 'h' : 'w';
    case 'MONTH':
      return tr ? 'ay' : 'mo';
    case 'YEAR':
      return tr ? 'y' : 'y';
  }
  return '';
}
