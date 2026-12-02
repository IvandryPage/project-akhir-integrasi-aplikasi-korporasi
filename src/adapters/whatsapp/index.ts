import type { CatalogModule, Product } from "../../modules/catalog/index.js";

export interface SuggestedLine {
  product: Product;
  qty: number;
}

export class WhatsAppTranslator {
  constructor(private readonly catalog: CatalogModule) {}

  suggest(text: string): SuggestedLine[] {
    const normalized = text.toLocaleLowerCase("id-ID");
    const products = [
      this.catalog.get("SKU-005546"),
      this.catalog.get("SKU-700001"),
      this.catalog.get("SKU-700002"),
      this.catalog.get("SKU-023057")
    ].filter((product): product is Product => Boolean(product));
    const terms: Array<{ matches: string[]; sku: string }> = [
      { matches: ["minyak", "goreng"], sku: "SKU-005546" },
      { matches: ["terigu", "tepung"], sku: "SKU-700001" },
      { matches: ["gula"], sku: "SKU-700002" },
      { matches: ["beras"], sku: "SKU-023057" }
    ];
    const suggestions: SuggestedLine[] = [];
    for (const term of terms) {
      if (!term.matches.some((word) => normalized.includes(word))) continue;
      const product = products.find((candidate) => candidate.sku === term.sku);
      if (!product) continue;
      const qtyMatch = new RegExp(`(?:${term.matches.join("|")})\\s*(\\d+)`, "i").exec(normalized);
      suggestions.push({ product, qty: Math.max(1, Number(qtyMatch?.[1] ?? 1)) });
    }
    return suggestions;
  }
}
