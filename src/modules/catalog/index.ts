import type { Store } from "../../db/store.js";

export interface Product extends Record<string, unknown> {
  sku: string;
  name: string;
  price: number;
  category: string;
}

export class CatalogModule {
  constructor(private readonly db: Store) {}

  async list(storeId: string): Promise<Array<Product & { available: number }>> {
    const { rows } = await this.db.query(`
      SELECT p.sku, p.name, p.price, p.category,
        s.qty_on_hand - s.qty_reserved AS available
      FROM catalog_products p
      JOIN inv_stock s ON s.sku = p.sku
      WHERE s.store_id = ? ORDER BY p.name
    `, [storeId]);
    return rows.map((row) => ({
      sku: String(row.sku),
      name: String(row.name),
      price: Number(row.price),
      category: String(row.category),
      available: Number(row.available)
    }));
  }

  async get(sku: string): Promise<Product | undefined> {
    const { rows } = await this.db.query<Product>(
      "SELECT sku, name, price, category FROM catalog_products WHERE sku = ?", [sku]);
    return rows[0];
  }

  async availability(sku: string, stores: string[]): Promise<Array<{ storeId: string; available: number }>> {
    if (stores.length === 0) return [];
    const { rows } = await this.db.query<{ storeId: string; available: number }>(`
      SELECT store_id AS "storeId", qty_on_hand - qty_reserved AS available
      FROM inv_stock WHERE sku = ? AND store_id IN (${stores.map(() => "?").join(",")})
    `, [sku, ...stores]);
    return rows;
  }
}
