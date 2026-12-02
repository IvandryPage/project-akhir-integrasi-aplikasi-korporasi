export type OrderStatus =
  | "PENDING_STOCK"
  | "CREATED"
  | "PAY_AT_STORE"
  | "PAID"
  | "PICKING"
  | "PARTIAL"
  | "READY"
  | "POSTED_TO_POS"
  | "COMPLETED"
  | "REFUND"
  | "CANCELLED";

const transitions: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING_STOCK: ["CREATED", "CANCELLED"],
  CREATED: ["PENDING_STOCK", "PAID", "PAY_AT_STORE", "CANCELLED"],
  PAY_AT_STORE: ["PICKING", "CANCELLED"],
  PAID: ["PICKING", "CANCELLED"],
  PICKING: ["READY", "PARTIAL", "CANCELLED"],
  PARTIAL: ["READY", "REFUND"],
  READY: ["POSTED_TO_POS"],
  POSTED_TO_POS: ["COMPLETED"],
  COMPLETED: [],
  REFUND: [],
  CANCELLED: []
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return transitions[from].includes(to);
}

export function transition(from: OrderStatus, to: OrderStatus): OrderStatus {
  if (!canTransition(from, to)) {
    throw new Error(`Illegal order status transition: ${from} -> ${to}`);
  }
  return to;
}
