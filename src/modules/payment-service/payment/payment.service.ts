import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, FilterQuery, Model, Types } from 'mongoose';
import { AppCurrency, paginateOptions } from 'src/common/constants';
import { config } from 'src/config';
import {
  OrderPaymentRequestEvent,
  PaymentRequestResult,
} from 'src/common/events/order.events';
import {
  IPaginatedResponse,
  PaymentMethod,
  PaymentStatus,
} from 'src/common/interface';
import { escapeRegex, paginationHelpers, pick } from 'src/utils/helpers';
import { getPaginatedData } from 'src/utils/mongodb/getPaginatedData';
import { allowOnlinePayments } from 'src/modules/order-service/order/order-policy.config';
import {
  Order,
  OrderDocument,
  OrderStatus,
} from 'src/modules/order-service/order/schemas/order.schema';
import { WalletBalanceType } from '../wallet/interface/wallet.interface';
import { WalletService } from '../wallet/wallet.service';
import { InitiatePaymentDto } from './dto/initiate-payment.dto';
import { PaymentQueryOptions } from './dto/payment.query-options.dto';
import { UpdatePaymentStatusDto } from './dto/update-payment-status.dto';
import {
  AVAILABLE_PAYMENT_METHODS,
  PaymentCategoryConfig,
} from './payment-methods.config';
import { paymentSearchableFields } from './payment.constants';
import {
  PaymentCompletedEvent,
  PaymentEvents,
  PaymentFailedEvent,
  RefundInitiatedEvent,
} from './payment.events';
import { Payment, PaymentDocument } from './schemas/payment.schema';
import { generateTransactionId } from './utils/payment.utils';

