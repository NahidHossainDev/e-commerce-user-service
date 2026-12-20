import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { OrderStatus } from 'src/common/interface';
import { Order } from 'src/modules/order-service/order/schemas/order.schema';
import {
  NotificationCategory,
  NotificationType,
} from './interfaces/notification.interface';
import { NotificationListener } from './notification.listener';
import { NotificationService } from './notification.service';
import { SmsService } from './providers/sms.service';

describe('NotificationListener', () => {
  let listener: NotificationListener;
  let notificationService: any;
  let orderModel: any;
  let smsService: any;

  beforeEach(async () => {
    notificationService = {
      send: jest.fn().mockResolvedValue(undefined),
      sendEmailVerification: jest.fn().mockResolvedValue(true),
      sendPasswordReset: jest.fn().mockResolvedValue(true),
    };

    orderModel = {
      findOne: jest.fn(),
    };
    smsService = { send: jest.fn().mockResolvedValue(true) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationListener,
        {
          provide: NotificationService,
          useValue: notificationService,
        },
        { provide: SmsService, useValue: smsService },
        {
          provide: getModelToken(Order.name),
          useValue: orderModel,
        },
      ],
    }).compile();

    listener = module.get<NotificationListener>(NotificationListener);
  });

  it('should be defined', () => {
    expect(listener).toBeDefined();
  });

  describe('handleOrderCreatedEvent', () => {
    it('should create order placed notification', async () => {
      const event = {
        orderId: 'ORD-1001',
        userId: 'user-123',
        items: [{ productId: 'p1', name: 'Item 1', quantity: 1 }],
        totalAmount: 100,
        payableAmount: 100,
        timestamp: new Date(),
      };

      await listener.handleOrderCreatedEvent(event);

      expect(notificationService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'user-123',
          type: NotificationType.TRANSACTIONAL,
          category: NotificationCategory.ORDER_PLACED,
          title: 'Order Placed Successfully',
        }),
      );
    });
  });

  describe('handlePaymentCompletedEvent', () => {
    it('should create payment success notification', async () => {
      const event: any = {
        paymentId: 'pay-1',
        transactionId: 'tx-1',
        orderId: 'ORD-1001',
        userId: 'user-123',
        amount: 100,
        method: 'STRIPE',
        paidAt: new Date(),
      };

      await listener.handlePaymentCompletedEvent(event);

      expect(notificationService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'user-123',
          type: NotificationType.TRANSACTIONAL,
          category: NotificationCategory.PAYMENT_SUCCESS,
          title: 'Payment Successful',
        }),
      );
    });
  });

  describe('handleOrderStatusUpdatedEvent', () => {
    it('should create order confirmed notification', async () => {
      await listener.handleOrderStatusUpdatedEvent({
        orderId: 'ORD-1001',
        userId: 'user-123',
        status: OrderStatus.CONFIRMED,
      });

      expect(notificationService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'user-123',
          category: NotificationCategory.ORDER_CONFIRMED,
          title: 'Order Confirmed',
        }),
      );
    });

    it('should create order shipped notification', async () => {
      await listener.handleOrderStatusUpdatedEvent({
        orderId: 'ORD-1001',
        userId: 'user-123',
        status: OrderStatus.SHIPPED,
      });

      expect(notificationService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'user-123',
          category: NotificationCategory.ORDER_SHIPPED,
        }),
      );
    });

    it('includes courier details in the shipped notification when present', async () => {
      await listener.handleOrderStatusUpdatedEvent({
        orderId: 'ORD-1001',
        userId: 'user-123',
        status: OrderStatus.SHIPPED,
        courierName: 'Pathao',
        trackingNumber: 'T-1',
        trackingUrl: 'https://t.example.com/1',
      });
      const arg = notificationService.send.mock.calls.at(-1)[0];
      expect(arg.message).toContain('Courier: Pathao.');
      expect(arg.message).toContain('Tracking no: T-1.');
      expect(arg.message).toContain('Track: https://t.example.com/1');
    });

    it('should create order delivered notification', async () => {
      await listener.handleOrderStatusUpdatedEvent({
        orderId: 'ORD-1001',
        userId: 'user-123',
        status: OrderStatus.DELIVERED,
      });

      expect(notificationService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'user-123',
          category: NotificationCategory.ORDER_DELIVERED,
        }),
      );
    });

    it('should create order cancelled notification', async () => {
      await listener.handleOrderStatusUpdatedEvent({
        orderId: 'ORD-1001',
        userId: 'user-123',
        status: OrderStatus.CANCELLED,
        reason: 'Customer requested',
      });

      expect(notificationService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'user-123',
          category: NotificationCategory.ORDER_CANCELLED,
          title: 'Order Cancelled',
        }),
      );
    });

    it('should create delivery failed notification', async () => {
      await listener.handleOrderStatusUpdatedEvent({
        orderId: 'ORD-1001',
        userId: 'user-123',
        status: OrderStatus.DELIVERY_FAILED,
        reason: 'Customer refused',
      });

      expect(notificationService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'user-123',
          category: NotificationCategory.ORDER_DELIVERY_FAILED,
          title: 'Delivery Failed',
          message: expect.stringContaining('Reason: Customer refused'),
        }),
      );
    });

    it('mentions the wallet credit on delivery failed and cancelled', async () => {
      for (const status of [
        OrderStatus.DELIVERY_FAILED,
        OrderStatus.CANCELLED,
      ]) {
        notificationService.send.mockClear();
        await listener.handleOrderStatusUpdatedEvent({
          orderId: 'ORD-1001',
          userId: 'user-123',
          status,
          reason: 'x',
          refundedToWallet: 1250,
        });
        expect(notificationService.send).toHaveBeenCalledWith(
          expect.objectContaining({
            message: expect.stringContaining(
              '৳1,250 has been added to your wallet.',
            ),
          }),
        );
      }
    });

    it('should fetch order recipient if userId is not in event', async () => {
      orderModel.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({ userId: 'user-fetched' }),
      });

      await listener.handleOrderStatusUpdatedEvent({
        orderId: 'ORD-999',
        status: OrderStatus.CONFIRMED,
      });

      expect(notificationService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'user-fetched',
          category: NotificationCategory.ORDER_CONFIRMED,
        }),
      );
    });
  });

  describe('handleRefundCompletedEvent', () => {
    it('should create refund processed notification', async () => {
      await listener.handleRefundCompletedEvent({
        refundId: 'REF-100',
        userId: 'user-123',
        amount: 50,
      });

      expect(notificationService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientId: 'user-123',
          category: NotificationCategory.REFUND_PROCESSED,
          title: 'Refund Processed',
        }),
      );
    });
  });

  describe('order SMS', () => {
    const withPhone = (phone?: string) =>
      orderModel.findOne.mockReturnValue({
        lean: jest
          .fn()
          .mockResolvedValue({
            userId: 'u1',
            shippingAddress: { phoneNumber: phone },
          }),
      });

    it('texts the delivery phone when an order is placed', async () => {
      withPhone('+8801712345678');
      await listener.handleOrderCreatedEvent({
        orderId: 'ORD-1',
        userId: 'u1',
        items: [],
        totalAmount: 300,
        payableAmount: 370,
        timestamp: new Date(),
      } as any);
      expect(smsService.send).toHaveBeenCalledWith(
        '+8801712345678',
        expect.stringContaining('ORD-1'),
      );
      expect(smsService.send.mock.calls[0][1]).toContain('৳370');
    });

    it('texts on SHIPPED with courier details and on DELIVERED', async () => {
      withPhone('+8801712345678');
      await listener.handleOrderStatusUpdatedEvent({
        orderId: 'ORD-1',
        userId: 'u1',
        status: OrderStatus.SHIPPED,
        courierName: 'Pathao',
        trackingNumber: 'T123',
      });
      await listener.handleOrderStatusUpdatedEvent({
        orderId: 'ORD-1',
        userId: 'u1',
        status: OrderStatus.DELIVERED,
      });
      expect(smsService.send).toHaveBeenCalledTimes(2);
      expect(smsService.send.mock.calls[0][1]).toContain('Pathao');
      expect(smsService.send.mock.calls[1][1]).toContain('delivered');
    });

    it('does not text on other statuses', async () => {
      withPhone('+8801712345678');
      await listener.handleOrderStatusUpdatedEvent({
        orderId: 'ORD-1',
        userId: 'u1',
        status: OrderStatus.CONFIRMED,
      });
      expect(smsService.send).not.toHaveBeenCalled();
    });

    it('does not break the in-app notification when the SMS fails', async () => {
      withPhone('+8801712345678');
      smsService.send.mockRejectedValue(new Error('gateway down'));
      await expect(
        listener.handleOrderStatusUpdatedEvent({
          orderId: 'ORD-1',
          userId: 'u1',
          status: OrderStatus.DELIVERED,
        }),
      ).resolves.toBeUndefined();
      expect(notificationService.send).toHaveBeenCalled();
    });
  });
});
