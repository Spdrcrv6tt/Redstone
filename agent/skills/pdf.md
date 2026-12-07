---
name: pdf
description: Make PDFs (flyers, reports, invoices, letters, resumes) from HTML with Chrome; read, split, merge, fill or extract text and images from existing PDFs
---
# PDFs

## Making one: HTML + CSS, printed by headless Chrome
1. Write `page.html` with all CSS inline in a `<style>` block. Size the page in CSS:
```html
<style>
  @page { size: letter; margin: 0.5in; }          /* or A4, or 5.5in 8.5in; margin 0 for full-bleed art */
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }   /* keep background colours */
  body { font-family: "Segoe UI", Arial, sans-serif; font-size: 11pt; color: #1d1d1f; margin: 0; }
  h1 { font-size: 28pt; margin: 0 0 8pt; }
  .page { break-after: page; }                    /* one div per page for multi-page layouts */
  table { border-collapse: collapse; width: 100%; } td, th { padding: 4pt 6pt; border-bottom: 1px solid #ddd; }
</style>
```
2. Print it (Git Bash; full Windows paths):
```bash
"/c/Program Files/Google/Chrome/Application/chrome.exe" --headless=new --no-pdf-header-footer \
  --print-to-pdf="C:\\full\\path\\out.pdf" "file:///C:/full/path/page.html"
```
3. Check: `python -m look out.pdf` and read the PNGs. Count pages: a one-page flyer that spilled onto page 2 isn't
   done (shrink spacing or text). Check every word, number and phone number against what John gave you.
- Images: `<img src="photo.jpg">` relative to the HTML file works. No AI images (they're blocked); use John's
  images, simple shapes and type, or a clearly marked placeholder box.
- Fonts: system fonts only (Segoe UI, Arial, Georgia, Cambria, Consolas, Bahnschrift), or a local .ttf with
  `@font-face { src: url("Inter-Bold.ttf"); }` (Inter is in ~/.redstone/code/fonts).
- Design: one strong headline, a clear hierarchy, generous white space, 2 colours plus neutrals, aligned edges.
  No clip-art feel, no rainbow gradients, no em dashes in copy.

## Word or Excel to PDF
`python -m look file.docx` exports through Word on the way to its PNGs; to keep the PDF, run Office yourself:
```powershell
$w = New-Object -ComObject Word.Application; $w.Visible = $false
$d = $w.Documents.Open("C:\full\path\file.docx"); $d.ExportAsFixedFormat("C:\full\path\file.pdf", 17); $d.Close(0); $w.Quit()
```

## Existing PDFs (toolbox: pypdf, pymupdf)
```python
import pymupdf                                    # text, images, rendering
doc = pymupdf.open("in.pdf")
text = "\n".join(page.get_text() for page in doc)            # plain text
for i, page in enumerate(doc):                                 # tables: page.find_tables()
    for t in page.find_tables():
        print(t.extract())
doc[0].get_pixmap(dpi=120).save("p1.png")                     # look at a page

from pypdf import PdfReader, PdfWriter                         # split, merge, rotate, forms
w = PdfWriter()
for f in ["a.pdf", "b.pdf"]:
    for p in PdfReader(f).pages:
        w.add_page(p)
w.write("merged.pdf")
r = PdfReader("form.pdf"); print(r.get_fields())              # fill a form:
w = PdfWriter(clone_from="form.pdf"); w.update_page_form_field_values(w.pages[0], {"Name": "Dana"}, auto_regenerate=False); w.write("filled.pdf")
```
- Scanned PDFs have no text layer (get_text() is empty): render the page to PNG and read it yourself.
