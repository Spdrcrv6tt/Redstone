---
name: data-charts
description: Analyse data (CSV, Excel, JSON, logs) with pandas and make clear charts with matplotlib; totals, grouping, cleaning, joins, reports
---
# Data and charts

## Steps
1. Load and look before computing: shape, column names, dtypes, a few rows, missing values.
```python
import pandas as pd
df = pd.read_csv("sales.csv")            # read_excel(p, sheet_name=None) for every sheet; read_json; read_parquet
print(df.shape); print(df.dtypes); print(df.head()); print(df.isna().sum())
```
2. Clean on purpose: parse dates (`pd.to_datetime(df.date, errors="coerce")`), strip text, convert numbers
   (`pd.to_numeric(df.x.str.replace(r"[$,]", "", regex=True), errors="coerce")`). Say how many rows you dropped.
3. Compute with pandas, not by hand. Print the result table; check one number another way (a plain sum, a
   filter and count) before you report it.
```python
df["date"] = pd.to_datetime(df["date"], errors="coerce")   # CSV dates load as text: parse before resampling
df["revenue"] = df.units * df.unit_price
by = df.groupby("region", as_index=False)["revenue"].sum().sort_values("revenue", ascending=False)
monthly = df.set_index("date").resample("MS")["revenue"].sum()
```
4. Write outputs exactly in the format asked (json.dump with indent, to_csv(index=False), to_excel).

## Charts (matplotlib)
```python
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

fig, ax = plt.subplots(figsize=(8, 4.5), dpi=150)
ax.plot(monthly.index, monthly.values, color="#1f6feb", linewidth=2)
ax.set_title("Revenue by month", loc="left", fontsize=13, fontweight="bold")
ax.set_xlabel(""); ax.set_ylabel("USD")
ax.yaxis.set_major_formatter(matplotlib.ticker.StrMethodFormatter("${x:,.0f}"))
ax.spines[["top", "right"]].set_visible(False); ax.grid(axis="y", alpha=0.3)
fig.tight_layout(); fig.savefig("revenue.png")
```
- Pick the form: change over time = line; compare categories = horizontal bar, sorted; parts of a whole (2 to 5
  parts) = stacked bar, not pie; relationship = scatter; distribution = histogram.
- Every chart: a title that says what it shows, labelled axes with units, readable tick labels (rotate or use
  horizontal bars for long names), no 3D, no rainbow colours (one colour, or one per series from a calm palette).
- Then read the PNG and check it: labels not overlapping, numbers right, nothing cut off.

## Big files
Over a few hundred MB: read only the columns you need (`usecols=`), in chunks (`chunksize=`), or with DuckDB
(`pip install duckdb`; SQL straight on the CSV). Heavy jobs (over 4 GB of RAM) go through the hub.
