"""Makes the app, tray and installer icons from assets/logo.png. Needs Pillow, NumPy and SciPy."""
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage as nd

src = Image.open('assets/logo.png').convert('RGB')
a = np.asarray(src).astype(int)

# The logo sits on white. Its shape is the largest coloured area, holes filled.
found, _ = nd.label(a.max(2) - a.min(2) > 14)
shape = nd.binary_fill_holes(found == 1 + np.argmax(np.bincount(found.ravel())[1:]))
soft = nd.gaussian_filter(nd.binary_erosion(shape, iterations=3).astype(float), 1.6)  # inside the pale fringe
alpha = (np.clip((soft - .2) / .6, 0, 1) * 255).astype('uint8')
ys, xs = np.where(alpha > 0)
big = src.copy(); big.putalpha(Image.fromarray(alpha))
big = big.crop((xs.min(), ys.min(), xs.max() + 1, ys.max() + 1))

def at(size, pad=0.02):
    n = round(size * (1 - 2 * pad)); im = Image.new('RGBA', (size, size))
    im.paste(big.resize((n, n), Image.LANCZOS), ((size - n) // 2,) * 2); return im

def small(size):
    """Up to 32 px the detail turns to mush, so draw the same idea with fewer, bolder parts."""
    k = 8; S = size * k; u = S / 32
    y = np.linspace(0, 1, S)[:, None, None]
    top, low = np.array([168, 72, 250]), np.array([62, 12, 140])
    im = Image.fromarray(np.broadcast_to(top + (low - top) * y, (S, S, 3)).astype('uint8').copy()).convert('RGBA')
    d = ImageDraw.Draw(im); w = 3 * u
    for cx in (0, 1):
        for cy in (0, 1):  # corner brackets
            part = Image.new('L', (S, S)); p = ImageDraw.Draw(part)
            p.rounded_rectangle((5 * u, 5 * u, 27 * u, 27 * u), 5 * u, outline=255, width=round(w))
            p.rectangle((11.5 * u, 0, S, S), fill=0); p.rectangle((0, 11.5 * u, S, S), fill=0)
            if cx: part = part.transpose(Image.FLIP_LEFT_RIGHT)
            if cy: part = part.transpose(Image.FLIP_TOP_BOTTOM)
            im.paste((255, 255, 255, 255), mask=part)
    d.rounded_rectangle((10 * u, 11 * u, 22 * u, 21 * u), 2.4 * u, fill=(244, 234, 255))
    if size > 24:
        d.polygon([(11.6 * u, 19.6 * u), (15 * u, 15 * u), (18.4 * u, 19.6 * u)], fill=(124, 40, 220))
        d.ellipse((17.6 * u, 12.8 * u, 20 * u, 15.2 * u), fill=(176, 80, 250))
    m = Image.new('L', (S, S)); ImageDraw.Draw(m).rounded_rectangle((0, 0, S - 1, S - 1), 8.5 * u, fill=255)
    im.putalpha(m); return im.resize((size, size), Image.LANCZOS)

at(512).save('assets/icon.png', optimize=True)
small(32).save('assets/tray.png')
sizes = [small(n) for n in (16, 20, 24, 32)] + [at(n) for n in (40, 48, 64, 128, 256)]
sizes[-1].save('assets/icon.ico', format='ICO', sizes=[i.size for i in sizes], append_images=sizes[:-1])
