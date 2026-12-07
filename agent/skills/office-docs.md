---
name: office-docs
description: Word (.docx), Excel (.xlsx) and PowerPoint (.pptx) files: create, edit, fill templates, formulas, charts, tables; check them rendered by Office
---
# Word, Excel and PowerPoint files

Toolbox Python has python-docx, openpyxl and python-pptx. Word, Excel and PowerPoint are installed, and
`python -m look <file>` renders a file through them into PNGs: always look at the result before saying it's done.

## Steps
1. Content: use what John gave you. Facts you don't have (prices, names, dates) become [placeholders]; say so.
2. Write a script `make_<thing>.py` that builds the file, run it, then `python -m look <file>` and read the PNGs.
3. Fix what looks wrong (overflowing text, cramped tables, empty cells, a chart with no labels) and look again.
4. Editing an existing file: copy it first (`cp a.docx a.orig.docx`), open the original with the library, change
   only what was asked, save, and look.

## Word (python-docx)
```python
from docx import Document
from docx.shared import Pt, Inches, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH

d = Document()                         # or Document("template.docx") to keep its styles
st = d.styles["Normal"]; st.font.name = "Calibri"; st.font.size = Pt(11)
for s in d.sections:
    s.left_margin = s.right_margin = Inches(1)
d.add_heading("Quarterly Report", level=1)
p = d.add_paragraph("Revenue grew ")
r = p.add_run("12%"); r.bold = True
p.add_run(" over the quarter.")
d.add_paragraph("First point", style="List Bullet")
d.add_paragraph("Step one", style="List Number")
t = d.add_table(rows=1, cols=3); t.style = "Light Grid Accent 1"
for cell, h in zip(t.rows[0].cells, ["Item", "Qty", "Price"]):
    cell.text = h
for row in [("Widget", "4", "$12.00")]:
    cells = t.add_row().cells
    for c, v in zip(cells, row):
        c.text = v
d.add_picture("chart.png", width=Inches(6))       # images: PNG/JPG
d.add_page_break()
d.save("report.docx")
```
- Replace text in a template and keep its formatting: change `run.text` inside `paragraph.runs`, not
  `paragraph.text` (that wipes the runs). Placeholders split across runs: join the runs' text, replace, put the
  result in the first run and empty the rest.
- Headers/footers: `d.sections[0].header.paragraphs[0].text = "..."`.
- To PDF: `python -m look report.docx` makes the PDF on the way (Word exports it); for a kept PDF, see the pdf skill.

## Excel (openpyxl)
```python
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.utils import get_column_letter

wb = Workbook(); ws = wb.active; ws.title = "Budget"
ws.append(["Month", "Income", "Expenses", "Net"])
for i, (m, inc, exp) in enumerate([("Jan", 5000, 3200), ("Feb", 5200, 3900)], start=2):
    ws.append([m, inc, exp, f"=B{i}-C{i}"])       # formulas as text starting with =
last = ws.max_row
ws.append(["Total", f"=SUM(B2:B{last})", f"=SUM(C2:C{last})", f"=SUM(D2:D{last})"])
for c in ws[1]:
    c.font = Font(bold=True, color="FFFFFF"); c.fill = PatternFill("solid", fgColor="305496")
for row in ws.iter_rows(min_row=2, min_col=2, max_col=4):
    for c in row:
        c.number_format = '"$"#,##0'
for col in range(1, 5):
    ws.column_dimensions[get_column_letter(col)].width = 14
ws.freeze_panes = "A2"
ch = BarChart(); ch.title = "Income vs expenses"; ch.y_axis.title = "USD"
ch.add_data(Reference(ws, min_col=2, max_col=3, min_row=1, max_row=last), titles_from_data=True)
ch.set_categories(Reference(ws, min_col=1, min_row=2, max_row=last))
ws.add_chart(ch, "F2")
wb.save("budget.xlsx")
```
- Use formulas for anything computed, so the sheet stays live. openpyxl doesn't calculate them: to check the
  numbers, `python -m look budget.xlsx` (Excel calculates and prints them), or compute the same thing in pandas.
- Reading: `load_workbook(p, data_only=True)` gives cached values (None for formulas never opened in Excel);
  pandas: `pd.read_excel(p, sheet_name=None)` for every sheet.
- Wide sheets print across pages; for the look check set `ws.page_setup.orientation = "landscape"` and
  `ws.page_setup.fitToWidth = 1; ws.sheet_properties.pageSetUpPr.fitToPage = True`.

## PowerPoint (python-pptx)
```python
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE

prs = Presentation(); prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)   # 16:9
s = prs.slides.add_slide(prs.slide_layouts[0])          # 0 title, 1 title+content, 5 title only, 6 blank
s.shapes.title.text = "Brazos Lawn Co."; s.placeholders[1].text = "2027 plan"
s = prs.slides.add_slide(prs.slide_layouts[1])
s.shapes.title.text = "Why us"
tf = s.placeholders[1].text_frame; tf.text = "Same-week service"
for line in ["Fixed prices", "Local crew"]:
    tf.add_paragraph().text = line
s = prs.slides.add_slide(prs.slide_layouts[5]); s.shapes.title.text = "Revenue"
cd = CategoryChartData(); cd.categories = ["Q1", "Q2", "Q3"]; cd.add_series("USD", (12000, 15500, 18200))
s.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(1), Inches(1.6), Inches(11), Inches(5.3), cd)
s.shapes.add_picture("photo.jpg", Inches(8), Inches(2), width=Inches(4))   # only images John gave you
prs.save("deck.pptx")
```
- One idea per slide, at most 5 bullets of a few words, text at least 18 pt. Check every slide with
  `python -m look deck.pptx --pages 30`: text must not overflow its box.
- Speaker notes: `s.notes_slide.notes_text_frame.text = "..."`.

## Reading files John gives you
- docx text: `"\n".join(p.text for p in Document(f).paragraphs)` (+ tables: `for t in d.tables: for r in t.rows: ...`).
- pptx text: every `shape.has_text_frame` on every slide.
- Old .doc/.xls/.ppt: open them with `python -m look` to see them, or convert with Office (see look.py's PowerShell).
