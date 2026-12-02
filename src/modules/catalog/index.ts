import type { DatabaseSync } from "node:sqlite";

export interface Product {
  sku: string;
  name: string;
  price: number;
  category: string;
}

export class CatalogModule {
  constructor(private readonly db: DatabaseSync) {}

  list(storeId: string): Array<Product & { available: number }> {
    const rows = this.db.prepare(`
      SELECT p.sku, p.name, p.price, p.category,
        s.qty_on_hand - s.qty_reserved AS available
      FROM catalog_products p
      JOIN inv_stock s ON s.sku = p.sku
      WHERE s.store_id = ? ORDER BY p.name
    `).all(storeId);
    return rows.map((row) => ({
      sku: String(row.sku),
      name: String(row.name),
      price: Number(row.price),
      category: String(row.category),
      available: Number(row.available)
    }));
  }

  get(sku: string): Product | undefined {
    return this.db.prepare(
      "SELECT sku, name, price, category FROM catalog_products WHERE sku = ?"
    ).get(sku) as Product | undefined;
  }

  availability(sku: string, stores: string[]): Array<{ storeId: string; available: number }> {
    return this.db.prepare(`
      SELECT store_id AS storeId, qty_on_hand - qty_reserved AS available
      FROM inv_stock WHERE sku = ? AND store_id IN (${stores.map(() => "?").join(",")})
    `).all(sku, ...stores) as Array<{ storeId: string; available: number }>;
  }
}
