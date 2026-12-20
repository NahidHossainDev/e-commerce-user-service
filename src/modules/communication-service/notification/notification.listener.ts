import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { SmsService } from './providers/sms.service';
import { OrderCreatedEvent, OrderEvents } from 'src/common/events/order.events';
import { OrderStatus } from 'src/common/interface';
import { config } from 'src/config';
import {
  Order,
  OrderDocument,
} from 'src/modules/order-service/order/schemas/order.schema';
import { REFUND_NOTIFICATION_EVENTS } from 'src/modules/order-service/refund/constants/refund.constants';
import {
  PaymentCompletedEvent,
  PaymentEvents,
  RefundInitiatedEvent,
} from 'src/modules/payment-service/payment/payment.events';
import {
  AUTH_EVENTS,
  PasswordResetRequestedEvent,
  PhoneOtpRequestedEvent,
  UserRegisteredEvent,
  UserResendVerificationEvent,
} from '../../user-service/auth/events/auth.events';
import {
  NotificationCategory,
  NotificationType,
} from './interfaces/notification.interface';
import { NotificationService } from './notification.service';

/** " Courier: X. Tracking no: Y. Track: URL" for whatever is present. */
function shippingDetails(event: {
  courierName?: string;
  trackingNumber?: string;
  trackingUrl?: string;
}): string {
  const parts: string[] = [];
  if (event.courierName) parts.push(`Courier: ${event.courierName}.`);
  if (event.trackingNumber) parts.push(`Tracking no: ${event.trackingNumber}.`);
  if (event.trackingUrl) parts.push(`Track: ${event.trackingUrl}`);
  return parts.length ? ` ${parts.join(' ')}` : '';
}

/** Short SMS texts for the order events customers get by SMS. */
export const orderSmsText = {
  placed: (orderId: string, payableAmount: number) =>
    `Order ${orderId} placed. Please pay ৳${payableAmount} in cash on delivery. Thank you!`,
  shipped: (
    orderId: string,
    details: { courierName?: string; trackingNumber?: string },
  ) => `Your order ${orderId} is on its way.${shippingDetails(details)}`,
  delivered: (orderId: string) =>
    `Order ${orderId} has been delivered. Thank you for shopping with us!`,
};

/** Tells the customer when money was returned to their wallet. */
const walletNote = (amount?: number): string =>
  amount && amount > 0
    ? ` ৳${amount.toLocaleString('en-US', { maximumFractionDigits: 2 })} has been added to your wallet.`
    : '';

@Injectable()
export class NotificationListener {
  private readonly logger = new Logger(NotificationListener.name);

  constructor(
    private readonly notificationService: NotificationService,
    private readonly smsService: SmsService,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
  ) {}

  // ============================================================================
  // Transactional Notifications: Orders
  // ============================================================================

  @OnEvent(OrderEvents.ORDER_CREATED)
  async handleOrderCreatedEvent(event: OrderCreatedEvent) {
    this.logger.log(
      `Handling order created notification for order: ${event.orderId}`,
    );
    try {
      await this.notificationService.send({
        recipientId: event.userId,
        type: NotificationType.TRANSACTIONAL,
        category: NotificationCategory.ORDER_PLACED,
        title: 'Order Placed Successfully',
        message: `Your order #${event.orderId} of amount ৳${event.payableAmount} has been placed successfully.`,
        data: {
          orderId: event.orderId,
          payableAmount: event.payableAmount,
          totalAmount: event.totalAmount,
          itemCount: event.items?.length,
          url: `/user/orders/${event.orderId}`,
        },
      });
    } catch (error) {
      this.logger.error(
        `Failed to send order placed notification for order ${event.orderId}:`,
        error,
      );
    }
    await this.sendOrderSms(
      event.orderId,
      orderSmsText.placed(event.orderId, event.payableAmount),
    );
  }

  /** SMS goes to the delivery contact phone on the order. Never throws. */
  private async sendOrderSms(orderId: string, text: string) {
    try {
      const order = await this.orderModel
        .findOne({ orderId }, { shippingAddress: 1 })
        .lean();
      await this.smsService.send(order?.shippingAddress?.phoneNumber, text);
    } catch (error) {
      this.logger.error(`Failed to send order SMS for ${orderId}:`, error);
    }
  }

