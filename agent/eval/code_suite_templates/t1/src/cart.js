// Shopping cart totals.
export function subtotal(items) {
  return items.reduce((sum, it) => sum + it.price * it.qty, 0);
}

// Percent discount codes. SAVE10 = 10% off, SAVE25 = 25% off.
const CODES = { SAVE10: 10, SAVE25: 25 };

export function total(items, code, taxRate = 0.0825) {
  const sub = subtotal(items);
  const pct = CODES[code] ?? 0;
  const discounted = sub - pct;            // bug: subtracts the percent as dollars
  return Math.round(discounted * (1 + taxRate) * 100) / 100;
}
