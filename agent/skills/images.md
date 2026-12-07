---
name: images
description: Edit and convert images with Pillow: resize, crop, borders, text and watermarks, collages, format conversion, icons and favicons, transparency, batch processing (no AI image generation)
---
# Images

AI image generation is blocked for you (it would stall the GPU). Work with the images John gives you, or draw
simple graphics (shapes, type) with Pillow or SVG.

```python
from PIL import Image, ImageDraw, ImageFont, ImageOps

im = Image.open("photo.jpg"); im = ImageOps.exif_transpose(im)          # respect the camera's rotation
print(im.size, im.mode)
w = 800; im = im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)   # keep the aspect ratio
im = ImageOps.fit(im, (1080, 1080), Image.LANCZOS)                      # crop to fill a size (centered)
im = ImageOps.expand(im, border=20, fill="white")                       # border
d = ImageDraw.Draw(im)
font = ImageFont.truetype("C:/Windows/Fonts/segoeuib.ttf", 48)
d.text((40, 40), "Sale", font=font, fill="white", stroke_width=2, stroke_fill="black")
im.convert("RGB").save("out.jpg", quality=90)                           # JPEG has no alpha: convert first
im.save("out.png"); im.save("out.webp", quality=85)
im.save("favicon.ico", sizes=[(16, 16), (32, 32), (48, 48), (256, 256)])
```
- Transparent background from a plain white one: `px = im.convert("RGBA")`, then set alpha to 0 where all of
  R, G, B are above about 245 (numpy makes this fast).
- Collage/grid: make a blank canvas `Image.new("RGB", (W, H), "white")` and `paste()` each resized image.
- Batch: loop over `pathlib.Path(".").glob("*.jpg")` and write to a new folder; never overwrite John's originals.
- SVG to PNG: `python -m look logo.svg` (Chrome renders it).
- Then look at the result (read the PNG) and check its size: `Image.open(p).size`.