@Injectable()
export class PaymentService {
  constructor(
    @InjectModel(Payment.name) private paymentModel: Model<PaymentDocument>,
    @InjectModel(Order.name) private orderModel: Model<OrderDocument>,
    private readonly walletService: WalletService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /** Online payments are disabled at launch (COD only). */
  private assertOnlinePaymentsEnabled(): void {
    if (!allowOnlinePayments()) {
      throw new BadRequestException(
        'Online payments are not available right now',
      );
    }
  }

  /**
   * Public API entry (`POST /payments/initiate`). Unlike the internal
   * checkout path, the order must already exist, belong to the caller, be
   * unpaid, and the amount must equal what is still owed on it.
   */
  async initiatePaymentForUser(
    userId: string,
    dto: InitiatePaymentDto,
  ): Promise<PaymentDocument> {
    this.assertOnlinePaymentsEnabled();
    if (dto.paymentMethod === PaymentMethod.COD) {
      throw new BadRequestException(
        'Cash on Delivery payments are created at checkout',
      );
    }

    if (!Types.ObjectId.isValid(dto.orderId)) {
      throw new BadRequestException('Invalid order ID');
    }

    const order = await this.orderModel.findOne({
      _id: new Types.ObjectId(dto.orderId),
      userId: new Types.ObjectId(userId),
    });
    if (!order) throw new NotFoundException('Order not found');
    if (
      order.status === OrderStatus.CANCELLED ||
      order.status === OrderStatus.DELIVERY_FAILED ||
      order.billingInfo.paymentStatus === PaymentStatus.PAID
    ) {
      throw new BadRequestException('Order cannot be paid');
    }

    const expected =
      order.billingInfo.payableAmount -
      (order.billingInfo.walletUsed || 0) -
      (order.billingInfo.cashbackUsed || 0);
    if (Math.abs(dto.amount - expected) >= 0.01) {
      throw new BadRequestException(
        'Payment amount does not match the order amount',
      );
    }

    return this.initiatePayment({ ...dto, userId });
  }

  async initiatePayment(
    dto: InitiatePaymentDto,
    session?: ClientSession,
  ): Promise<PaymentDocument> {
    const { userId, orderId, amount, paymentMethod, currency, metadata } = dto;

    const transactionId = generateTransactionId();

    const payment = new this.paymentModel({
      userId: new Types.ObjectId(userId),
      orderId: Types.ObjectId.isValid(orderId)
        ? new Types.ObjectId(orderId)
        : new Types.ObjectId(),
      transactionId,
      amount,
      currency: currency || AppCurrency.BDT,
      paymentMethod,
      status: PaymentStatus.PENDING,
      metadata: { ...metadata, orderId },
    });

    try {
      const savedPayment = await payment.save({ session: session as any });
      // Logic to communicate with the payment gateway would go here.
      return savedPayment;
    } catch (error: any) {
      throw new InternalServerErrorException(
        'Failed to initiate payment: ' + error.message,
      );
    }
  }

  async verifyPayment(
    transactionId: string,
    userId?: string,
  ): Promise<PaymentDocument> {
    const filter: FilterQuery<PaymentDocument> = { transactionId };
    if (userId) filter.userId = new Types.ObjectId(userId);
    const payment = await this.paymentModel.findOne(filter);
    if (!payment) {
      throw new NotFoundException('Payment transaction not found');
    }

    if (payment.status === PaymentStatus.PENDING) {
      // Stub: Call gateway API to check status if PENDING
    }

    return payment;
  }

  async processPaymentSuccess(
    transactionId: string,
    gatewayResponse: Record<string, any>,
  ): Promise<PaymentDocument> {
    const payment = await this.paymentModel.findOne({ transactionId });
    if (!payment) {
      throw new NotFoundException('Payment transaction not found');
    }

    if (
      payment.status === PaymentStatus.PAID ||
      payment.status === PaymentStatus.SUCCESS
    ) {
      return payment;
    }

    payment.status = PaymentStatus.PAID;
    payment.paidAt = new Date();
    payment.gatewayResponse = gatewayResponse;
    if (gatewayResponse.gatewayTransactionId) {
      payment.gatewayTransactionId = gatewayResponse.gatewayTransactionId;
    }

    try {
      const updatedPayment = await payment.save();

      this.eventEmitter.emit(
        PaymentEvents.PAYMENT_COMPLETED,
        new PaymentCompletedEvent(
          (updatedPayment as any)._id.toString(),
          updatedPayment.transactionId,
          updatedPayment.orderId.toString(),
          updatedPayment.userId.toString(),
          updatedPayment.amount,
          updatedPayment.paymentMethod,
          updatedPayment.paidAt!,
        ),
      );

      return updatedPayment;
    } catch (error: any) {
      throw new InternalServerErrorException(
        'Failed to process payment success: ' + error.message,
      );
    }
  }

  async processPaymentFailure(
    transactionId: string,
    reason: string,
  ): Promise<PaymentDocument> {
    const payment = await this.paymentModel.findOne({ transactionId });
    if (!payment) {
      throw new NotFoundException('Payment transaction not found');
    }

    if (
      payment.status === PaymentStatus.PAID ||
      payment.status === PaymentStatus.SUCCESS
    ) {
      return payment;
    }

    payment.status = PaymentStatus.FAILED;
    payment.failureReason = reason;

    try {
      const updatedPayment = await payment.save();

      this.eventEmitter.emit(
        PaymentEvents.PAYMENT_FAILED,
        new PaymentFailedEvent(
          (updatedPayment as any)._id.toString(),
          updatedPayment.transactionId,
          updatedPayment.orderId.toString(),
          updatedPayment.userId.toString(),
          reason,
        ),
      );

      return updatedPayment;
    } catch (error: any) {
      throw new InternalServerErrorException(
        'Failed to process payment failure: ' + error.message,
      );
    }
  }

  /**
   * Simulator flow used by the storefront `/pay/[method]/[transactionId]` page.
   * Only the payment owner can settle it, and only while it is PENDING.
   */
  async simulatePayment(
    transactionId: string,
    userId: string,
    opts: { success: boolean; gatewayTransactionId?: string; reason?: string },
  ): Promise<PaymentDocument> {
    this.assertOnlinePaymentsEnabled();
    const payment = await this.paymentModel.findOne({
      transactionId,
      userId: new Types.ObjectId(userId),
    });
    if (!payment) {
      throw new NotFoundException('Payment transaction not found');
    }
    if (payment.status !== PaymentStatus.PENDING) {
      throw new BadRequestException(
        `Payment is already ${payment.status}; it can no longer be simulated`,
      );
    }
    if (opts.success) {
      return this.processPaymentSuccess(transactionId, {
        gatewayTransactionId:
          opts.gatewayTransactionId || `SIM_TXN_${Date.now()}`,
        status: 'SUCCESS',
        simulated: true,
      });
    }
    return this.processPaymentFailure(
      transactionId,
      opts.reason || 'Payment cancelled or declined by user',
    );
  }

  /**
   * SSLCommerz IPN. The posted payload is never trusted: the `val_id` is
   * re-validated with the SSLCommerz validation API, and the validated
   * transaction id, amount and currency must match our payment record.
   */
  async handleSSLCommerzCallback(payload: Record<string, any>): Promise<void> {
    const { storeId, storePassword, sandbox } = config.sslcommerz;
    if (!storeId || !storePassword) {
      throw new ServiceUnavailableException(
        'SSLCommerz is not configured on this server',
      );
    }

    const transactionId = payload?.tran_id;
    if (!transactionId || typeof transactionId !== 'string') {
      throw new BadRequestException('Invalid SSLCommerz payload');
    }

    const payment = await this.paymentModel.findOne({ transactionId });
    if (!payment) {
      throw new NotFoundException('Payment transaction not found');
    }

    if (payload.status !== 'VALID' || !payload.val_id) {
      await this.processPaymentFailure(
        transactionId,
        String(payload.failed_reason || payload.error || 'Gateway Failed'),
      );
      return;
    }

    const host = sandbox
      ? 'https://sandbox.sslcommerz.com'
      : 'https://securepay.sslcommerz.com';
    const url = new URL(`${host}/validator/api/validationserverAPI.php`);
    url.searchParams.set('val_id', String(payload.val_id));
    url.searchParams.set('store_id', storeId);
    url.searchParams.set('store_passwd', storePassword);
    url.searchParams.set('format', 'json');

    let validation: Record<string, any>;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      validation = (await res.json()) as Record<string, any>;
    } catch {
      throw new ServiceUnavailableException(
        'Could not validate the payment with SSLCommerz',
      );
    }

    const validStatus =
      validation.status === 'VALID' || validation.status === 'VALIDATED';
    const sameTransaction = validation.tran_id === transactionId;
    const sameAmount =
      Math.abs(
        Number(validation.currency_amount ?? validation.amount) -
          payment.amount,
      ) < 0.01;
    const sameCurrency =
      !validation.currency_type ||
      String(validation.currency_type).toUpperCase() ===
        String(payment.currency).toUpperCase();

    if (validStatus && sameTransaction && sameAmount && sameCurrency) {
      await this.processPaymentSuccess(transactionId, {
        gatewayTransactionId: validation.bank_tran_id || validation.val_id,
        status: 'SUCCESS',
        validation,
      });
      return;
    }

    throw new BadRequestException('SSLCommerz validation failed');
  }

