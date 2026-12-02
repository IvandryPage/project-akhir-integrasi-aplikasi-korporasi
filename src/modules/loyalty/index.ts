import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CloudEvent } from "../../messaging/bus.js";
import { calculateRewards } from "./rewards.js";

export class LoyaltyModule {
  constructor(private readonly db: DatabaseSync) {}

  processSale(event: CloudEvent): void {
    const data = event.data as { orderId: string; receiptNo: string; customerRef?: string | null; total: number };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const alreadyProcessed = this.db.prepare(
        "SELECT event_id FROM loy_processed_sales WHERE event_id = ?"
      ).get(event.id);
      if (alreadyProcessed) {
        this.db.exec("COMMIT");
        return;
      }
      const member = data.customerRef
        ? this.db.prepare("SELECT member_id FROM loy_members WHERE member_id = ?").get(data.customerRef) as { member_id: string } | undefined
        : undefined;
      if (member) {
        const rewards = calculateRewards(data.total);
        this.db.prepare("UPDATE loy_members SET points = points + ? WHERE member_id = ?")
          .run(rewards.pointsEarned, member.member_id);
        for (let n = 0; n < rewards.couponsEarned; n += 1) {
          this.db.prepare("INSERT INTO loy_coupons VALUES (?, ?, ?, ?)")
            .run(randomUUID(), member.member_id, data.orderId, data.receiptNo);
        }
      }
      this.db.prepare("INSERT INTO loy_processed_sales VALUES (?)").run(event.id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getMember(memberId: string): { memberId: string; points: number; coupons: number } | undefined {
    const member = this.db.prepare("SELECT member_id AS memberId, points FROM loy_members WHERE member_id = ?")
      .get(memberId) as { memberId: string; points: number } | undefined;
    if (!member) return undefined;
    const coupons = this.db.prepare("SELECT COUNT(*) AS count FROM loy_coupons WHERE member_id = ?")
      .get(memberId) as { count: number };
    return { ...member, coupons: coupons.count };
  }
}
