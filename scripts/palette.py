"""Extract top 4 dominant colors and hue bucket for a batch of images."""
import colorsys
import json
import sys
from PIL import Image


def classify_bucket(r, g, b):
    h, s, v = colorsys.rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)
    if s < 0.16 or v < 0.16:
        return 'neutral'
    deg = h * 360.0
    if deg < 18 or deg >= 335:
        return 'red'
    if deg < 45:
        return 'orange'
    if deg < 75:
        return 'yellow'
    if deg < 165:
        return 'green'
    if deg < 205:
        return 'cyan'
    if deg < 260:
        return 'blue'
    return 'purple'


def extract_one(path):
    with Image.open(path) as img:
        small = img.convert('RGB')
        small.thumbnail((96, 96))
        q = small.quantize(colors=5, method=Image.Quantize.MEDIANCUT)
        palette = q.getpalette() or []
        counts = sorted(q.getcolors() or [], key=lambda x: -x[0])
        colors = []
        best_bucket = 'neutral'
        best_score = -1.0
        for count, idx in counts[:4]:
            r, g, b = palette[idx * 3 : idx * 3 + 3]
            colors.append(f'#{r:02x}{g:02x}{b:02x}')
            _, s, v = colorsys.rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)
            # Prefer vivid mid-bright dominant colors for hue bucketing
            score = count * (0.35 + s * 1.4) * (0.4 + v)
            if score > best_score:
                best_score = score
                best_bucket = classify_bucket(r, g, b)
        return {'hex': colors, 'bucket': best_bucket}


def main():
    items = json.load(sys.stdin)
    out = {}
    for item in items:
        try:
            out[item['id']] = extract_one(item['path'])
        except Exception:
            out[item['id']] = None
    print(json.dumps(out))


if __name__ == '__main__':
    main()
