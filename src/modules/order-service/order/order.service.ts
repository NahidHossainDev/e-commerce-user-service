import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  Refund,
  RefundDocument,
  RefundStatus,
} from '../refund/schemas/refund.schema';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { paginateOptions } from 'src/common/constants';
import {
  PaymentCompletedEvent,
  PaymentEvents,
  PaymentFailedEvent,
} from 'src/modules/payment-service/payment/payment.events';

import {
  InventoryAdjustEvent,
  InventoryEvents,
  InventoryTransactionType,
} from 'src/common/events/inventory.events';
import {
  AddressValidateEvent,
  AddressValidationResult,
  UserEvents,
} from 'src/common/events/user.events';
import { IPaginatedResponse, UserRole } from 'src/common/interface';
import {
  BLOCKED_ORDER_MESSAGE,
  BlocklistService,
} from 'src/modules/order-service/blocklist/blocklist.service';
import { CartService } from 'src/modules/order-service/cart/cart.service';
import { CartDocument } from 'src/modules/order-service/cart/schemas/cart.schema';
import { CouponService } from 'src/modules/order-service/coupon/coupon.service';
import { CouponDocument } from 'src/modules/order-service/coupon/schemas/coupon.schema';
import { User, UserDocument } from 'src/modules/user-service/user/user.schema';
import {
  ADMIN_ORDER_USER_SELECT,
  phoneMatchKey,
  withCustomerSummary,
} from './order-customer.util';
import {
  CustomerOrderHistoryDto,
  SharedPhoneAccountDto,
} from './dto/customer-history.dto';
import { DeliveryConfigService } from '../delivery/delivery-config.service';
import { WalletService } from '../../payment-service/wallet/wallet.service';
import { escapeRegex, paginationHelpers, pick } from 'src/utils/helpers';
import { getPaginatedData } from 'src/utils/mongodb/getPaginatedData';
import {
  OrderCreatedEvent,
  OrderDeliveredEvent,
  OrderEvents,
  OrderPaymentRequestEvent,
  PaymentRequestResult,
} from '../../../common/events/order.events';
import { DiscountType } from '../coupon/schemas/coupon.schema';
import {
  AddOrderNoteDto,
  ApplyCouponDto,
  BulkOrderStatusDto,
  BulkOrderStatusResultDto,
  CancelOrderDto,
  CheckoutDto,
  RetryPaymentDto,
  UpdateCourierDto,
  UpdateOrderStatusDto,
  UpdateShippingAddressDto,
  UpdatePaymentStatusDto,
} from './dto/order.dto';
import { OrderAuditEntry, OrderAuditService } from './order-audit.service';
import {
  CodReportQueryDto,
  OrderQueryOptions,
} from './dto/order.query-options.dto';
import { DHAKA_TZ, dhakaRange, dhakaStartOfDay } from './order-time.util';
import {
  assertWithinOrderLimits,
  computeRiskFlags,
  ORDER_LIMITS,
  OPEN_ORDER_STATUSES,
} from './order-limits';
import {
  normalizeAddress,
  normalizePhone,
} from '../blocklist/blocklist.normalize';
import {
  allowOnlinePayments,
  assertOrderAmountsAllowed,
  assertPaymentMethodAllowed,
  assertPhoneVerifiedForFirstOrder,
  requireVerifiedPhone,
} from './order-policy.config';
import {
  orderFilterableFields,
  orderSearchableFields,
} from './order.constants';
import { OrderAuditAction } from './schemas/order-audit-log.schema';
import {
  BillingInfo,
  Order,
  OrderDocument,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from './schemas/order.schema';

export interface CodReportDay {
  date: string;
  delivered: number;
  deliveredAmount: number;
  failed: number;
  failedAmount: number;
  cancelled: number;
}

/** Who performed an admin/customer action (ids only, no personal data). */
export interface OrderActor {
  id: string;
  role: string;
}

/** Statuses in which an admin may still set or fix courier details. */
const COURIER_EDITABLE_STATUSES: OrderStatus[] = [
  OrderStatus.CONFIRMED,
  OrderStatus.PACKED,
  OrderStatus.SHIPPED,
];

/** Explicit whitelist of the courier fields copied from a DTO. */
const COURIER_FIELDS = [
  'courierName',
  'trackingNumber',
  'trackingUrl',
] as const;

function pickCourier(
  dto: Partial<Record<(typeof COURIER_FIELDS)[number], string>>,
): Partial<Record<(typeof COURIER_FIELDS)[number], string>> {
  const out: Partial<Record<(typeof COURIER_FIELDS)[number], string>> = {};
  for (const key of COURIER_FIELDS) {
    if (typeof dto[key] === 'string') out[key] = dto[key];
  }
  return out;
}

/** Allowed admin/customer order status changes. */
const ORDER_STATUS_TRANSITIONS: Partial<Record<OrderStatus, OrderStatus[]>> = {
  [OrderStatus.PENDING]: [OrderStatus.CONFIRMED, OrderStatus.CANCELLED],
  [OrderStatus.CONFIRMED]: [
    OrderStatus.PACKED,
    OrderStatus.SHIPPED,
    OrderStatus.CANCELLED,
  ],
  [OrderStatus.PACKED]: [OrderStatus.SHIPPED, OrderStatus.CANCELLED],
  [OrderStatus.SHIPPED]: [
    OrderStatus.DELIVERED,
    OrderStatus.RETURNED,
    OrderStatus.DELIVERY_FAILED,
  ],
  [OrderStatus.DELIVERED]: [
    OrderStatus.RETURN_REQUESTED,
    OrderStatus.RETURNED,
    OrderStatus.REFUNDED,
  ],
  [OrderStatus.RETURN_REQUESTED]: [OrderStatus.RETURNED, OrderStatus.DELIVERED],
  [OrderStatus.RETURNED]: [OrderStatus.REFUNDED],
  [OrderStatus.CANCELLED]: [],
  [OrderStatus.DELIVERY_FAILED]: [],
  [OrderStatus.REFUNDED]: [],
};

@Injectable()
export class OrderService {
  private readonly logger = new Logger(OrderService.name);

  constructor(
    @InjectModel(Order.name) private orderModel: Model<OrderDocument>,
    private readonly cartService: CartService,
    private readonly couponService: CouponService,
    private readonly deliveryConfigService: DeliveryConfigService,
    private readonly eventEmitter: EventEmitter2,
    @InjectConnection() private readonly connection: Connection,
    private readonly walletService: WalletService,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly blocklistService: BlocklistService,
    private readonly audit: OrderAuditService,
    @InjectModel(Refund.name)
    private readonly refundModel: Model<RefundDocument>,
  ) {}

  /**
   * Runs `fn` in one Mongo transaction. `fn` must be re-runnable: on a
   * TransientTransactionError the whole body runs once more (`restore` puts
   * in-memory state back first), and an UnknownTransactionCommitResult retries
   * the commit once. Anything else is logged and surfaced as a generic error so
   * raw Mongo messages never reach clients; HttpExceptions pass through.
   */
  private async inTransaction<T>(
    fn: (session: ClientSession) => Promise<T>,
    restore?: () => void,
  ): Promise<T> {
    const hasLabel = (e: any, label: string): boolean =>
      !!(e?.errorLabels?.includes?.(label) || e?.hasErrorLabel?.(label));

    for (let attempt = 1; ; attempt++) {
      const session = await this.connection.startSession();
      session.startTransaction();
      try {
        const result = await fn(session);
        try {
          await session.commitTransaction();
        } catch (commitError) {
          if (!hasLabel(commitError, 'UnknownTransactionCommitResult')) {
            throw commitError;
          }
          await session.commitTransaction();
        }
        return result;
      } catch (error) {
        try {
          await session.abortTransaction();
        } catch (abortError) {
          this.logger.warn(
            `abortTransaction failed after error: ${(abortError as Error)?.message}`,
          );
        }
        if (error instanceof HttpException) throw error;
        const transient = hasLabel(error, 'TransientTransactionError');
        if (transient && attempt < 2) {
          this.logger.warn('Transient transaction error, retrying once');
          restore?.();
          continue;
        }
        this.logger.error('Order transaction failed', error as Error);
        if (transient) {
          throw new ServiceUnavailableException(
            'The system is busy, please try again',
          );
        }
        throw new InternalServerErrorException(
          'Could not complete the update, please try again',
        );
      } finally {
        await session.endSession();
      }
    }
  }

  /** Captures the fields a transaction body mutates; call the result to undo. */
  private snapshotOrderState(order: OrderDocument): () => void {
    const b: any = order.billingInfo ?? {};
    const saved = {
      status: order.status,
      confirmedAt: order.confirmedAt,
      shippedAt: order.shippedAt,
      deliveredAt: order.deliveredAt,
      cancelledAt: order.cancelledAt,
      cancellationReason: order.cancellationReason,
      deliveryFailedAt: order.deliveryFailedAt,
      deliveryFailureReason: order.deliveryFailureReason,
      totalRefundedAmount: order.totalRefundedAmount,
    };
    const billing = {
      paymentStatus: b.paymentStatus,
      paymentFailureReason: b.paymentFailureReason,
      paymentTransactionId: b.paymentTransactionId,
    };
    return () => {
      Object.assign(order, saved);
      if (order.billingInfo) Object.assign(order.billingInfo, billing);
    };
  }

  /** Abuse caps: open orders per user, daily orders per user/phone/address/IP. */
  private async assertCheckoutLimits(
    userId: string,
    meta: { ip?: string; phoneKey?: string; addressKey?: string },
  ) {
    const uid = new Types.ObjectId(userId);
    const since = dhakaStartOfDay(new Date());
    const today = { placedAt: { $gte: since } };
    const [openOrders, userToday, phoneToday, addressToday, ipToday] =
      await Promise.all([
        this.orderModel.countDocuments({
          userId: uid,
          status: { $in: OPEN_ORDER_STATUSES },
        }),
        this.orderModel.countDocuments({ userId: uid, ...today }),
        meta.phoneKey
          ? this.orderModel.countDocuments({
              'orderMeta.phoneKey': meta.phoneKey,
              ...today,
            })
          : 0,
        meta.addressKey
          ? this.orderModel.countDocuments({
              'orderMeta.addressKey': meta.addressKey,
              ...today,
            })
          : 0,
        meta.ip
          ? this.orderModel.countDocuments({
              'orderMeta.ip': meta.ip,
              ...today,
            })
          : undefined,
      ]);
    assertWithinOrderLimits({
      openOrders,
      userToday,
      phoneToday,
      addressToday,
      ipToday,
    });
  }

  /** Risk flags for the confirmation queue. Never blocks the order. */
  private async computeCheckoutRisk(
    userId: string,
    meta: { phoneKey?: string; addressKey?: string },
    payableAmount: number,
  ): Promise<string[]> {
    const uid = new Types.ObjectId(userId);
    const sharedSince = new Date(
      Date.now() - ORDER_LIMITS.sharedAddressDays * 24 * 3600 * 1000,
    );
    const [account, priorOrders, previousFailures, otherUsersAtAddress] =
      await Promise.all([
        this.userModel.findById(userId).select('verification createdAt').lean(),
        this.orderModel.countDocuments({ userId: uid }),
        this.orderModel.countDocuments({
          status: OrderStatus.DELIVERY_FAILED,
          $or: [
            { userId: uid },
            ...(meta.phoneKey ? [{ 'orderMeta.phoneKey': meta.phoneKey }] : []),
          ],
        }),
        meta.addressKey
          ? this.orderModel.countDocuments({
              'orderMeta.addressKey': meta.addressKey,
              userId: { $ne: uid },
              placedAt: { $gte: sharedSince },
            })
          : 0,
      ]);
    return computeRiskFlags({
      payableAmount,
      priorOrders,
      accountCreatedAt: (account as any)?.createdAt,
      phoneVerified: !!account?.verification?.phoneVerified,
      previousFailures,
      otherUsersAtAddress,
    });
  }

  async checkout(
    userId: string,
    payload: CheckoutDto,
    meta: { ip?: string; userAgent?: string } = {},
  ): Promise<OrderDocument> {
    const cart = payload.selectedItems
      ? await this.cartService.selectExactly(userId, payload.selectedItems)
      : await this.cartService.getCartDocument(userId);

    const eligibleItems = (cart?.items || []).filter(
      (item) => item.isSelected !== false && !item.isOutOfStock,
    );

    if (eligibleItems.length === 0) {
      throw new BadRequestException(
        'No items selected or available for checkout',
      );
    }

    // Validate Address via Event
    const [addressResult] = (await this.eventEmitter.emitAsync(
      UserEvents.VALIDATE_ADDRESS,
      new AddressValidateEvent({ userId, addressId: payload.addressId }),
    )) as AddressValidationResult[];

    if (!addressResult?.isValid) {
      throw new BadRequestException(
        addressResult?.error || 'Invalid shipping address',
      );
    }

    // Validate Coupon if provided
    let coupon: CouponDocument | undefined;
    if (payload.couponId) {
      const discountedSubTotal = Math.max(
        0,
        (cart.totalAmount || 0) - (cart.totalDiscount || 0),
      );
      coupon = await this.couponService.validateCoupon({
        userId,
        couponId: payload.couponId,
        orderAmount: discountedSubTotal,
      });
    }

    const paymentMethod =
      payload.paymentIntent?.method ||
      (payload.paymentIntent as any)?.paymentMethod ||
      PaymentMethod.COD;
    assertPaymentMethodAllowed(paymentMethod);
    const online = allowOnlinePayments();

    if (requireVerifiedPhone()) {
      const [account, priorOrder] = await Promise.all([
        this.userModel.findById(userId).select('verification').lean(),
        // userId is declared as Types.ObjectId (Mixed), so Mongoose won't cast a string.
        this.orderModel.exists({ userId: new Types.ObjectId(userId) }),
      ]);
      assertPhoneVerifiedForFirstOrder(
        !!account?.verification?.phoneVerified,
        !!priorOrder,
      );
    }

    // Fake-order defence: neutral message, never reveal what matched.
    const blocked = await this.blocklistService.isBlocked({
      userId,
      phone: addressResult.address?.phoneNumber,
      street: addressResult.address?.street,
      city: addressResult.address?.city,
      postalCode: addressResult.address?.postalCode,
    });
    if (blocked) throw new BadRequestException(BLOCKED_ORDER_MESSAGE);

    const phoneKey = normalizePhone(addressResult.address?.phoneNumber);
    const addressKey = normalizeAddress({
      street: addressResult.address?.street,
      city: addressResult.address?.city,
      postalCode: addressResult.address?.postalCode,
    });
    const orderMeta = {
      ip: meta.ip,
      userAgent: meta.userAgent?.slice(0, 300),
      phoneKey: phoneKey || undefined,
      addressKey: addressKey || undefined,
    };
    await this.assertCheckoutLimits(userId, orderMeta);

    const billingInfo = await this.calculateBilling(
      cart,
      coupon,
      addressResult.address?.city,
    );
    assertOrderAmountsAllowed(
      Math.max(0, (cart.totalAmount || 0) - (cart.totalDiscount || 0)),
      billingInfo.couponDiscount,
      billingInfo.payableAmount,
      paymentMethod,
    );
    const riskFlags = await this.computeCheckoutRisk(
      userId,
      orderMeta,
      billingInfo.payableAmount,
    );

    const session = await this.connection.startSession();
    session.startTransaction();

    try {
      const orderId = await this.generateNextOrderId(session);

      const orderItems = eligibleItems.map((item) => {
        const base = Number(item.price?.basePrice) || 0;
        const discount = Number(item.price?.discountPrice);
        const rate = Number(item.price?.discountRate);

        let unitPrice = base;
        if (!isNaN(discount) && discount > 0 && discount < base) {
          unitPrice = discount;
        } else if (!isNaN(rate) && rate > 0 && rate <= 100) {
          unitPrice = Math.round(base * (1 - rate / 100) * 100) / 100;
        }

        return {
          productId: item.productId,
          name: item.productName,
          thumbnail: item.productThumbnail,
          variantSku: item.variantSku,
          quantity: item.quantity,
          price: item.price,
          total: Math.round(unitPrice * item.quantity * 100) / 100,
        };
      });

      const order = new this.orderModel({
        orderId,
        userId: new Types.ObjectId(userId),
        items: orderItems,
        addressId: new Types.ObjectId(payload.addressId),
        shippingAddress: this.snapshotAddress(addressResult.address),
        status: OrderStatus.PENDING,
        billingInfo: {
          ...billingInfo,
          paymentMethod,
        },
        placedAt: new Date(),
        orderMeta,
        riskFlags,
        needsConfirmation: riskFlags.length > 0,
        note: payload.note,
      });

      const savedOrder = await order.save({ session: session as any });

      // Deduct Inventory via Event (pass session for atomicity)
      for (const item of orderItems) {
        await this.eventEmitter.emitAsync(
          InventoryEvents.ADJUST_STOCK,
          new InventoryAdjustEvent({
            productId: item.productId.toString(),
            quantity: -item.quantity,
            type: InventoryTransactionType.SALE,
            variantSku: item.variantSku,
            referenceId: orderId,
            reason: `Order placement: ${orderId}`,
            session: session as any,
          }),
        );
      }

      // Remove only the ordered items; unselected items stay in the cart.
      await this.cartService.removeOrderedItems(userId, orderItems, session);

      // --- Payment Delegation ---
      const [paymentResult] = (await this.eventEmitter.emitAsync(
        OrderEvents.REQUEST_PAYMENT,
        new OrderPaymentRequestEvent({
          orderId: (savedOrder as any)._id.toString(),
          userId,
          totalAmount: billingInfo.payableAmount,
          paymentIntent: {
            method: paymentMethod,
            // Wallet/cashback only make sense alongside online payments.
            useWallet: online ? payload.paymentIntent?.useWallet : undefined,
            useCashback: online
              ? payload.paymentIntent?.useCashback
              : undefined,
          },
          session: session as any,
        }),
      )) as PaymentRequestResult[];

      if (!paymentResult || paymentResult.status === 'FAILED') {
        throw new BadRequestException('Payment initiation failed');
      }

      // Update Order with payment result
      savedOrder.billingInfo.walletUsed = paymentResult.walletUsed ?? 0;
      savedOrder.billingInfo.cashbackUsed = paymentResult.cashbackUsed ?? 0;
      if (paymentResult.status === 'PAID') {
        savedOrder.billingInfo.paymentStatus = PaymentStatus.PAID;
        if (savedOrder.status === OrderStatus.PENDING) {
          savedOrder.status = OrderStatus.CONFIRMED;
          savedOrder.confirmedAt = new Date();
        }
      } else {
        savedOrder.billingInfo.paymentStatus = PaymentStatus.PENDING;
      }

      if (paymentResult.transactionId) {
        savedOrder.billingInfo.paymentTransactionId =
          paymentResult.transactionId;
      }

      const checkoutOrder = await savedOrder.save({ session: session as any });

      // Increment Coupon usage if applicable
      if (billingInfo.appliedCouponId) {
        const coupon = await this.couponService.findActiveCouponById(
          billingInfo.appliedCouponId.toString(),
          session as any,
        );
        if (coupon) {
          await this.couponService.incrementUsage(
            {
              couponId: coupon._id.toString(),
              userId: userId,
              orderId: (savedOrder._id as Types.ObjectId).toString(),
              orderCode: savedOrder.orderId,
              discountAmount: billingInfo.couponDiscount,
            },
            session as any,
          );
        }
      }

      // Publish Event
      const event: OrderCreatedEvent = {
        orderId: savedOrder.orderId,
        userId: userId,
        items: orderItems.map((i) => ({
          productId: i.productId.toString(),
          name: i.name,
          variantSku: i.variantSku,
          quantity: i.quantity,
        })),
        totalAmount: savedOrder.billingInfo.totalAmount,
        payableAmount: savedOrder.billingInfo.payableAmount,
        timestamp: new Date(),
      };

      void this.eventEmitter.emit(OrderEvents.ORDER_CREATED, event);

      await session.commitTransaction();
      return {
        ...checkoutOrder.toObject(),
        paymentResult,
      } as any;
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      session.endSession();
    }
  }

  /** Admin: edit the order's own address copy; the customer's address book is untouched. */
  async updateShippingAddress(
    id: string,
    dto: UpdateShippingAddressDto,
    actor: OrderActor,
  ): Promise<OrderDocument> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Order not found');
    }
    const order = await this.orderModel.findById(id).populate('addressId');
    if (!order) throw new NotFoundException('Order not found');

    const editable = [
      OrderStatus.PENDING,
      OrderStatus.CONFIRMED,
      OrderStatus.PACKED,
    ];
    if (!editable.includes(order.status)) {
      throw new BadRequestException(
        `Shipping address cannot be changed once the order is ${order.status}`,
      );
    }

    // Older orders have no snapshot yet: start from the referenced address.
    const base =
      (order.shippingAddress as any)?.toObject?.() ??
      order.shippingAddress ??
      this.snapshotAddress(order.addressId);
    const changes = Object.fromEntries(
      Object.entries(dto).filter(([, v]) => v !== undefined),
    );
    order.shippingAddress = { ...base, ...changes };
    return this.inTransaction(async (session) => {
      await order.save({ session });
      await this.audit.record(
        {
          orderId: order._id as Types.ObjectId,
          action: OrderAuditAction.ADDRESS_UPDATED,
          actorId: actor.id,
          actorRole: actor.role,
          meta: { fields: Object.keys(changes) },
        },
        session,
      );
      return order;
    });
  }

  private snapshotAddress(address: any) {
    if (!address) return undefined;
    const {
      fullName,
      phoneNumber,
      type,
      street,
      city,
      state,
      postalCode,
      country,
    } = address;
    return {
      fullName,
      phoneNumber,
      type,
      street,
      city,
      state,
      postalCode,
      country,
    };
  }

  async updateStatus(
    id: string,
    dto: UpdateOrderStatusDto,
    actor: OrderActor,
  ): Promise<OrderDocument> {
    let order = await this.findOrderOrThrow(id);
    const fromStatus = order.status;

    const allowed = ORDER_STATUS_TRANSITIONS[order.status] ?? [];
    if (!allowed.includes(dto.status)) {
      throw new BadRequestException(
        `Cannot change order status from ${order.status} to ${dto.status}`,
      );
    }

    const courier = pickCourier(dto);
    if (Object.keys(courier).length && dto.status !== OrderStatus.SHIPPED) {
      throw new BadRequestException(
        'Courier details can only be set when moving the order to SHIPPED',
      );
    }

    const failureReason = dto.reason?.trim();
    if (dto.status === OrderStatus.DELIVERY_FAILED && !failureReason) {
      throw new BadRequestException(
        'A reason is required when marking delivery as failed',
      );
    }

    const auditEntry: OrderAuditEntry = {
      orderId: order._id as Types.ObjectId,
      action:
        dto.status === OrderStatus.DELIVERY_FAILED
          ? OrderAuditAction.DELIVERY_FAILED
          : OrderAuditAction.STATUS_CHANGED,
      fromStatus,
      toStatus: dto.status,
      actorId: actor.id,
      actorRole: actor.role,
      meta: {
        reasonProvided: !!failureReason,
        ...(Object.keys(courier).length
          ? { courierFields: Object.keys(courier) }
          : {}),
      },
    };

    const restore = this.snapshotOrderState(order);
    const now = new Date();
    let refundedToWallet = 0;
    // RETURN_REQUESTED → DELIVERED (return rejected) must not count twice.
    const firstDelivery =
      dto.status === OrderStatus.DELIVERED && !order.deliveredAt;

    if (dto.status === OrderStatus.DELIVERY_FAILED) {
      const result = await this.failDelivery(
        order,
        failureReason as string,
        now,
        auditEntry,
        restore,
      );
      refundedToWallet = result.credited;
      order = result.order;
    } else if (dto.status === OrderStatus.CANCELLED) {
      refundedToWallet = await this.inTransaction(async (session) => {
        order = await this.reloadExpecting(order, fromStatus, session);
        order.status = OrderStatus.CANCELLED;
        order.cancelledAt = now;
        order.cancellationReason = dto.reason || 'No reason provided';

        for (const item of order.items) {
          await this.eventEmitter.emitAsync(
            InventoryEvents.ADJUST_STOCK,
            new InventoryAdjustEvent({
              productId: item.productId.toString(),
              quantity: item.quantity,
              type: InventoryTransactionType.RETURN,
              variantSku: item.variantSku,
              referenceId: order.orderId,
              reason: `Order cancellation: ${order.orderId}`,
              session,
            }),
          );
        }

        const refunded = await this.refundCancelledOrderToWallet(
          order,
          session,
        );
        await order.save({ session });
        await this.audit.record(auditEntry, session);
        return refunded;
      }, restore);

      if (order.billingInfo?.appliedCouponId) {
        await this.couponService.decrementUsage(
          order.billingInfo.appliedCouponId.toString(),
          order.userId.toString(),
          (order._id as Types.ObjectId).toString(),
        );
      }
    } else {
      await this.inTransaction(async (session) => {
        order = await this.reloadExpecting(order, fromStatus, session);
        order.status = dto.status;
        switch (dto.status) {
          case OrderStatus.CONFIRMED:
            order.confirmedAt = now;
            break;
          case OrderStatus.SHIPPED:
            order.shippedAt = now;
            Object.assign(order, courier);
            break;
          case OrderStatus.DELIVERED:
            order.deliveredAt = now;
            if (order.billingInfo.paymentMethod === PaymentMethod.COD) {
              // Cash collected on delivery.
              order.billingInfo.paymentStatus = PaymentStatus.PAID;
            }
            break;
        }
        await order.save({ session });
        await this.audit.record(auditEntry, session);
      }, restore);
    }

    void this.eventEmitter.emit(OrderEvents.ORDER_STATUS_UPDATED, {
      orderId: order.orderId,
      userId: order.userId?.toString(),
      status: order.status,
      reason:
        dto.status === OrderStatus.DELIVERY_FAILED
          ? order.deliveryFailureReason
          : order.cancellationReason,
      refundedToWallet,
      ...(order.status === OrderStatus.SHIPPED
        ? {
            courierName: order.courierName,
            trackingNumber: order.trackingNumber,
            trackingUrl: order.trackingUrl,
          }
        : {}),
    });

    if (firstDelivery) {
      const delivered: OrderDeliveredEvent = {
        orderId: order.orderId,
        items: order.items.map((item) => ({
          productId: item.productId.toString(),
          quantity: item.quantity,
        })),
      };
      void this.eventEmitter.emit(OrderEvents.ORDER_DELIVERED, delivered);
    }

    return order;
  }

  /** Admin: set or correct courier/tracking while CONFIRMED/PACKED/SHIPPED. */
  async updateCourier(
    id: string,
    dto: UpdateCourierDto,
    actor: OrderActor,
  ): Promise<OrderDocument> {
    const courier = pickCourier(dto);
    if (!Object.keys(courier).length) {
      throw new BadRequestException(
        'Provide at least one of courierName, trackingNumber, trackingUrl',
      );
    }
    const order = await this.findOrderOrThrow(id);
    if (!COURIER_EDITABLE_STATUSES.includes(order.status)) {
      throw new BadRequestException(
        `Courier details cannot be changed when the order is ${order.status}`,
      );
    }
    Object.assign(order, courier);
    return this.inTransaction(async (session) => {
      await order.save({ session });
      await this.audit.record(
        {
          orderId: order._id as Types.ObjectId,
          action: OrderAuditAction.COURIER_UPDATED,
          actorId: actor.id,
          actorRole: actor.role,
          meta: {
            fields: Object.keys(courier),
            courierName: order.courierName,
            trackingNumber: order.trackingNumber,
          },
        },
        session,
      );
      return order;
    });
  }

  /** Admin: append an internal note. Returns the admin view of the order. */
  async addAdminNote(
    id: string,
    dto: AddOrderNoteDto,
    actor: OrderActor,
  ): Promise<OrderDocument> {
    const note = dto.note?.trim();
    if (!note) throw new BadRequestException('Note cannot be empty');
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Order not found');
    }
    await this.inTransaction(async (session) => {
      const res = await this.orderModel.updateOne(
        { _id: new Types.ObjectId(id) },
        {
          $push: {
            adminNotes: {
              note,
              byUserId: new Types.ObjectId(actor.id),
              createdAt: new Date(),
            },
          },
        },
        { session },
      );
      if (!res.matchedCount) throw new NotFoundException('Order not found');
      await this.audit.record(
        {
          orderId: id,
          action: OrderAuditAction.NOTE_ADDED,
          actorId: actor.id,
          actorRole: actor.role,
          meta: { noteLength: note.length },
        },
        session,
      );
    });
    return this.findOneForAdmin(id);
  }

  /**
   * Admin: apply one status to many orders. Each order goes through the same
   * `updateStatus` (transition map, transaction, audit, events); a failure is
   * reported for that order only and never stops the batch.
   */
  async bulkUpdateStatus(
    dto: BulkOrderStatusDto,
    actor: OrderActor,
  ): Promise<BulkOrderStatusResultDto[]> {
    const results: BulkOrderStatusResultDto[] = [];
    for (const orderId of dto.orderIds) {
      try {
        await this.updateStatus(
          orderId,
          { status: dto.status, reason: dto.reason },
          actor,
        );
        results.push({ orderId, ok: true });
      } catch (error) {
        if (!(error instanceof HttpException)) {
          this.logger.error(`Bulk status failed for order ${orderId}`, error);
        }
        results.push({
          orderId,
          ok: false,
          error:
            error instanceof HttpException
              ? error.message
              : 'Unexpected error while updating this order',
        });
      }
    }
    return results;
  }

  /** Admin: audit trail, newest first. */
  async getAuditLog(id: string) {
    const exists =
      Types.ObjectId.isValid(id) &&
      (await this.orderModel.exists({ _id: new Types.ObjectId(id) }));
    if (!exists) throw new NotFoundException('Order not found');
    return this.audit.listForOrder(id);
  }

  private async findOrderOrThrow(id: string): Promise<OrderDocument> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Order not found');
    }
    const order = await this.orderModel.findById(id);
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  /**
   * Re-reads the order inside the transaction session and requires it to still
   * be in the status the transition was validated against (409 otherwise), so
   * a stale in-memory copy can never overwrite a concurrent committed change.
   * Returns the fresh document: all mutations and money maths use it.
   */
  private async reloadExpecting(
    stale: OrderDocument,
    expected: OrderStatus,
    session: ClientSession,
  ): Promise<OrderDocument> {
    const fresh = await this.orderModel.findById(stale._id, null, { session });
    if (!fresh || fresh.status !== expected) {
      throw new ConflictException(
        `Order is no longer ${expected} (now ${fresh?.status ?? 'missing'}); reload and try again`,
      );
    }
    return fresh;
  }

  /**
   * Blocks DELIVERY_FAILED when money was already refunded or a refund is
   * open/completed. Rejected/cancelled/failed refund requests do not block.
   */
  private async assertNoActiveRefund(
    order: OrderDocument,
    session: ClientSession,
  ): Promise<void> {
    const blocking = await this.refundModel
      .exists({
        orderId: order._id,
        status: {
          $in: [
            RefundStatus.REQUESTED,
            RefundStatus.PENDING_APPROVAL,
            RefundStatus.APPROVED,
            RefundStatus.PROCESSING,
            RefundStatus.COMPLETED,
          ],
        },
      })
      .session(session);
    if ((order.totalRefundedAmount || 0) > 0 || blocking) {
      throw new BadRequestException(
        'This order has an open or completed refund; resolve it in the refund flow before marking delivery as failed',
      );
    }
  }

  /**
   * SHIPPED → DELIVERY_FAILED (COD refused / customer unreachable). One
   * transaction on a fresh in-session read: stock goes back, unpaid payment is
   * marked FAILED (cash never collected), and any money the customer already
   * paid (wallet/cashback portions, or a PAID online payment) goes back to
   * their wallet exactly like a cancellation. Not a sale: no ORDER_DELIVERED
   * event, salesCount untouched.
   *
   * Guards: still SHIPPED (409), no refunded money / open or completed refund
   * (400). Returns the credited amount and the document that was saved.
   */
  private async failDelivery(
    stale: OrderDocument,
    reason: string,
    now: Date,
    auditEntry: OrderAuditEntry,
    restore?: () => void,
  ): Promise<{ credited: number; order: OrderDocument }> {
    let saved = stale;
    const credited = await this.inTransaction(async (session) => {
      const order = await this.reloadExpecting(
        stale,
        OrderStatus.SHIPPED,
        session,
      );
      saved = order;
      await this.assertNoActiveRefund(order, session);

      order.status = OrderStatus.DELIVERY_FAILED;
      order.deliveryFailedAt = now;
      order.deliveryFailureReason = reason;

      for (const item of order.items) {
        await this.eventEmitter.emitAsync(
          InventoryEvents.ADJUST_STOCK,
          new InventoryAdjustEvent({
            productId: item.productId.toString(),
            quantity: item.quantity,
            type: InventoryTransactionType.RETURN,
            variantSku: item.variantSku,
            referenceId: order.orderId,
            reason: `Delivery failed: ${order.orderId}`,
            session,
          }),
        );
      }

      // Prepaid money (wallet, cashback, PAID online payment) is returned to
      // the wallet; a refunded online payment becomes REFUNDED, otherwise the
      // never-collected payment is FAILED.
      const amount = await this.refundCancelledOrderToWallet(
        order,
        session,
        'ORDER-DELIVERY-FAILED',
      );
      if (order.billingInfo.paymentStatus !== PaymentStatus.REFUNDED) {
        order.billingInfo.paymentStatus = PaymentStatus.FAILED;
        order.billingInfo.paymentFailureReason = `Delivery failed: ${reason}`;
      }

      await order.save({ session });
      await this.audit.record(auditEntry, session);
      return amount;
    }, restore);

    const order = saved;
    if (order.billingInfo?.appliedCouponId) {
      try {
        await this.couponService.decrementUsage(
          order.billingInfo.appliedCouponId.toString(),
          order.userId.toString(),
          (order._id as Types.ObjectId).toString(),
        );
      } catch (error) {
        // The delivery failure is already committed; do not turn it into a 500.
        this.logger.warn(
          `Coupon usage restore failed for order ${order.orderId}: ${(error as Error)?.message}`,
        );
      }
    }
    return { credited, order };
  }

  /**
   * A cancelled order gives back what the customer already paid (online
   * payment and/or wallet) as wallet balance. No payment gateway refunds
   * exist yet. Returns the credited amount.
   */
  private async refundCancelledOrderToWallet(
    order: OrderDocument,
    session: ClientSession,
    referencePrefix = 'ORDER-CANCEL',
  ): Promise<number> {
    const billing = order.billingInfo;
    const fromWallet = (billing.walletUsed || 0) + (billing.cashbackUsed || 0);
    // Whatever was not covered by wallet/cashback was paid online, but only
    // once the payment succeeded (COD is never collected before delivery).
    const paidOnline =
      billing.paymentMethod !== PaymentMethod.COD &&
      (billing.paymentStatus === PaymentStatus.PAID ||
        billing.paymentStatus === PaymentStatus.SUCCESS)
        ? Math.max(0, (billing.payableAmount || 0) - fromWallet)
        : 0;
    const amount =
      Math.round(
        (paidOnline + (billing.walletUsed || 0) + (billing.cashbackUsed || 0)) *
          100,
      ) / 100;
    if (amount <= 0) return 0;

    await this.walletService.creditRefund(
      order.userId.toString(),
      amount,
      `${referencePrefix}-${order.orderId}`,
      session,
    );
    order.totalRefundedAmount = (order.totalRefundedAmount || 0) + amount;
    if (paidOnline > 0) {
      billing.paymentStatus = PaymentStatus.REFUNDED;
    }
    return amount;
  }

  async findAll(
    query: OrderQueryOptions,
    includeCustomer = false,
  ): Promise<IPaginatedResponse<OrderDocument>> {
    const paginateQueries: any = pick(query, paginateOptions);
    // `sort` is a whitelisted preset (never a field name from the client).
    if (query.sort === 'oldest') {
      paginateQueries.sortBy = 'createdAt';
      paginateQueries.sortOrder = 'asc';
    } else if (query.sort === 'newest') {
      paginateQueries.sortBy = 'createdAt';
      paginateQueries.sortOrder = 'desc';
    }

    const { searchTerm, ...remainingFilters } = query;

    const filterQuery = {};

    const search = query.search?.trim();
    if (search) {
      // Order number or phone, matched against explicit fields only.
      const digits = search.replace(/\D/g, '');
      const clauses: Record<string, unknown>[] = [
        { orderId: { $regex: escapeRegex(search), $options: 'i' } },
      ];
      if (digits.length >= 3) {
        const tail = digits.length > 10 ? digits.slice(-10) : digits;
        clauses.push({
          'shippingAddress.phoneNumber': { $regex: escapeRegex(tail) },
        });
      }
      filterQuery['$or'] = clauses;
    } else if (searchTerm) {
      filterQuery['$or'] = orderSearchableFields.map((field) => ({
        [field]: { $regex: escapeRegex(searchTerm), $options: 'i' },
      }));
    }

    if (Object.keys(remainingFilters).length) {
      Object.entries(remainingFilters).forEach(([key, value]) => {
        if (orderFilterableFields.includes(key) && value) {
          if (
            (key === 'userId' || key === 'addressId') &&
            Types.ObjectId.isValid(value as string)
          ) {
            filterQuery[key] = new Types.ObjectId(value as string);
          } else {
            filterQuery[key] = value;
          }
        }
      });
    }

    if (query.needsConfirmation === 'true') {
      filterQuery['needsConfirmation'] = true;
    }

    // Special handling for nested paymentStatus in remainingFilters if passed as such,
    // but DTO maps it to top level. Let's ensure it maps correctly to billingInfo.paymentStatus
    if (query.paymentStatus) {
      delete filterQuery['paymentStatus'];
      filterQuery['billingInfo.paymentStatus'] = query.paymentStatus;
    }

    const pagination = paginationHelpers.calculatePagination(paginateQueries);

    return await getPaginatedData<OrderDocument>({
      model: this.orderModel,
      paginationQuery: pagination,
      filterQuery,
      populate: includeCustomer
        ? ['addressId', { path: 'userId', select: ADMIN_ORDER_USER_SELECT }]
        : ['addressId'],
    }).then((res) =>
      includeCustomer
        ? { ...res, data: res.data.map((o) => withCustomerSummary(o)) }
        : res,
    );
  }

  /** Admin list: same as findAll plus a safe customer summary on userId. */
  findAllForAdmin(
    query: OrderQueryOptions,
  ): Promise<IPaginatedResponse<OrderDocument>> {
    return this.findAll(query, true);
  }

  async findAllByUser(
    userId: string,
    query: OrderQueryOptions,
  ): Promise<IPaginatedResponse<OrderDocument>> {
    query.userId = userId;
    return this.findAll(query);
  }

  async findOne(id: string): Promise<OrderDocument> {
    const order = await this.orderModel.findById(id).populate('addressId');
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  /** Admin detail: populates a safe customer summary on userId. */
  async findOneForAdmin(id: string): Promise<OrderDocument> {
    const order = await this.orderModel
      .findById(id)
      .select('+adminNotes')
      .populate('addressId')
      .populate('userId', ADMIN_ORDER_USER_SELECT);
    if (!order) throw new NotFoundException('Order not found');
    return withCustomerSummary(order) as OrderDocument;
  }

  /** Order counts, spend and shared-phone accounts for one customer. */
  async getCustomerHistory(userId: string): Promise<CustomerOrderHistoryDto> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user ID');
    }
    const uid = new Types.ObjectId(userId);
    const S = OrderStatus;
    const count = (statuses: string[]) => ({
      $sum: { $cond: [{ $in: ['$status', statuses] }, 1, 0] },
    });

    const [agg] = await this.orderModel.aggregate([
      { $match: { userId: uid } },
      // Keep only what the grouping needs (orders carry items, addresses...).
      {
        $project: {
          status: 1,
          createdAt: 1,
          'billingInfo.payableAmount': 1,
          'shippingAddress.phoneNumber': 1,
        },
      },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          delivered: count([S.DELIVERED]),
          deliveryFailed: count([S.DELIVERY_FAILED]),
          cancelled: count([S.CANCELLED]),
          returned: count([S.RETURNED]),
          refunded: count([S.REFUNDED]),
          // RETURN_REQUESTED counts as active: the order is still open (an
          // admin may reject the return and it goes back to DELIVERED), so it
          // is neither delivered nor returned yet.
          active: count([
            S.PENDING,
            S.CONFIRMED,
            S.PACKED,
            S.SHIPPED,
            S.RETURN_REQUESTED,
          ]),
          totalSpent: {
            $sum: {
              $cond: [
                { $eq: ['$status', S.DELIVERED] },
                { $ifNull: ['$billingInfo.payableAmount', 0] },
                0,
              ],
            },
          },
          firstOrderAt: { $min: '$createdAt' },
          lastOrderAt: { $max: '$createdAt' },
          phones: { $addToSet: '$shippingAddress.phoneNumber' },
        },
      },
    ]);

    const user = await this.userModel
      .findById(uid)
      .select('phoneNumber')
      .lean();

    const phones = new Set<string>();
    for (const p of [...(agg?.phones ?? []), user?.phoneNumber]) {
      const n = phoneMatchKey(p);
      if (n) phones.add(n);
    }

    let sharedPhoneAccounts: SharedPhoneAccountDto[] = [];
    if (phones.size) {
      const rows = await this.orderModel.aggregate([
        {
          $match: {
            userId: { $ne: uid },
            'shippingAddress.phoneNumber': { $exists: true, $ne: null },
          },
        },
        {
          $addFields: {
            _phone: {
              $let: {
                vars: {
                  digits: {
                    $reduce: {
                      input: {
                        $range: [
                          0,
                          { $strLenCP: '$shippingAddress.phoneNumber' },
                        ],
                      },
                      initialValue: '',
                      in: {
                        $let: {
                          vars: {
                            ch: {
                              $substrCP: [
                                '$shippingAddress.phoneNumber',
                                '$$this',
                                1,
                              ],
                            },
                          },
                          in: {
                            $cond: [
                              {
                                $and: [
                                  { $gte: ['$$ch', '0'] },
                                  { $lte: ['$$ch', '9'] },
                                ],
                              },
                              { $concat: ['$$value', '$$ch'] },
                              '$$value',
                            ],
                          },
                        },
                      },
                    },
                  },
                },
                in: {
                  $cond: [
                    { $gt: [{ $strLenCP: '$$digits' }, 11] },
                    {
                      $substrCP: [
                        '$$digits',
                        { $subtract: [{ $strLenCP: '$$digits' }, 11] },
                        11,
                      ],
                    },
                    '$$digits',
                  ],
                },
              },
            },
          },
        },
        { $match: { _phone: { $in: [...phones] } } },
        { $group: { _id: '$userId', orderCount: { $sum: 1 } } },
        { $sort: { orderCount: -1 } },
        { $limit: 20 },
      ]);

      const users = rows.length
        ? await this.userModel
            .find({ _id: { $in: rows.map((r) => r._id) } })
            .select('profile.fullName')
            .lean()
        : [];
      const names = new Map(
        users.map((u: any) => [String(u._id), u.profile?.fullName ?? null]),
      );
      sharedPhoneAccounts = rows.map((r) => ({
        userId: String(r._id),
        name: names.get(String(r._id)) ?? null,
        orderCount: r.orderCount,
      }));
    }

    return {
      userId,
      total: agg?.total ?? 0,
      delivered: agg?.delivered ?? 0,
      deliveryFailed: agg?.deliveryFailed ?? 0,
      cancelled: agg?.cancelled ?? 0,
      returned: agg?.returned ?? 0,
      refunded: agg?.refunded ?? 0,
      active: agg?.active ?? 0,
      totalSpent: agg?.totalSpent ?? 0,
      firstOrderAt: agg?.firstOrderAt ?? null,
      lastOrderAt: agg?.lastOrderAt ?? null,
      sharedPhoneAccounts,
    };
  }

  async getOrderByOrderId(
    userId: string,
    orderId: string,
  ): Promise<OrderDocument> {
    const isObjectId = Types.ObjectId.isValid(orderId);
    const filterQuery: any = {
      userId: new Types.ObjectId(userId),
    };

    if (isObjectId) {
      filterQuery.$or = [{ orderId }, { _id: new Types.ObjectId(orderId) }];
    } else {
      filterQuery.orderId = orderId;
    }

    const order = await this.orderModel
      .findOne(filterQuery)
      .populate('addressId');
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  async updatePaymentStatus(
    id: string,
    dto: UpdatePaymentStatusDto,
    actor: OrderActor,
  ): Promise<OrderDocument> {
    const order = await this.findOrderOrThrow(id);
    const fromStatus = order.status;
    const fromPayment = order.billingInfo.paymentStatus;
    const restore = this.snapshotOrderState(order);

    await this.inTransaction(async (session) => {
      order.billingInfo.paymentStatus = dto.status;
      if (dto.transactionId) {
        order.billingInfo.paymentTransactionId = dto.transactionId;
      }
      if (dto.failureReason) {
        order.billingInfo.paymentFailureReason = dto.failureReason;
      }

      // A successful payment confirms a PENDING order.
      if (
        dto.status === PaymentStatus.PAID &&
        order.status === OrderStatus.PENDING
      ) {
        order.status = OrderStatus.CONFIRMED;
        order.confirmedAt = new Date();
      }

      await order.save({ session });
      const statusChanged = order.status !== fromStatus;
      await this.audit.record(
        {
          orderId: order._id as Types.ObjectId,
          action: OrderAuditAction.PAYMENT_STATUS_UPDATED,
          ...(statusChanged ? { fromStatus, toStatus: order.status } : {}),
          actorId: actor.id,
          actorRole: actor.role,
          meta: { fromPaymentStatus: fromPayment, toPaymentStatus: dto.status },
        },
        session,
      );
    }, restore);

    void this.eventEmitter.emit(OrderEvents.ORDER_STATUS_UPDATED, {
      orderId: order.orderId,
      userId: order.userId?.toString(),
      status: order.status,
      paymentStatus: order.billingInfo.paymentStatus,
    });

    return order;
  }

  async cancelOrder(
    userId: string,
    orderId: string,
    dto: CancelOrderDto,
  ): Promise<OrderDocument> {
    const order = await this.orderModel.findOne({
      orderId,
      userId: new Types.ObjectId(userId),
    });
    if (!order) throw new NotFoundException('Order not found');

    // Only allow cancellation if order is PENDING or CONFIRMED
    const cancellableStatuses = [OrderStatus.PENDING, OrderStatus.CONFIRMED];
    if (!cancellableStatuses.includes(order.status)) {
      throw new BadRequestException(
        `Order cannot be cancelled in ${order.status} status`,
      );
    }

    return this.updateStatus(
      (order._id as Types.ObjectId).toString(),
      { status: OrderStatus.CANCELLED, reason: dto.reason },
      { id: userId, role: UserRole.CUSTOMER },
    );
  }

  async retryPayment(
    userId: string,
    orderId: string,
    dto: RetryPaymentDto,
  ): Promise<any> {
    const order = Types.ObjectId.isValid(orderId)
      ? await this.orderModel.findOne({
          $or: [{ _id: new Types.ObjectId(orderId) }, { orderId }],
          userId: new Types.ObjectId(userId),
        })
      : await this.orderModel.findOne({
          orderId,
          userId: new Types.ObjectId(userId),
        });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    assertPaymentMethodAllowed(dto.paymentMethod);

    // Only an order that has not been confirmed yet may change payment method.
    // Without this, a CONFIRMED/SHIPPED/DELIVERED order could be reset to PENDING.
    if (order.status !== OrderStatus.PENDING) {
      throw new BadRequestException(
        `Cannot change payment for an order that is ${order.status}`,
      );
    }

    if (order.billingInfo.paymentStatus === PaymentStatus.PAID) {
      throw new BadRequestException('Order is already paid');
    }

    // Same limits as checkout, using the amounts stored on the order.
    const bi = order.billingInfo;
    assertOrderAmountsAllowed(
      Math.max(0, (bi.totalAmount || 0) - (bi.discount || 0)),
      bi.couponDiscount || 0,
      bi.payableAmount,
      dto.paymentMethod,
    );

    order.billingInfo.paymentMethod = dto.paymentMethod;
    order.billingInfo.paymentAttempt =
      (order.billingInfo.paymentAttempt || 0) + 1;
    order.billingInfo.paymentFailureReason = undefined;

    // For COD: remain in PENDING status awaiting admin confirmation
    if (dto.paymentMethod === PaymentMethod.COD) {
      order.billingInfo.paymentStatus = PaymentStatus.PENDING;
      order.status = OrderStatus.PENDING;
      order.set('confirmedAt', undefined);
      const updatedOrder = await order.save();
      return {
        ...updatedOrder.toObject(),
        paymentResult: {
          status: PaymentStatus.PENDING,
        },
      };
    }

    // For online methods (CARD, MFS), re-delegate payment request
    const [paymentResult] = (await this.eventEmitter.emitAsync(
      OrderEvents.REQUEST_PAYMENT,
      new OrderPaymentRequestEvent({
        orderId: (order as any)._id.toString(),
        userId,
        totalAmount: order.billingInfo.payableAmount,
        paymentIntent: { method: dto.paymentMethod },
      }),
    )) as PaymentRequestResult[];

    if (!paymentResult || paymentResult.status === 'FAILED') {
      throw new BadRequestException('Payment initiation failed');
    }

    if (paymentResult.transactionId) {
      order.billingInfo.paymentTransactionId = paymentResult.transactionId;
    }

    if (paymentResult.status === 'PAID') {
      order.billingInfo.paymentStatus = PaymentStatus.PAID;
      order.status = OrderStatus.CONFIRMED;
      order.confirmedAt = new Date();
    } else {
      order.billingInfo.paymentStatus = PaymentStatus.PENDING;
    }

    const updatedOrder = await order.save();

    return {
      ...updatedOrder.toObject(),
      paymentResult,
    };
  }

  async getStats(): Promise<any> {
    const todayStart = dhakaStartOfDay(new Date());
    const isToday = { $gte: ['$createdAt', todayStart] };
    const countedForRevenue = {
      $not: [
        {
          $in: [
            '$status',
            [OrderStatus.CANCELLED, OrderStatus.DELIVERY_FAILED],
          ],
        },
      ],
    };
    // Status-keyed numbers use their own queries so they hit the status index
    // instead of scanning every order inside the big $group.
    const [stats, pendingConfirmation, shippedOutstanding, cod] =
      await Promise.all([
        this.orderModel.aggregate([
          {
            $group: {
              _id: null,
              totalOrders: { $sum: 1 },
              todayOrders: { $sum: { $cond: [isToday, 1, 0] } },
              todayRevenue: {
                $sum: {
                  $cond: [
                    { $and: [isToday, countedForRevenue] },
                    '$billingInfo.payableAmount',
                    0,
                  ],
                },
              },
              totalRevenue: {
                $sum: {
                  $cond: [
                    { $eq: ['$billingInfo.paymentStatus', PaymentStatus.PAID] },
                    '$billingInfo.payableAmount',
                    0,
                  ],
                },
              },
              pendingOrders: {
                $sum: {
                  $cond: [{ $eq: ['$status', OrderStatus.PENDING] }, 1, 0],
                },
              },
              confirmedOrders: {
                $sum: {
                  $cond: [{ $eq: ['$status', OrderStatus.CONFIRMED] }, 1, 0],
                },
              },
              shippedOrders: {
                $sum: {
                  $cond: [{ $eq: ['$status', OrderStatus.SHIPPED] }, 1, 0],
                },
              },
              deliveredOrders: {
                $sum: {
                  $cond: [{ $eq: ['$status', OrderStatus.DELIVERED] }, 1, 0],
                },
              },
              cancelledOrders: {
                $sum: {
                  $cond: [{ $eq: ['$status', OrderStatus.CANCELLED] }, 1, 0],
                },
              },
              deliveryFailedOrders: {
                $sum: {
                  $cond: [
                    { $eq: ['$status', OrderStatus.DELIVERY_FAILED] },
                    1,
                    0,
                  ],
                },
              },
            },
          },
        ]),
        this.orderModel.countDocuments({ status: OrderStatus.PENDING }),
        this.orderModel.countDocuments({ status: OrderStatus.SHIPPED }),
        this.orderModel.aggregate([
          {
            $match: {
              status: OrderStatus.SHIPPED,
              'billingInfo.paymentMethod': PaymentMethod.COD,
              'billingInfo.paymentStatus': { $ne: PaymentStatus.PAID },
            },
          },
          {
            $group: {
              _id: null,
              total: { $sum: '$billingInfo.payableAmount' },
            },
          },
        ]),
      ]);

    return {
      ...(stats[0] || {
        totalOrders: 0,
        todayOrders: 0,
        todayRevenue: 0,
        totalRevenue: 0,
        pendingOrders: 0,
        confirmedOrders: 0,
        shippedOrders: 0,
        deliveredOrders: 0,
        cancelledOrders: 0,
        deliveryFailedOrders: 0,
      }),
      pendingConfirmation,
      shippedOutstanding,
      codToCollect: cod[0]?.total ?? 0,
    };
  }

  /**
   * COD outcomes per Asia/Dhaka day: delivered (by deliveredAt), failed (by
   * deliveryFailedAt) and cancelled (by cancelledAt). Range is inclusive and
   * limited to 92 days; days without activity are returned as zeros.
   */
  async getCodReport(query: CodReportQueryDto): Promise<CodReportDay[]> {
    const range = dhakaRange(query.from, query.to);
    if ('error' in range) throw new BadRequestException(range.error);
    const { start, endExclusive, days } = range;

    const byDay = (dateField: string) => [
      {
        $match: {
          'billingInfo.paymentMethod': PaymentMethod.COD,
          [dateField]: { $gte: start, $lt: endExclusive },
        },
      },
      {
        $group: {
          _id: {
            $dateToString: {
              format: '%Y-%m-%d',
              date: `$${dateField}`,
              timezone: DHAKA_TZ,
            },
          },
          count: { $sum: 1 },
          amount: { $sum: '$billingInfo.payableAmount' },
        },
      },
    ];

    const [facets] = await this.orderModel.aggregate([
      {
        $match: {
          'billingInfo.paymentMethod': PaymentMethod.COD,
          $or: [
            { deliveredAt: { $gte: start, $lt: endExclusive } },
            { deliveryFailedAt: { $gte: start, $lt: endExclusive } },
            { cancelledAt: { $gte: start, $lt: endExclusive } },
          ],
        },
      },
      {
        $facet: {
          delivered: byDay('deliveredAt'),
          failed: byDay('deliveryFailedAt'),
          cancelled: byDay('cancelledAt'),
        },
      },
    ]);
    const pick = (name: string) =>
      new Map<string, { count: number; amount: number }>(
        ((facets?.[name] ?? []) as any[]).map((r) => [r._id, r]),
      );
    const delivered = pick('delivered');
    const failed = pick('failed');
    const cancelled = pick('cancelled');

    return days.map((date) => ({
      date,
      delivered: delivered.get(date)?.count ?? 0,
      deliveredAmount: delivered.get(date)?.amount ?? 0,
      failed: failed.get(date)?.count ?? 0,
      failedAmount: failed.get(date)?.amount ?? 0,
      cancelled: cancelled.get(date)?.count ?? 0,
    }));
  }

  async applyCoupon(userId: string, dto: ApplyCouponDto): Promise<BillingInfo> {
    const cart = await this.cartService.getCartDocument(userId);
    const discountedSubTotal = Math.max(
      0,
      (cart.totalAmount || 0) - (cart.totalDiscount || 0),
    );

    // Validate coupon
    const coupon = await this.couponService.validateCoupon({
      code: dto.code,
      userId,
      orderAmount: discountedSubTotal,
    });

    return await this.calculateBilling(cart, coupon);
  }

  async removeCoupon(userId: string): Promise<BillingInfo> {
    const cart = await this.cartService.getCartDocument(userId);
    return await this.calculateBilling(cart);
  }

  private async calculateBilling(
    cart: CartDocument,
    coupon?: CouponDocument,
    city?: string,
  ): Promise<BillingInfo> {
    const totalAmount = cart.totalAmount || 0;
    const itemLevelDiscount = cart.totalDiscount || 0;
    const discountedSubTotal = Math.max(0, totalAmount - itemLevelDiscount);
    let couponDiscount = 0;

    if (coupon && discountedSubTotal > 0) {
      if (coupon.discountType === DiscountType.PERCENTAGE) {
        const rawDiscount =
          Math.round(
            ((discountedSubTotal * coupon.discountValue) / 100) * 100,
          ) / 100;
        couponDiscount =
          coupon.maxDiscountAmount && coupon.maxDiscountAmount > 0
            ? Math.min(rawDiscount, coupon.maxDiscountAmount)
            : rawDiscount;
        couponDiscount = Math.min(couponDiscount, discountedSubTotal);
      } else if (coupon.discountType === DiscountType.FIXED_AMOUNT) {
        couponDiscount = Math.min(coupon.discountValue, discountedSubTotal);
      }
    }

    // Dynamic Delivery Fee calculation via DeliveryConfigService
    const deliveryResult =
      await this.deliveryConfigService.calculateDeliveryFee(
        discountedSubTotal,
        city,
        coupon
          ? { discountType: coupon.discountType, code: coupon.code }
          : undefined,
      );
    const deliveryCharge = deliveryResult.deliveryFee;

    const payableAmount = Math.max(
      0,
      discountedSubTotal - couponDiscount + deliveryCharge,
    );

    return {
      totalAmount,
      discount: itemLevelDiscount,
      appliedCouponId: coupon?._id,
      couponDiscount,
      deliveryCharge,
      payableAmount,
      walletUsed: 0,
      cashbackUsed: 0,
      paymentStatus: PaymentStatus.PENDING,
      paymentAttempt: 0,
    };
  }

  @OnEvent(PaymentEvents.PAYMENT_COMPLETED)
  async handlePaymentCompleted(event: PaymentCompletedEvent) {
    const order = Types.ObjectId.isValid(event.orderId)
      ? await this.orderModel.findById(event.orderId)
      : await this.orderModel.findOne({ orderId: event.orderId });

    if (!order) return;

    // Duplicate / late event for an order whose payment is already settled
    // (paid, or its money already went back to the wallet).
    if (
      order.billingInfo.paymentStatus === PaymentStatus.PAID ||
      order.billingInfo.paymentStatus === PaymentStatus.REFUNDED
    ) {
      return;
    }

    const expectedAmount =
      order.billingInfo.payableAmount -
      (order.billingInfo.walletUsed || 0) -
      (order.billingInfo.cashbackUsed || 0);
    if (
      typeof event.amount === 'number' &&
      Math.abs(event.amount - expectedAmount) >= 0.01
    ) {
      this.logger.warn(
        `Ignoring payment ${event.transactionId} for order ${order.orderId}: amount ${event.amount} != expected ${expectedAmount}`,
      );
      return;
    }

    if (
      order.status === OrderStatus.CANCELLED ||
      order.status === OrderStatus.DELIVERY_FAILED
    ) {
      // Paid after the order was cancelled / delivery failed (e.g. simulator
      // page left open): give the money back as wallet balance, never PAID.
      const reference =
        order.status === OrderStatus.CANCELLED
          ? `ORDER-CANCEL-${order.orderId}`
          : `ORDER-DELIVERY-FAILED-LATE-${order.orderId}-${event.transactionId}`;
      const session = await this.connection.startSession();
      try {
        await session.withTransaction(async () => {
          await this.walletService.creditRefund(
            order.userId.toString(),
            event.amount,
            reference,
            session,
          );
          order.billingInfo.paymentStatus = PaymentStatus.REFUNDED;
          order.billingInfo.paymentTransactionId = event.transactionId;
          order.totalRefundedAmount =
            (order.totalRefundedAmount || 0) + event.amount;
          await order.save({ session });
        });
      } finally {
        await session.endSession();
      }
      return;
    }

    order.billingInfo.paymentStatus = PaymentStatus.PAID;
    order.billingInfo.paymentTransactionId = event.transactionId;
    if (order.status === OrderStatus.PENDING) {
      order.status = OrderStatus.CONFIRMED;
      order.confirmedAt = event.paidAt || new Date();
    }
    await order.save();
  }

  @OnEvent(PaymentEvents.PAYMENT_FAILED)
  async handlePaymentFailed(event: PaymentFailedEvent) {
    const order = Types.ObjectId.isValid(event.orderId)
      ? await this.orderModel.findById(event.orderId)
      : await this.orderModel.findOne({ orderId: event.orderId });

    if (!order) return;

    order.billingInfo.paymentStatus = PaymentStatus.FAILED;
    order.billingInfo.paymentTransactionId = event.transactionId;
    order.billingInfo.paymentFailureReason = event.reason;
    await order.save();
  }

  private async generateNextOrderId(session?: any): Promise<string> {
    const now = new Date();
    const year = now.getFullYear().toString().slice(-2);
    const month = (now.getMonth() + 1).toString().padStart(2, '0');
    const day = now.getDate().toString().padStart(2, '0');
    const dateStr = `${year}${month}${day}`;

    // Atomic increment directly on MongoDB counters collection (no extra Mongoose schema needed)
    const result = await this.connection
      .collection('counters')
      .findOneAndUpdate(
        { _id: `order_${dateStr}` as any },
        { $inc: { seq: 1 } },
        {
          upsert: true,
          returnDocument: 'after',
          session: session || undefined,
        },
      );

    const seq = (result as any)?.seq ?? (result as any)?.value?.seq ?? 1;
    const sequence = seq.toString().padStart(4, '0');
    return `ORD-${dateStr}-${sequence}`; // e.g. ORD-260915-0001
  }
}
