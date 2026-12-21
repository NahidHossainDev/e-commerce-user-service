import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from 'src/common/interface';
import { Price } from '../../../../common/schemas';
export { OrderStatus, PaymentMethod, PaymentStatus };

export type OrderDocument = Order & Document;

@Schema({ _id: false })
export class OrderItem {
  @Prop({ type: Types.ObjectId, ref: 'Product', required: true })
  productId: Types.ObjectId;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  thumbnail: string;

  @Prop()
  variantSku: string;

  @Prop({ required: true, min: 1 })
  quantity: number;

  @Prop({ required: true, type: Price })
  price: Price;

  @Prop({ required: true, min: 0 })
  total: number;
}

@Schema({ _id: false })
export class BillingInfo {
  @Prop({ required: true, min: 0 })
  totalAmount: number;

  @Prop({ default: 0 })
  discount: number;

  @Prop({ type: Types.ObjectId, ref: 'Coupon', required: false })
  appliedCouponId?: Types.ObjectId;

  @Prop({ default: 0 })
  couponDiscount: number;

  @Prop({ default: 0 })
  deliveryCharge: number;

  @Prop({ required: true, min: 0 })
  payableAmount: number;

  @Prop({ default: 0 })
  walletUsed: number;

  @Prop({ default: 0 })
  cashbackUsed: number;

  @Prop({ enum: PaymentMethod, required: false })
  paymentMethod?: PaymentMethod;

  @Prop({ default: PaymentStatus.PENDING, enum: PaymentStatus })
  paymentStatus: PaymentStatus;

  @Prop()
  paymentTransactionId?: string;

  @Prop()
  paymentFailureReason?: string;

  @Prop({ default: 0 })
  paymentAttempt: number;
}

/** Copy of the address at checkout, so later address edits don't rewrite history. */
@Schema({ _id: false })
export class OrderShippingAddress {
  @Prop() fullName: string;
  @Prop() phoneNumber: string;
  @Prop() type?: string;
  @Prop() street: string;
  @Prop() city: string;
  @Prop() state?: string;
  @Prop() postalCode?: string;
  @Prop() country?: string;
}

/** Internal staff note. Never part of a customer-facing response. */
@Schema({ _id: false })
export class OrderAdminNote {
  @Prop({ required: true, trim: true, maxlength: 500 })
  note: string;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  byUserId: Types.ObjectId;

  @Prop({ required: true, default: Date.now })
  createdAt: Date;
}

@Schema({ _id: false })
export class OrderMeta {
  @Prop() ip?: string;
  @Prop() userAgent?: string;
  /** Normalised delivery phone (01XXXXXXXXX), for the per-phone daily cap. */
  @Prop() phoneKey?: string;
  /** Normalised delivery address key, for the per-address cap and sharing flag. */
  @Prop() addressKey?: string;
}

@Schema({ timestamps: true, collection: 'orders' })
export class Order {
  @Prop({ required: true, unique: true })
  orderId: string; // Human readable ID like #ORD-12345

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ type: [OrderItem], required: true })
  items: OrderItem[];

  @Prop({ required: true, type: Types.ObjectId, ref: 'Address' })
  addressId: Types.ObjectId;

  /** Set at checkout. Orders placed before this field existed don't have it. */
  @Prop({ type: OrderShippingAddress })
  shippingAddress?: OrderShippingAddress;

  @Prop({
    required: true,
    enum: OrderStatus,
    default: OrderStatus.PENDING,
    index: true,
  })
  status: OrderStatus;

  @Prop({ required: true })
  billingInfo: BillingInfo;

  @Prop()
  placedAt: Date;

  @Prop()
  confirmedAt: Date;

  @Prop()
  shippedAt: Date;

  @Prop()
  deliveredAt: Date;

  @Prop()
  cancelledAt: Date;

  @Prop()
  cancellationReason: string;

  @Prop()
  deliveryFailedAt: Date;

  @Prop()
  deliveryFailureReason: string;

  @Prop({ default: false })
  hasRefund: boolean;

  @Prop({ type: [{ type: Types.ObjectId, ref: 'Refund' }], default: [] })
  refundIds: Types.ObjectId[];

  @Prop({ default: 0, min: 0 })
  totalRefundedAmount: number;

  /** Where the order came from. Orders placed before this existed don't have it. */
  @Prop({ type: OrderMeta })
  orderMeta?: OrderMeta;

  /** Why the order looks risky (OrderRiskFlag values), set at checkout. */
  @Prop({ type: [String], default: [] })
  riskFlags: string[];

  /** True when any risk flag is set: call the customer before confirming. */
  @Prop({ default: false, index: true })
  needsConfirmation: boolean;

  @Prop({ required: false })
  note?: string;

  /** Courier handling the shipment (set by admins while shipping). */
  @Prop({ trim: true })
  courierName?: string;

  @Prop({ trim: true })
  trackingNumber?: string;

  @Prop({ trim: true })
  trackingUrl?: string;

  /**
   * Internal notes: `select: false` keeps them out of every query unless an
   * admin path asks with `+adminNotes`; no default so a freshly created order
   * does not carry an empty array either. The toJSON transform below is a
   * second safety net for customer serialisation.
   */
  @Prop({ type: [OrderAdminNote], select: false, default: undefined })
  adminNotes?: OrderAdminNote[];
}

export const OrderSchema = SchemaFactory.createForClass(Order);
OrderSchema.index({ createdAt: -1 });
// Daily abuse counters (see order-limits.ts).
OrderSchema.index({ 'orderMeta.phoneKey': 1, placedAt: -1 });
OrderSchema.index({ 'orderMeta.addressKey': 1, placedAt: -1 });
OrderSchema.index({ 'orderMeta.ip': 1, placedAt: -1 });
OrderSchema.index({ userId: 1, placedAt: -1 });
// COD report: per-day lookups by outcome date. Partial: most orders have none.
for (const field of ['deliveredAt', 'deliveryFailedAt', 'cancelledAt']) {
  OrderSchema.index(
    { [field]: 1 },
    { partialFilterExpression: { [field]: { $exists: true } } },
  );
}
OrderSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete (ret as { adminNotes?: unknown }).adminNotes;
    return ret;
  },
});