  async getMyPayments(
    userId: string,
    query: PaymentQueryOptions,
  ): Promise<IPaginatedResponse<PaymentDocument>> {
    const paginateQueries = pick(query, paginateOptions);
    const { limit, page, skip, sortBy, sortOrder } =
      paginationHelpers.calculatePagination(paginateQueries);

    const filterQuery: FilterQuery<PaymentDocument> = {
      userId: new Types.ObjectId(userId),
    };

    if (query.status) filterQuery.status = query.status;
    if (query.paymentMethod) filterQuery.paymentMethod = query.paymentMethod;
    if (query.transactionId) filterQuery.transactionId = query.transactionId;
    if (query.startDate && query.endDate) {
      filterQuery.createdAt = {
        $gte: new Date(query.startDate),
        $lte: new Date(query.endDate),
      };
    }

    const pagination = { limit, page, skip, sortBy, sortOrder };

    return await getPaginatedData<PaymentDocument>({
      model: this.paymentModel,
      paginationQuery: pagination,
      filterQuery,
    });
  }

  async getPaymentByTransactionId(
    transactionId: string,
    userId?: string,
  ): Promise<PaymentDocument> {
    const filter: any = { transactionId };
    if (userId) {
      filter.userId = new Types.ObjectId(userId);
    }
    const payment = await this.paymentModel.findOne(filter);
    if (!payment) {
      throw new NotFoundException('Payment not found');
    }
    return payment;
  }

  async findAll(
    query: PaymentQueryOptions,
  ): Promise<IPaginatedResponse<PaymentDocument>> {
    const paginateQueries = pick(query, paginateOptions);
    const { searchTerm, startDate, endDate } = query;

    const filterQuery: FilterQuery<PaymentDocument> = {};

    if (searchTerm) {
      const term = escapeRegex(searchTerm);
      filterQuery['$or'] = paymentSearchableFields.map((field) => ({
        [field]: { $regex: term, $options: 'i' },
      }));
    }

    // Explicit whitelist: never spread pagination/sort keys into the filter.
    const andConditions: FilterQuery<PaymentDocument>[] = [];
    if (query.status) andConditions.push({ status: query.status });
    if (query.paymentMethod) {
      andConditions.push({ paymentMethod: query.paymentMethod });
    }
    if (query.transactionId) {
      andConditions.push({ transactionId: query.transactionId });
    }
    if (query.orderId && Types.ObjectId.isValid(query.orderId)) {
      andConditions.push({ orderId: new Types.ObjectId(query.orderId) });
    }

    if (startDate && endDate) {
      andConditions.push({
        createdAt: {
          $gte: new Date(startDate),
          $lte: new Date(endDate),
        },
      });
    }

    if (andConditions.length > 0) {
      filterQuery['$and'] = andConditions;
    }

    const pagination = paginationHelpers.calculatePagination(paginateQueries);

    return await getPaginatedData<PaymentDocument>({
      model: this.paymentModel,
      paginationQuery: pagination,
      filterQuery,
    });
  }

  async findOne(id: string): Promise<PaymentDocument> {
    const payment = await this.paymentModel.findById(id);

    if (!payment) throw new NotFoundException('Payment not found');
    return payment;
  }

