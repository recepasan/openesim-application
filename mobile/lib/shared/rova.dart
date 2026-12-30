import 'package:flutter/material.dart';
import 'package:country_flags/country_flags.dart';

Widget routeFlag(String code, {double size = 32}) => code.length == 2
    ? ClipOval(
        child: CountryFlag.fromCountryCode(code, width: size, height: size))
    : Icon(Icons.public, size: size);

class RovaArt extends CustomPainter {
  const RovaArt(this.logo);
  final bool logo;
  @override
  void paint(Canvas c, Size s) {
    c.scale(s.width / (logo ? 42 : 160), s.height / (logo ? 36 : 104));
    final ink = Paint()..color = const Color(0xff235bfa);
    if (logo) {
      final wing = Path()
        ..moveTo(1, 19)
        ..lineTo(17, 3)
        ..quadraticBezierTo(19, 1, 22, 1)
        ..lineTo(34, 1)
        ..lineTo(16, 19)
        ..quadraticBezierTo(13, 22, 10, 22)
        ..lineTo(2, 22)
        ..quadraticBezierTo(-1, 22, 1, 19);
      c.drawPath(wing, ink);
      c.translate(42, 35);
      c.scale(-1, -1);
      c.drawPath(wing, ink);
      return;
    }
    final line = Path()
      ..moveTo(6, 29)
      ..cubicTo(48, -1, 90, 31, 63, 39)
      ..cubicTo(31, 48, 46, -5, 110, 31)
      ..cubicTo(174, 67, 112, 91, 88, 83)
      ..cubicTo(57, 73, 99, 46, 117, 44);
    for (final m in line.computeMetrics()) {
      for (double x = 0; x < m.length; x += 9) {
        c.drawPath(
            m.extractPath(x, x + 4),
            Paint()
              ..style = PaintingStyle.stroke
              ..strokeWidth = 1.45
              ..color = const Color(0xff739aff));
      }
    }
    c.drawPath(
        Path()
          ..moveTo(91, 33)
          ..lineTo(146, 6)
          ..lineTo(123, 60)
          ..lineTo(115, 41)
          ..close(),
        ink);
    c.drawPath(
        Path()
          ..moveTo(115, 41)
          ..lineTo(146, 6)
          ..lineTo(123, 60)
          ..close(),
        Paint()..color = const Color(0xff113699));
    c.drawPath(
        Path()
          ..moveTo(121, 41)
          ..lineTo(146, 6)
          ..lineTo(147, 53)
          ..close(),
        Paint()..color = const Color(0xff5889ff));
  }

  @override
  bool shouldRepaint(RovaArt old) => old.logo != logo;
}
