import sys
from PIL import Image, ImageOps

def main():
    if len(sys.argv) < 4:
        sys.exit(2)
    src, dst, max_edge = sys.argv[1], sys.argv[2], int(sys.argv[3])
    with Image.open(src) as img:
        img = ImageOps.exif_transpose(img)
        if img.mode not in ("RGB", "RGBA"):
            img = img.convert("RGB")
        img.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
        img.save(dst, format="WEBP", quality=82, method=4)

if __name__ == "__main__":
    main()
