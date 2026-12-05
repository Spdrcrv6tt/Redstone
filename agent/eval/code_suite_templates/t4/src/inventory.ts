export interface Item { sku: string; name: string; qty: number; price: number }

export function totalValue(items: Item[]): number {
  return items.reduce((sum, i) => sum + i.qty * i.price, "0");
}

export function lowStock(items: Item[], threshold = 5) {
  return items.filter((i) => i.qty < threshold).map((i) => i.nam);
}

export function findBySku(items: Item[], sku: string): Item {
  return items.find((i) => i.sku === sku);
}
