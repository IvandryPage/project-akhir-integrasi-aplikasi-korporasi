import type { CatalogModule, Product } from "../../modules/catalog/index.js";

export interface SuggestedLine {
  product: Product;
  qty: number;
}

const productTerms = [
  { sku: "SKU-005546", terms: ["minyak goreng", "minyak"] },
  { sku: "SKU-700001", terms: ["tepung terigu", "terigu", "tepung"] },
  { sku: "SKU-700002", terms: ["gula pasir", "gula"] },
  { sku: "SKU-023057", terms: ["beras"] }
];

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class WhatsAppTranslator {
  constructor(private readonly catalog: CatalogModule) {}

  async suggest(text: string): Promise<SuggestedLine[]> {
    const messages = text.toLocaleLowerCase("id-ID")
      .split(/[,\n;]+|\b(?:dan|lalu)\b|&/u)
      .map((message) => message.replace(/[^\p{L}\p{N}]+/gu, " ").trim())
      .filter(Boolean);
    const quantities = new Map<string, number>();

    for (const message of messages) {
      for (const match of productTerms) {
        const terms = [...match.terms].sort((left, right) => right.length - left.length)
          .map(escapeRegex).join("|");
        const name = new RegExp(`\\b(?:${terms})\\b`, "i").exec(message);
        if (!name) continue;

        const beforeName = /(?:^|\s)(\d+)\s*(?:x|×)?\s*$/.exec(message.slice(0, name.index));
        const afterName = /^\s*(?:(?:x|×)\s*)?(?:sebanyak\s*)?(\d+)\b/.exec(message.slice(name.index + name[0].length));
        const quantity = Number(beforeName?.[1] ?? afterName?.[1] ?? 1);
        quantities.set(match.sku, (quantities.get(match.sku) || 0) + quantity);
        break;
      }
    }

    const suggestions = await Promise.all(productTerms.map(async ({ sku }) => {
      const product = await this.catalog.get(sku);
      const qty = quantities.get(sku);
      return product && qty ? { product, qty } : undefined;
    }));
    return suggestions.filter((line): line is SuggestedLine => line !== undefined);
  }
}
