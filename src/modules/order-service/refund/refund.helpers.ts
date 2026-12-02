import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Model, Types } from 'mongoose';
import { OrderDocument } from '../order/schemas/order.schema';
import {
  EVIDENCE_REQUIRED_REASONS,
  MAX_REFUND_AMOUNT_PER_USER_PER_MONTH,
  MAX_REFUNDS_PER_USER_PER_MONTH,
  REFUND_ERROR_MESSAGES,
  REFUND_WINDOW_DAYS,
  REFUNDABLE_ORDER_STATUSES,
  RESTORE_TO_DAMAGED_INVENTORY,
  RESTORE_TO_SELLABLE_INVENTORY,
} from './constants/refund.constants';
import { CreateRefundRequestDto } from './dto/refund.dto';
import {
  RefundAmount,
  RefundDocument,
  RefundReason,
  RefundStatus,
  RefundType,
} from './schemas/refund.schema';

import { generateRefundId as generateRefundIdUtil } from './utils/refund.utils';

export const generateRefundId = (): string => {
  return generateRefundIdUtil();
};

export const validateOrderOwnership = async (
  orderModel: Model<OrderDocument>,
  orderId: string,
  userId: string,
): Promise<OrderDocument> => {
  const order = await orderModel.findById(orderId);
  if (!order) {
    throw new NotFoundException(REFUND_ERROR_MESSAGES.ORDER_NOT_FOUND);
  }

  if (order.userId.toString() !== userId) {
    throw new UnauthorizedException(REFUND_ERROR_MESSAGES.UNAUTHORIZED_ACCESS);
  }

  return order;
};

export const validateRefundEligibility = (order: OrderDocument): void => {
  if (!REFUNDABLE_ORDER_STATUSES.includes(order.status)) {
    throw new BadRequestException(REFUND_ERROR_MESSAGES.ORDER_NOT_ELIGIBLE);
  }

  const deliveredAt = order.deliveredAt || order.shippedAt;
  if (deliveredAt) {
    const daysSinceDelivery = Math.floor(
      (Date.now() - deliveredAt.getTime()) / (1000 * 60 * 60 * 24),
    );
    if (daysSinceDelivery > REFUND_WINDOW_DAYS.STANDARD) {
      throw new BadRequestException(
        REFUND_ERROR_MESSAGES.REFUND_WINDOW_EXPIRED,
      );
    }
  }
};

export const checkExistingRefund = async (
  refundModel: Model<RefundDocument>,
  orderId: Types.ObjectId,
): Promise<void> => {
  const existingRefund = await refundModel.findOne({
    orderId,
    status: {
      $nin: [RefundStatus.REJECTED, RefundStatus.CANCELLED],
    },
  });

  if (existingRefund) {
    throw new ConflictException(REFUND_ERROR_MESSAGES.REFUND_ALREADY_EXISTS);
  }
};

export const validateRefundItems = (
  refundItems: { productId: string; quantity: number }[],
  order: OrderDocument,
): void => {
  for (const refundItem of refundItems) {
    const orderItem = order.items.find(
      (item) => item.productId.toString() === refundItem.productId,
    );

    if (!orderItem) {
      throw new BadRequestException(
        `Product ${refundItem.productId} not found in order`,
      );
    }

    if (refundItem.quantity > orderItem.quantity) {
      throw new BadRequestException(
        `Refund quantity exceeds ordered quantity for product ${refundItem.productId}`,
      );
    }
  }
};

export const checkUserRefundLimits = async (
  refundModel: Model<RefundDocument>,
  userId: string,
): Promise<void> => {
  const startOfMonth = new Date();
  startOfMonth.setDate(1);
  startOfMonth.setHours(0, 0, 0, 0);

  const refundsThisMonth = await refundModel.find({
    userId: new Types.ObjectId(userId),
    'timeline.requestedAt': { $gte: startOfMonth },
    status: { $ne: RefundStatus.REJECTED },
  });

  if (refundsThisMonth.length >= MAX_REFUNDS_PER_USER_PER_MONTH) {
    throw new BadRequestException('Monthly refund request limit exceeded');
  }

  const totalRefundedAmount = refundsThisMonth.reduce(
    (sum, refund) => sum + refund.refundAmount.totalRefundAmount,
    0,
  );

  if (totalRefundedAmount >= MAX_REFUND_AMOUNT_PER_USER_PER_MONTH) {
    throw new BadRequestException('Monthly refund amount limit exceeded');
  }
};