  @OnEvent(OrderEvents.ORDER_STATUS_UPDATED)
  async handleOrderStatusUpdatedEvent(event: {
    orderId: string;
    userId?: string;
    status: OrderStatus;
    reason?: string;
    refundedToWallet?: number;
    courierName?: string;
    trackingNumber?: string;
    trackingUrl?: string;
  }) {
    this.logger.log(
      `Handling order status updated event for order: ${event.orderId} -> ${event.status}`,
    );

    try {
      let recipientId = event.userId;
      if (!recipientId) {
        const order = await this.orderModel
          .findOne({ orderId: event.orderId }, { userId: 1 })
          .lean();
        recipientId = order?.userId?.toString();
      }

      if (!recipientId) {
        this.logger.warn(
          `Could not determine recipient for order status update on order: ${event.orderId}`,
        );
        return;
      }

      let category: NotificationCategory;
      let title: string;
      let message: string;

      switch (event.status) {
        case OrderStatus.CONFIRMED:
          category = NotificationCategory.ORDER_CONFIRMED;
          title = 'Order Confirmed';
          message = `Your order #${event.orderId} has been confirmed and is being processed.`;
          break;

        case OrderStatus.SHIPPED:
          category = NotificationCategory.ORDER_SHIPPED;
          title = 'Order Shipped / Out for Delivery';
          message = `Great news! Your order #${event.orderId} has been shipped and is on its way to you.${shippingDetails(event)}`;
          break;

        case OrderStatus.DELIVERED:
          category = NotificationCategory.ORDER_DELIVERED;
          title = 'Order Delivered';
          message = `Your order #${event.orderId} has been delivered. Thank you for shopping with us!`;
          break;

        case OrderStatus.CANCELLED:
          category = NotificationCategory.ORDER_CANCELLED;
          title = 'Order Cancelled';
          message = `Your order #${event.orderId} has been cancelled.${event.reason ? ` Reason: ${event.reason}` : ''}${walletNote(event.refundedToWallet)}`;
          break;

        case OrderStatus.DELIVERY_FAILED:
          category = NotificationCategory.ORDER_DELIVERY_FAILED;
          title = 'Delivery Failed';
          message = `We could not deliver your order #${event.orderId}.${event.reason ? ` Reason: ${event.reason}` : ''} The items have been returned to stock.${walletNote(event.refundedToWallet)}`;
          break;

        default:
          return;
      }

      await this.notificationService.send({
        recipientId,
        type: NotificationType.TRANSACTIONAL,
        category,
        title,
        message,
        data: {
          orderId: event.orderId,
          status: event.status,
          reason: event.reason,
          url: `/user/orders/${event.orderId}`,
        },
      });

      if (event.status === OrderStatus.SHIPPED) {
        await this.sendOrderSms(
          event.orderId,
          orderSmsText.shipped(event.orderId, event),
        );
      } else if (event.status === OrderStatus.DELIVERED) {
        await this.sendOrderSms(
          event.orderId,
          orderSmsText.delivered(event.orderId),
        );
      }
    } catch (error) {
      this.logger.error(
        `Failed to process order status notification for order ${event.orderId}:`,
        error,
      );
    }
  }

  // ============================================================================
  // Transactional Notifications: Payments
  // ============================================================================

  @OnEvent(PaymentEvents.PAYMENT_COMPLETED)
  async handlePaymentCompletedEvent(event: PaymentCompletedEvent) {
    this.logger.log(
      `Handling payment completed notification for order: ${event.orderId}`,
    );
    try {
      await this.notificationService.send({
        recipientId: event.userId,
        type: NotificationType.TRANSACTIONAL,
        category: NotificationCategory.PAYMENT_SUCCESS,
        title: 'Payment Successful',
        message: `Payment of ৳${event.amount} for order #${event.orderId} was completed successfully.`,
        data: {
          orderId: event.orderId,
          paymentId: event.paymentId,
          transactionId: event.transactionId,
          amount: event.amount,
          method: event.method,
          url: '/user/orders',
        },
      });
    } catch (error) {
      this.logger.error(
        `Failed to send payment success notification for order ${event.orderId}:`,
        error,
      );
    }
  }

  // ============================================================================
  // Transactional Notifications: Refunds
  // ============================================================================

  @OnEvent(REFUND_NOTIFICATION_EVENTS.REFUND_COMPLETED)
  async handleRefundCompletedEvent(event: {
    refundId: string;
    userId: string;
    amount: number;
  }) {
    this.logger.log(
      `Handling refund completed notification for refund: ${event.refundId}`,
    );
    try {
      await this.notificationService.send({
        recipientId: event.userId,
        type: NotificationType.TRANSACTIONAL,
        category: NotificationCategory.REFUND_PROCESSED,
        title: 'Refund Processed',
        message: `Your refund of ৳${event.amount} (Ref: ${event.refundId}) has been successfully processed.`,
        data: {
          refundId: event.refundId,
          amount: event.amount,
          url: '/user/orders',
        },
      });
    } catch (error) {
      this.logger.error(
        `Failed to send refund notification for refund ${event.refundId}:`,
        error,
      );
    }
  }

  private async notifyRefund(
    userId: string,
    refundId: string,
    title: string,
    message: string,
    extra: Record<string, unknown> = {},
  ) {
    try {
      await this.notificationService.send({
        recipientId: userId,
        type: NotificationType.TRANSACTIONAL,
        category: NotificationCategory.REFUND_PROCESSED,
        title,
        message,
        data: {
          refundId,
          url:
            typeof extra.orderId === 'string'
              ? `/user/orders/${extra.orderId}`
              : '/user/orders',
          ...extra,
        },
      });
    } catch (error) {
      this.logger.error(
        `Failed to send refund notification for refund ${refundId}:`,
        error,
      );
    }
  }

