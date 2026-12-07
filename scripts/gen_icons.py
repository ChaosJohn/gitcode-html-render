#!/usr/bin/env python3
"""生成扩展图标（无第三方依赖，纯 zlib/struct 手写 PNG）。

图形：深色圆角底 + 顶部“标签栏”色带 + 三个圆点 + 地址条 + 内容页文字行。
运行：python3 scripts/gen_icons.py
"""

import struct
import zlib
from pathlib import Path

S = 128
OUT = Path(__file__).resolve().parent.parent / "extension" / "icons"

BG = (30, 41, 59, 255)        # slate-800
TOPBAR = (51, 65, 85, 255)    # slate-700
DOT = (148, 163, 184, 255)    # slate-400
BAR = (241, 245, 249, 255)    # slate-100
PAGE = (255, 255, 255, 255)
LINE = (203, 213, 225, 255)   # slate-300


def new_canvas():
    return [[(0, 0, 0, 0) for _ in range(S)] for _ in range(S)]


def put(img, x, y, c):
    if 0 <= x < S and 0 <= y < S:
        img[y][x] = c


def rounded_rect(img, x0, y0, x1, y1, c, r):
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            dx = dy = 0
            if x < x0 + r and y < y0 + r:
                dx, dy = x0 + r - x, y0 + r - y
            elif x > x1 - r and y < y0 + r:
                dx, dy = x - (x1 - r), y0 + r - y
            elif x < x0 + r and y > y1 - r:
                dx, dy = x0 + r - x, y - (y1 - r)
            elif x > x1 - r and y > y1 - r:
                dx, dy = x - (x1 - r), y - (y1 - r)
            else:
                put(img, x, y, c)
                continue
            if dx * dx + dy * dy <= r * r:
                put(img, x, y, c)


def rect(img, x0, y0, x1, y1, c):
    rounded_rect(img, x0, y0, x1, y1, c, 0)


def circle(img, cx, cy, r, c):
    for y in range(cy - r, cy + r + 1):
        for x in range(cx - r, cx + r + 1):
            if (x - cx) ** 2 + (y - cy) ** 2 <= r * r:
                put(img, x, y, c)


def draw_browser_icon():
    img = new_canvas()
    rounded_rect(img, 0, 0, 127, 127, BG, 24)          # 底
    rounded_rect(img, 0, 0, 127, 36, TOPBAR, 24)       # 顶部标签栏色带
    rect(img, 0, 24, 127, 36, TOPBAR)                  # 压平色带下缘的圆角
    for i, cx in enumerate((22, 40, 58)):              # 三个“标签页”圆点
        circle(img, cx, 18, 6, DOT)
    rounded_rect(img, 14, 44, 113, 64, BAR, 8)         # 地址条
    rounded_rect(img, 14, 72, 113, 113, PAGE, 8)       # 内容页
    rect(img, 26, 82, 101, 88, LINE)                   # 文字行 1
    rect(img, 26, 94, 81, 100, LINE)                   # 文字行 2
    return img


def resize_avg(img, n):
    """盒子平均降采样 128 -> n"""
    out = [[(0, 0, 0, 0)] * n for _ in range(n)]
    step = S / n
    for ty in range(n):
        for tx in range(n):
            x0, x1 = int(tx * step), max(int((tx + 1) * step), int(tx * step) + 1)
            y0, y1 = int(ty * step), max(int((ty + 1) * step), int(ty * step) + 1)
            r = g = b = a = cnt = 0
            for y in range(y0, y1):
                for x in range(x0, x1):
                    pr, pg, pb, pa = img[y][x]
                    r += pr; g += pg; b += pb; a += pa; cnt += 1
            out[ty][tx] = (round(r / cnt), round(g / cnt), round(b / cnt), round(a / cnt))
    return out


def png_bytes(img):
    h = len(img)
    w = len(img[0])
    raw = b"".join(b"\x00" + bytes(px for row_px in row for px in row_px) for row in img)

    def chunk(typ, data):
        return (
            struct.pack(">I", len(data))
            + typ
            + data
            + struct.pack(">I", zlib.crc32(typ + data) & 0xFFFFFFFF)
        )

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    base = draw_browser_icon()
    for size in (16, 48, 128):
        img = base if size == 128 else resize_avg(base, size)
        path = OUT / f"icon{size}.png"
        path.write_bytes(png_bytes(img))
        print(f"写入 {path}")


if __name__ == "__main__":
    main()