export const checkEvidenceRequirements = (
  dto: CreateRefundRequestDto,
): void => {
  if (EVIDENCE_REQUIRED_REASONS.includes(dto.reason)) {
    if (
      !dto.evidence ||
      (!dto.evidence.images?.length &&
        !dto.evidence.videos?.length &&
        !dto.evidence.description)
    ) {
      throw new BadRequestException(
        REFUND_ERROR_MESSAGES.INSUFFICIENT_EVIDENCE,
      );
    }
  }
};

/**
 * Refunds never exceed what the customer actually paid.
 *
 * - FULL: `payableAmount` (items after item and coupon discounts + delivery).
 *   The coupon discount was never paid, so it is not refunded as money
 *   (`couponRefund` stays 0; the coupon usage itself is restored elsewhere).
 * - PARTIAL: the selected items' line totals (already net of item discounts)
 *   minus their proportional share of the coupon discount, plus the same
 *   share of the delivery charge.
 * - SHIPPING: the delivery charge.
 */
export const calculateRefundAmount = (
  order: OrderDocument,
  dto: CreateRefundRequestDto,
): RefundAmount => {
  const billing = order.billingInfo;
  const deliveryCharge = billing.deliveryCharge || 0;
  const couponDiscount = billing.couponDiscount || 0;
  const itemsNet = Math.max(0, (billing.totalAmount || 0) - (billing.discount || 0));

  let itemsTotal = 0;
  let shippingRefund = 0;
  const taxRefund = 0;

  if (dto.refundType === RefundType.FULL) {
    shippingRefund = deliveryCharge;
    itemsTotal = Math.max(0, (billing.payableAmount || 0) - deliveryCharge);
  } else if (dto.refundType === RefundType.PARTIAL) {
    let selectedItemsTotal = 0;
    for (const refundItem of dto.items ?? []) {
      const orderItem = order.items.find(
        (item) => item.productId.toString() === refundItem.productId,
      );
      if (orderItem && orderItem.quantity > 0) {
        const qty = Math.min(refundItem.quantity, orderItem.quantity);
        selectedItemsTotal += orderItem.total * (qty / orderItem.quantity);
      }
    }

    const share = itemsNet > 0 ? Math.min(1, selectedItemsTotal / itemsNet) : 0;
    itemsTotal = Math.max(0, selectedItemsTotal - couponDiscount * share);
    shippingRefund = deliveryCharge * share;
  } else if (dto.refundType === RefundType.SHIPPING) {
    shippingRefund = deliveryCharge;
  }

  const round = (n: number) => Math.round(n * 100) / 100;
  itemsTotal = round(itemsTotal);
  shippingRefund = round(shippingRefund);

  const totalRefundAmount = Math.min(
    round(itemsTotal + shippingRefund + taxRefund),
    billing.payableAmount || 0,
  );

  return {
    itemsTotal,
    shippingRefund,
    taxRefund,
    couponRefund: 0,
    walletRefund: 0,
    processingFee: 0,
    restockingFee: 0,
    totalRefundAmount,
    currency: 'BDT',
  } as RefundAmount;
};

export const calculateTotalRefundAmount = (
  refundAmount: RefundAmount,
): number => {
  return (
    refundAmount.itemsTotal +
    refundAmount.shippingRefund +
    refundAmount.taxRefund +
    refundAmount.couponRefund +
    refundAmount.walletRefund -
    refundAmount.processingFee -
    refundAmount.restockingFee
  );
};

export const generateUniqueRefundId = async (
  refundModel: Model<RefundDocument>,
): Promise<string> => {
  let refundId = '';
  let exists = true;

  while (exists) {
    refundId = generateRefundId();
    const existing = await refundModel.findOne({ refundId });
    exists = !!existing;
  }

  return refundId;
};

export const shouldRestoreStock = (reason: RefundReason): boolean => {
  return (
    RESTORE_TO_SELLABLE_INVENTORY.includes(reason) ||
    RESTORE_TO_DAMAGED_INVENTORY.includes(reason)
  );
};

export const isStockSellable = (reason: RefundReason): boolean => {
  return RESTORE_TO_SELLABLE_INVENTORY.includes(reason);
};

export const isStockDamaged = (reason: RefundReason): boolean => {
  return RESTORE_TO_DAMAGED_INVENTORY.includes(reason);
};
