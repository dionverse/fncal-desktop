"""Generate the FnCal Desktop app/tray icons (no external assets)."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
ASSETS.mkdir(exist_ok=True)


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def make_icon(size=512):
    s = 4
    W = size * s
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))

    # Soft gradient rounded square.
    grad = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    px = grad.load()
    c1, c2 = (49, 113, 224), (99, 102, 241)
    for y in range(W):
        for x in range(W):
            t = min(1.0, max(0.0, (x * 0.45 + y * 0.55) / W))
            c = lerp(c1, c2, t)
            px[x, y] = (c[0], c[1], c[2], 255)
    mask = Image.new("L", (W, W), 0)
    md = ImageDraw.Draw(mask)
    r = int(W * 0.225)
    md.rounded_rectangle((0, 0, W - 1, W - 1), radius=r, fill=255)
    img.paste(grad, (0, 0), mask)

    d = ImageDraw.Draw(img)
    # Subtle inner highlight at the top of the tile.
    hi = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hi)
    hd.ellipse((-W * 0.15, -W * 0.62, W * 1.15, W * 0.35), fill=(255, 255, 255, 28))
    img = Image.alpha_composite(img, Image.composite(hi, Image.new("RGBA", (W, W), (0, 0, 0, 0)), mask))
    d = ImageDraw.Draw(img)

    # Shadow under the calendar page.
    shadow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    left, top, right, bottom = int(W * 0.175), int(W * 0.245), int(W * 0.825), int(W * 0.85)
    sd.rounded_rectangle((left, top + int(W * 0.035), right, bottom + int(W * 0.035)), radius=int(W * 0.11), fill=(12, 30, 95, 95))
    shadow = shadow.filter(ImageFilter.GaussianBlur(int(W * 0.025)))
    img = Image.alpha_composite(img, shadow)
    d = ImageDraw.Draw(img)

    # Calendar page with a pale header strip.
    page = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    pd = ImageDraw.Draw(page)
    pd.rounded_rectangle((left, top, right, bottom), radius=int(W * 0.105), fill=(255, 255, 255, 255))
    header_h = int(W * 0.155)
    pd.rectangle((left, top, right, top + header_h), fill=(232, 239, 255, 255))
    # Restore rounded corners at the very top after the header strip overlay.
    pd.rounded_rectangle((left, top, right, top + int(W * 0.2)), radius=int(W * 0.105), fill=(232, 239, 255, 255))
    pd.rectangle((left, top + header_h, right, top + int(W * 0.2)), fill=(255, 255, 255, 255))
    pmask = Image.new("L", (W, W), 0)
    pmd = ImageDraw.Draw(pmask)
    pmd.rounded_rectangle((left, top, right, bottom), radius=int(W * 0.105), fill=255)
    page.putalpha(pmask)
    img = Image.alpha_composite(img, page)
    d = ImageDraw.Draw(img)

    # Binder rings.
    ring_w = int(W * 0.055)
    for cx in (int(W * 0.365), int(W * 0.635)):
        x0, x1 = cx - ring_w // 2, cx + ring_w // 2
        d.rounded_rectangle((x0, int(top - W * 0.055), x1, int(top + W * 0.105)), radius=ring_w // 2, fill=(25, 45, 125, 255))
        d.rounded_rectangle((x0 + int(ring_w * 0.2), int(top - W * 0.055 + ring_w * 0.2), x1 - int(ring_w * 0.2), int(top + W * 0.105 - ring_w * 0.2)), radius=ring_w // 3, fill=(88, 112, 245, 255))

    # Check mark in the lower area.
    cx, cy = W * 0.5, W * 0.585
    pts = [(W * 0.375, cy + W * 0.005), (W * 0.47, cy + W * 0.095), (W * 0.635, cy - W * 0.085)]
    lw = int(W * 0.065)
    for i in range(len(pts) - 1):
        d.line([pts[i], pts[i + 1]], fill=(61, 99, 240, 255), width=lw)
        for p in (pts[i], pts[i + 1]):
            d.ellipse((p[0] - lw / 2, p[1] - lw / 2, p[0] + lw / 2, p[1] + lw / 2), fill=(61, 99, 240, 255))

    return img.resize((size, size), Image.Resampling.LANCZOS)


icon = make_icon(512)
icon.save(ASSETS / "icon.png")
icon.resize((256, 256), Image.Resampling.LANCZOS).save(ASSETS / "icon-256.png")
icon.resize((128, 128), Image.Resampling.LANCZOS).save(ASSETS / "icon-128.png")
icon.resize((64, 64), Image.Resampling.LANCZOS).save(ASSETS / "icon-64.png")
icon.resize((32, 32), Image.Resampling.LANCZOS).save(ASSETS / "tray.png")
icon.resize((16, 16), Image.Resampling.LANCZOS).save(ASSETS / "tray-16.png")
icon.save(ASSETS / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("icons generated")
