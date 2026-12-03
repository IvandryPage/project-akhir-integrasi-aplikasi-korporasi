import { randomUUID } from "node:crypto";
import type { Store, StoreConnection } from "../../db/store.js";
import type { CloudEvent } from "../../messaging/bus.js";
import { calculateRewards } from "./rewards.js";

export class LoyaltyModule {
  constructor(private readonly db: Store) {}

  async processSale(event: CloudEvent): Promise<void> {
    const data = event.data as { orderId: string; receiptNo: string; customerRef?: string | null; total: number };
    await this.db.transaction(async (tx) => {
      const alreadyProcessed = await tx.query(
        "SELECT event_id FROM loy_processed_sales WHERE event_id = ?"
      , [event.id]);
      if (alreadyProcessed.rowCount) return;
      const member = data.customerRef
        ? (await tx.query<{ member_id: string }>("SELECT member_id FROM loy_members WHERE member_id = ?", [data.customerRef])).rows[0]
        : undefined;
      if (member) {
        const rewards = calculateRewards(data.total);
        await tx.query("UPDATE loy_members SET points = points + ? WHERE member_id = ?",
          [rewards.pointsEarned, member.member_id]);
        for (let n = 0; n < rewards.couponsEarned; n += 1) {
          await tx.query("INSERT INTO loy_coupons VALUES (?, ?, ?, ?)",
            [randomUUID(), member.member_id, data.orderId, data.receiptNo]);
        }
      }
      await tx.query("INSERT INTO loy_processed_sales VALUES (?)", [event.id]);
    });
  }

  async getMember(memberId: string): Promise<{ memberId: string; points: number; coupons: number } | undefined> {
    const member = (await this.db.query<{ memberId: string; points: number }>(
      "SELECT member_id AS \"memberId\", points FROM loy_members WHERE member_id = ?", [memberId]
    )).rows[0];
    if (!member) return undefined;
    const coupons = (await this.db.query<{ count: number }>(
      "SELECT COUNT(*) AS count FROM loy_coupons WHERE member_id = ?", [memberId]
    )).rows[0];
    return { ...member, coupons: Number(coupons.count) };
  }
}
