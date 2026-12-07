---
name: pcb-art
description: PCB business cards, badges, coasters, art boards with no electronics (KiCad 10): copper, gold, mask, silkscreen, text, QR codes, logos, DRC, renders, Gerbers for JLCPCB
---
# PCB art boards

Use the `pcbart` kit (toolbox Python: `import pcbart`). It is tested: text becomes polygons with real letter holes,
back-side art is mirrored for you, and `save()` refuses a board whose art runs off the edge or is too thin to print.
Don't write your own font, polygon or KiCad-file code.

## Steps
1. Collect the content from John's message: every name, number, address and line of text, spelled exactly as he
   wrote it. Don't add job titles, taglines, slogans or websites he didn't give you. Decoration (traces, patterns,
   shapes) is your call.
2. Make a project folder: `<name>/board.py` (the generator), output in `<name>/out/`.
3. Write board.py in two stages: first the outline and the main text only; run it, look at the render; then add the
   art. Keep it under about 120 lines.
4. Run it: `python board.py`. It saves, runs DRC and renders. Fix every problem it reports (it says what and where).
5. Read BOTH renders (`out/<name>_front.png`, `out/<name>_back.png`). Check: every text line present and spelled
   exactly as given; nothing touching the edge; letters with holes (o, e, a, 0, 8) show their holes; the back reads
   correctly (not mirrored); nothing overlaps. If anything is off, fix it and render again.
6. When it's right: `b.gerbers(path)` writes `out/<name>_gerbers.zip`. Never order boards without asking John.

## Template (a US business card)
```python
from pcbart import Board

W, H = 88.9, 50.8                       # US card. EU 85 x 55. Credit card 85.6 x 54 (corner 3.2).
b = Board(W, H, corner=3.0, mask="Black", silk="White", finish="ENIG", thickness=1.0)
M = 6.0                                 # margin from the edge for text

# Front: name, company, contact
name = b.text("Dana Whitfield", cap=3.4, weight="Bold")
b.add(b.place(name, left=M, top=M), "silk", label="name")
co = b.text("BRAZOS ROBOTICS", cap=1.4, weight="SemiBold", tracking=0.18)
b.add(b.place(co, left=M, top=M + 6.5), "gold", label="company")
for i, line in enumerate(["979-555-0187", "dana@example.com"]):
    b.add(b.place(b.text(line, cap=1.7), left=M, bottom=H - M - 4.2 * (1 - i)), "silk", label=line)

# Art: gold traces ending in round pads
for k in range(5):
    y = 8 + 3.2 * k
    b.add(b.line([(58, y), (70 - k, y), (74, y + 4), (W - M, y + 4)], width=0.4), "gold", label=f"trace{k}")
    b.add(b.circle(W - M, y + 4, 0.8), "gold", label=f"pad{k}")

# Back: drawn as seen from the back (pcbart mirrors it)
logo = b.text("Brazos Robotics", cap=4, weight="Bold")
b.add(b.place(logo, center_x=W / 2, center_y=H / 2), "gold", side="back", label="back logo")

p = "out/card.kicad_pcb"
print(b.save(p))           # raises with a list of problems if art is off the edge or too thin
print(b.drc(p))            # want errors 0
print(b.render(p))         # then read both PNGs
```

## Kit reference
- `Board(width, height, corner=3.0, mask="Black", silk="White", finish="ENIG", thickness=1.0, outline=None)`.
  mask: Green, Red, Blue, Purple, Black, White, Yellow. silk: White or Black. finish: ENIG (gold) or HASL (silver).
  `outline=` any shapely polygon for a custom shape (corner cut, tab, circle).
- Finishes for `b.add(shape, finish, side="front"|"back", label=...)`:
  - `silk`: printed ink. Crisp, cheap. Min line 0.15 mm, text cap at least 1.0 mm.
  - `gold`: exposed copper (ENIG gold). The showpiece; use it for one or two elements, not everything.
  - `copper`: copper under the mask: a subtle tone-on-tone version of the mask colour. Good for big patterns.
  - `bare`: mask opened, no copper: bare FR4 shows (pale, translucent). Good for windows and accents.
  Silk can't sit on gold or bare areas (the fab clips it); keep them apart (check() tells you).
- Shapes (all in mm, y down, origin top-left): `b.text(s, cap=2.0, font="Inter", weight="Regular"|"Medium"|
  "SemiBold"|"Bold", tracking=0.0)`, `b.place(g, left|right|center_x=, top|bottom|center_y|baseline=)`,
  `b.size(g)` -> (w, h), `b.line(points, width, cap="round")`, `b.circle(x, y, r)`, `b.ring(x, y, r_out, r_in)`,
  `b.rect(x, y, w, h, r=0)`, `b.qr(data, size_mm, x, y)`, `b.trace_image(png, width_mm, threshold=128)`.
  Combine with shapely: `a.union(b)`, `a.difference(b)` (cut text out of a gold block for reversed-out type),
  `shapely.affinity.rotate(g, 90, origin=(x, y))`.
- Fonts: Inter is always there. Others by file name from C:\Windows\Fonts: `font="bahnschrift"` (techy),
  `font="consola"` (mono), `font="segoeui"`, `font="arialbd"`; or a full .ttf path.
- Fit text to a width: make it, check `b.size(g)[0]`, and scale `cap` down if it's too wide.
- `b.check()` lists problems without saving; `b.save(p, force=True)` saves anyway (only for a deliberate choice).

## Design that looks good
- Hierarchy: one big thing (the name or logo), one medium (company), small details (contact). Two sizes of text
  besides the name, at most.
- Margins of 5 to 6 mm; align text to one left edge; leave real empty space. Don't fill every corner.
- Good combos: black mask + ENIG gold + white silk (classic); white mask + black silk + gold; green or purple mask +
  gold traces; blue mask + white silk + bare-FR4 windows.
- Circuit-style art: 0.3 to 0.5 mm traces at 45-degree bends, pads 1.2 to 1.6 mm, even spacing. Keep it to one
  zone of the card so the text breathes.
- QR codes: 12 to 16 mm, on silk or gold, with a 1 mm quiet zone of empty mask around them.

## Existing boards
If the folder already has a board or notes (CLAUDE.md, README, memory notes), read them first and keep what they
protect. For example, John's DeoxyCard has a braille line that must never be changed.