  @OnEvent(REFUND_NOTIFICATION_EVENTS.REFUND_REQUESTED)
  async handleRefundRequestedEvent(event: {
    refundId: string;
    userId: string;
    orderId: string;
    amount: number;
  }) {
    await this.notifyRefund(
      event.userId,
      event.refundId,
      'Refund Requested',
      `We received your refund request ${event.refundId} for order ${event.orderId} (৳${event.amount}). We will review it shortly.`,
      { orderId: event.orderId, amount: event.amount },
    );
  }

  @OnEvent(REFUND_NOTIFICATION_EVENTS.REFUND_APPROVED)
  async handleRefundApprovedEvent(event: {
    refundId: string;
    userId: string;
    amount: number;
  }) {
    await this.notifyRefund(
      event.userId,
      event.refundId,
      'Refund Approved',
      `Your refund ${event.refundId} of ৳${event.amount} has been approved and will be processed soon.`,
      { amount: event.amount },
    );
  }

  @OnEvent(REFUND_NOTIFICATION_EVENTS.REFUND_REJECTED)
  async handleRefundRejectedEvent(event: {
    refundId: string;
    userId: string;
    reason: string;
  }) {
    await this.notifyRefund(
      event.userId,
      event.refundId,
      'Refund Rejected',
      `Your refund request ${event.refundId} was rejected. Reason: ${event.reason}`,
      { reason: event.reason },
    );
  }

  @OnEvent(REFUND_NOTIFICATION_EVENTS.REFUND_FAILED)
  async handleRefundFailedEvent(event: {
    refundId: string;
    userId: string;
    error: string;
  }) {
    await this.notifyRefund(
      event.userId,
      event.refundId,
      'Refund Failed',
      `We could not complete refund ${event.refundId}. Our team will contact you.`,
    );
  }

  @OnEvent(PaymentEvents.REFUND_INITIATED)
  async handlePaymentRefundInitiatedEvent(event: RefundInitiatedEvent) {
    const order = Types.ObjectId.isValid(event.orderId)
      ? await this.orderModel.findById(event.orderId).select('userId orderId')
      : null;
    if (!order) {
      this.logger.warn(
        `Payment refund initiated for unknown order ${event.orderId}`,
      );
      return;
    }
    await this.notifyRefund(
      order.userId.toString(),
      event.transactionId,
      'Refund Initiated',
      `A refund of ৳${event.amount} for order ${order.orderId} has been initiated.`,
      { orderId: order.orderId, amount: event.amount },
    );
  }

  // ============================================================================
  // System / Account Notifications
  // ============================================================================

  @OnEvent(AUTH_EVENTS.PHONE_OTP_REQUESTED)
  handlePhoneOtpRequestedEvent(event: PhoneOtpRequestedEvent) {
    if (config.sms.provider === 'console') {
      this.logger.log(
        `[SMS console] OTP for ${event.phoneNumber}: ${event.rawOtp}`,
      );
      return;
    }
    // Unreachable today: PhoneAuthService refuses OTP requests without a provider.
    this.logger.error(
      `No SMS provider configured; OTP for ${event.phoneNumber} was not sent`,
    );
  }

  @OnEvent(AUTH_EVENTS.USER_REGISTERED)
  async handleUserRegisteredEvent(event: UserRegisteredEvent) {
    this.logger.log(`Handling user registered event for: ${event.email}`);

    // Send email verification
    try {
      await this.notificationService.sendEmailVerification(
        event.email,
        event.rawVerificationToken,
        event.fullName,
      );
    } catch (error) {
      this.logger.error(
        `Failed to send verification email to ${event.email}`,
        error,
      );
    }

    // Also send in-app welcome notification if userId is present
    if (event.userId) {
      try {
        await this.notificationService.send({
          recipientId: event.userId,
          type: NotificationType.SYSTEM,
          category: NotificationCategory.ACCOUNT_WELCOME,
          title: 'Welcome to our store! 🎉',
          message: `Hello ${event.fullName}, welcome aboard! We are delighted to have you with us.`,
          data: {
            url: '/',
          },
        });
      } catch (error) {
        this.logger.error(
          `Failed to send in-app welcome notification for ${event.userId}:`,
          error,
        );
      }
    }
  }

  @OnEvent(AUTH_EVENTS.USER_RESEND_VERIFICATION)
  async handleUserResendVerificationEvent(event: UserResendVerificationEvent) {
    this.logger.log(
      `Handling user resend verification event for: ${event.email}`,
    );
    try {
      await this.notificationService.sendEmailVerification(
        event.email,
        event.rawVerificationToken,
        event.fullName,
      );
    } catch (error) {
      this.logger.error(
        `Failed to resend verification email to ${event.email}`,
        error,
      );
    }
  }

  @OnEvent(AUTH_EVENTS.PASSWORD_RESET_REQUESTED)
  async handlePasswordResetRequestedEvent(event: PasswordResetRequestedEvent) {
    this.logger.log(
      `Handling password reset requested event for: ${event.email}`,
    );
    try {
      await this.notificationService.sendPasswordReset(
        event.email,
        event.token,
        event.fullName,
      );
    } catch (error) {
      this.logger.error(
        `Failed to send password reset email to ${event.email}`,
        error,
      );
    }
  }
}