  async getPaymentStats() {
    const stats = await this.paymentModel.aggregate([
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
          totalAmount: { $sum: '$amount' },
        },
      },
    ]);
    return stats;
  }

  async manualUpdateStatus(
    id: string,
    dto: UpdatePaymentStatusDto,
  ): Promise<PaymentDocument> {
    const payment = await this.paymentModel.findById(id);
    if (!payment) {
      throw new NotFoundException('Payment not found');
    }

    payment.status = dto.status;
    payment.metadata = {
      ...payment.metadata,
      manualUpdateReason: dto.reason,
      updatedAt: new Date(),
    };

    if (dto.status === PaymentStatus.PAID && !payment.paidAt) {
      payment.paidAt = new Date();
    }

    return await payment.save();
  }

  async initiateRefund(
    paymentId: string,
    amount: number,
    reason: string,
  ): Promise<PaymentDocument> {
    const payment = await this.paymentModel.findById(paymentId);
    if (!payment) throw new NotFoundException('Payment not found');

    if (payment.status !== PaymentStatus.PAID) {
      throw new BadRequestException('Can only refund PAID transactions');
    }

    // Stub: Call Gateway Refund API here

    payment.status = PaymentStatus.REFUNDED;
    payment.refundedAt = new Date();
    payment.metadata = {
      ...payment.metadata,
      refundReason: reason,
      refundAmount: amount,
    };

    const updatedPayment = await payment.save();

    this.eventEmitter.emit(
      PaymentEvents.REFUND_INITIATED,
      new RefundInitiatedEvent(
        (updatedPayment as any)._id.toString(),
        updatedPayment.transactionId,
        updatedPayment.orderId.toString(),
        amount,
        reason,
      ),
    );

    return updatedPayment;
  }

  getAvailablePaymentMethods(): PaymentCategoryConfig[] {
    return AVAILABLE_PAYMENT_METHODS;
  }

  async paymentRequest(
    event: OrderPaymentRequestEvent,
  ): Promise<PaymentRequestResult> {
    const { orderId, userId, totalAmount, paymentIntent, session } =
      event.payload;

    let remainingAmount = totalAmount;
    let walletUsed = 0;
    let cashbackUsed = 0;

    try {
      // 1. Deduct Cashback if requested
      if (paymentIntent.useCashback && remainingAmount > 0) {
        const wallet = await this.walletService.getWallet(userId);
        const deductAmount = Math.min(wallet.cashbackBalance, remainingAmount);
        if (deductAmount > 0) {
          await this.walletService.deductFunds(
            userId,
            deductAmount,
            WalletBalanceType.CASHBACK,
            orderId,
            session,
          );
          cashbackUsed = deductAmount;
          remainingAmount -= deductAmount;
        }
      }

      // 2. Deduct Wallet Balance if requested
      if (paymentIntent.useWallet && remainingAmount > 0) {
        const wallet = await this.walletService.getWallet(userId);
        const deductAmount = Math.min(wallet.depositBalance, remainingAmount);
        if (deductAmount > 0) {
          await this.walletService.deductFunds(
            userId,
            deductAmount,
            WalletBalanceType.DEPOSIT,
            orderId,
            session,
          );
          walletUsed = deductAmount;
          remainingAmount -= deductAmount;
        }
      }

      // 3. Handle Remaining Amount
      if (remainingAmount <= 0) {
        return { status: PaymentStatus.PAID, walletUsed, cashbackUsed };
      }

      // 4. Handle COD for remaining balance
      if (paymentIntent.method === PaymentMethod.COD) {
        const payment = await this.initiatePayment(
          {
            userId,
            orderId,
            amount: remainingAmount,
            paymentMethod: paymentIntent.method,
            metadata: { source: 'checkout', type: PaymentMethod.COD },
          },
          session,
        );

        return {
          status: PaymentStatus.PENDING,
          transactionId: payment.transactionId,
          gatewayUrl: undefined, // No redirect for COD
          walletUsed,
          cashbackUsed,
        };
      }

      // 5. Initiate External Payment for remaining balance (Online Payment)
      this.assertOnlinePaymentsEnabled();
      const payment = await this.initiatePayment(
        {
          userId,
          orderId,
          amount: remainingAmount,
          paymentMethod: paymentIntent.method,
          metadata: { source: 'checkout' },
        },
        session,
      );

      return {
        status: PaymentStatus.PENDING,
        transactionId: payment.transactionId,
        gatewayUrl:
          (payment as any).gatewayUrl ||
          `/pay/${payment.paymentMethod.toLowerCase()}/${payment.transactionId}`,
        walletUsed,
        cashbackUsed,
      };
    } catch (error) {
      console.error('Payment delegation failed:', error);
      return { status: PaymentStatus.FAILED };
    }
  }
}
