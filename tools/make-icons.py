#!/usr/bin/env python3
"""生成 Focus Reader 图标（只用标准库）：橙色圆角方块，中间一行被线框框住，上下两行半透明。
输出到 public/icons/：
  icon-1024.png / icon-512.png / icon-192.png   带透明边的 macOS 风格圆角图标（应用、Chrome）
  maskable-512.png / maskable-192.png           满版图标（系统自己裁圆角时用）
  apple-touch-icon.png                          Safari “添加到程序坞”用
  FocusReader.icns                              .app 用
  FocusReader.ico                               Windows 快捷方式用
"""
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib

S = 1024
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'icons')
TOP, BOTTOM = (0xF7, 0xA3, 0x4E), (0xE6, 0x6F, 0x1C)


def sdf_round_rect(px, py, cx, cy, hw, hh, r):
    qx = abs(px - cx) - (hw - r)
    qy = abs(py - cy) - (hh - r)
    return math.hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - r


def blend(buf, x, y, rgb, a):
    if a <= 0:
        return
    i = (y * S + x) * 4
    da = buf[i + 3] / 255
    oa = a + da * (1 - a)
    if oa <= 0:
        return
    for k in range(3):
        buf[i + k] = round((rgb[k] * a + buf[i + k] * da * (1 - a)) / oa)
    buf[i + 3] = round(oa * 255)


def shape(buf, box, sdf, color, alpha=1.0, ring=None):
    x0, y0, x1, y1 = box
    for y in range(max(0, y0), min(S, y1)):
        for x in range(max(0, x0), min(S, x1)):
            d = sdf(x + 0.5, y + 0.5)
            if ring is not None:
                d = abs(d) - ring / 2
            cov = min(1.0, max(0.0, 0.5 - d))
            if cov:
                c = color(y) if callable(color) else color
                blend(buf, x, y, c, cov * alpha)


def gradient(y):
    t = y / S
    return tuple(round(TOP[k] + (BOTTOM[k] - TOP[k]) * t) for k in range(3))


def draw(full_bleed):
    buf = bytearray(S * S * 4)
    if full_bleed:
        shape(buf, (0, 0, S, S), lambda x, y: -1, gradient)
    else:
        # 柔和的投影 + 824×824、圆角 185 的底板（macOS 图标规格）
        for y in range(80, 960):
            for x in range(80, 944):
                d = sdf_round_rect(x + 0.5, y + 0.5 - 12, 512, 512, 412, 412, 185)
                if d < 36:
                    blend(buf, x, y, (0, 0, 0), 0.20 * (1 - max(d, 0) / 36) ** 2)
        shape(buf, (100, 100, 924, 924), lambda x, y: sdf_round_rect(x, y, 512, 512, 412, 412, 185), gradient)
    white = (255, 255, 255)
    bar = lambda cx, cy, hw: (lambda x, y: sdf_round_rect(x, y, cx, cy, hw, 24, 24))
    shape(buf, (250, 310, 660, 376), bar(451, 342, 189), white, 0.5)       # 上一行
    shape(buf, (250, 480, 780, 546), bar(512, 512, 250), white, 1.0)       # 当前行
    shape(buf, (250, 650, 715, 716), bar(481, 682, 219), white, 0.5)       # 下一行
    shape(buf, (196, 424, 830, 602),                                     # 当前行的线框
          lambda x, y: sdf_round_rect(x, y, 512, 512, 298, 72, 44), white, 0.95, ring=16)
    return buf


def write_png(path, buf):
    raw = b''.join(b'\x00' + bytes(buf[y * S * 4:(y + 1) * S * 4]) for y in range(S))
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xFFFFFFFF)
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n')
        f.write(chunk(b'IHDR', struct.pack('>IIBBBBB', S, S, 8, 6, 0, 0, 0)))
        f.write(chunk(b'IDAT', zlib.compress(raw, 9)))
        f.write(chunk(b'IEND', b''))


def resize(src, dst, size):
    subprocess.run(['sips', '-z', str(size), str(size), src, '--out', dst], check=True, capture_output=True)


def main():
    os.makedirs(OUT, exist_ok=True)
    icon, full = os.path.join(OUT, 'icon-1024.png'), os.path.join(OUT, 'maskable-1024.png')
    write_png(icon, draw(False))
    write_png(full, draw(True))
    for size in (512, 192):
        resize(icon, os.path.join(OUT, f'icon-{size}.png'), size)
        resize(full, os.path.join(OUT, f'maskable-{size}.png'), size)
    resize(full, os.path.join(OUT, 'apple-touch-icon.png'), 180)
    os.remove(full)
    with tempfile.TemporaryDirectory() as tmp:
        iconset = os.path.join(tmp, 'FocusReader.iconset')
        os.makedirs(iconset)
        for base in (16, 32, 128, 256, 512):
            resize(icon, os.path.join(iconset, f'icon_{base}x{base}.png'), base)
            resize(icon, os.path.join(iconset, f'icon_{base}x{base}@2x.png'), base * 2)
        subprocess.run(['iconutil', '-c', 'icns', iconset, '-o', os.path.join(OUT, 'FocusReader.icns')], check=True)
        # Windows .ico：每个尺寸直接内嵌 PNG（Windows Vista 起都支持）
        images = []
        for size in (16, 24, 32, 48, 64, 128, 256):
            png = os.path.join(tmp, f'ico-{size}.png')
            resize(icon, png, size)
            images.append((size, open(png, 'rb').read()))
        write_ico(os.path.join(OUT, 'FocusReader.ico'), images)
    print('icons written to', os.path.normpath(OUT))


def write_ico(path, images):
    head = struct.pack('<HHH', 0, 1, len(images))
    offset = 6 + 16 * len(images)
    entries, data = b'', b''
    for size, png in images:
        dim = 0 if size >= 256 else size  # 0 表示 256
        entries += struct.pack('<BBBBHHII', dim, dim, 0, 0, 1, 32, len(png), offset + len(data))
        data += png
    with open(path, 'wb') as f:
        f.write(head + entries + data)


if __name__ == '__main__':
    sys.exit(main())
