"""Re-encode a captured JPEG as WebP, exactly as the Flask app's _to_webp does.

    python image_cli.py < photo.jpg > photo.webp

Reads JPEG bytes on stdin; writes WebP bytes (quality 80, method 4, RGB, no metadata) to stdout.
Exits non-zero if Pillow is missing or the image cannot be read; the caller then keeps the JPEG.
"""
import io
import sys


def main():
    try:
        from PIL import Image
    except ImportError:
        sys.stderr.write("Pillow is not installed\n")
        return 3
    try:
        data = sys.stdin.buffer.read()
        with Image.open(io.BytesIO(data)) as im:
            im = im.convert("RGB")  # drops alpha and EXIF/ICC metadata
            out = io.BytesIO()
            im.save(out, "WEBP", quality=80, method=4)
    except Exception as exc:  # noqa: BLE001
        sys.stderr.write(f"{type(exc).__name__}: {exc}\n")
        return 1
    sys.stdout.buffer.write(out.getvalue())
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
