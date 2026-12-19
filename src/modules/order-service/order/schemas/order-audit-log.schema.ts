import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { OrderStatus } from 'src/common/interface';

export enum OrderAuditAction {
  STATUS_CHANGED = 'STATUS_CHANGED',
  DELIVERY_FAILED = 'DELIVERY_FAILED',
  COURIER_UPDATED = 'COURIER_UPDATED',
  NOTE_ADDED = 'NOTE_ADDED',
  ADDRESS_UPDATED = 'ADDRESS_UPDATED',
  PAYMENT_STATUS_UPDATED = 'PAYMENT_STATUS_UPDATED',
}

export type OrderAuditLogDocument = HydratedDocument<OrderAuditLog>;

/**
 * Append-only trail of actions on an order: staff actions plus a customer's
 * own cancellation (actorRole CUSTOMER). Holds ids, enum values and field
 * names; courier updates also store the courier name and tracking number.
 * Never secrets, addresses, phone numbers, note text or free-text reasons.
 */
@Schema({
  timestamps: { createdAt: true, updatedAt: false },
  collection: 'order_audit_logs',
})
export class OrderAuditLog {
  @Prop({ type: Types.ObjectId, ref: 'Order', required: true })
  orderId: Types.ObjectId;

  @Prop({ required: true, enum: OrderAuditAction })
  action: OrderAuditAction;

  @Prop({ enum: OrderStatus })
  fromStatus?: OrderStatus;

  @Prop({ enum: OrderStatus })
  toStatus?: OrderStatus;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  actorId: Types.ObjectId;

  @Prop({ required: true })
  actorRole: string;

  @Prop({ type: Object, default: {} })
  meta: Record<string, unknown>;

  createdAt: Date;
}

export const OrderAuditLogSchema = SchemaFactory.createForClass(OrderAuditLog);
OrderAuditLogSchema.index({ orderId: 1, createdAt: -1 });
