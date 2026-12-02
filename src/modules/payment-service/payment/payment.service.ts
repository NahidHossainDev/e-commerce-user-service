import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, FilterQuery, Model, Types } from 'mongoose';
import { AppCurrency, paginateOptions } from 'src/common/constants';
import {
  OrderPaymentRequestEvent,
  PaymentRequestResult,
} from 'src/common/events/order.events';
import {
  IPaginatedResponse,
  PaymentMethod,
  PaymentStatus,
} from 'src/common/interface';
import { paginationHelpers, pick } from 'src/utils/helpers';
import { getPaginatedData } from 'src/utils/mongodb/getPaginatedData';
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
    private readonly walletService: WalletService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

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

  async handleSSLCommerzCallback(payload: Record<string, any>): Promise<void> {
    // Ideally validate signature here
    const transactionId = payload.tran_id;
    if (!transactionId) {
      throw new BadRequestException('Invalid SSLCommerz payload');
    }

    if (payload.status === 'VALID') {
      await this.processPaymentSuccess(transactionId, payload);
    } else {
      await this.processPaymentFailure(
        transactionId,
        payload.failed_reason || 'Gateway Failed',
      );
    }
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
    const { searchTerm, startDate, endDate, ...remainingFilters } = query;

    const filterQuery: FilterQuery<PaymentDocument> = {};

    if (searchTerm) {
      filterQuery['$or'] = paymentSearchableFields.map((field) => ({
        [field]: { $regex: searchTerm, $options: 'i' },
      }));
    }

    const andConditions: FilterQuery<PaymentDocument>[] = [];

    if (Object.keys(remainingFilters).length) {
      Object.entries(remainingFilters).forEach(([key, value]) => {
        if (key === 'orderId') {
          andConditions.push({ [key]: new Types.ObjectId(value as string) });
        } else {
          andConditions.push({ [key]: value });
        }
      });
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
          remainingAmount -= deductAmount;
        }
      }

      // 3. Handle Remaining Amount
      if (remainingAmount <= 0) {
        return { status: PaymentStatus.PAID };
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
        };
      }

      // 5. Initiate External Payment for remaining balance (Online Payment)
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
      };
    } catch (error) {
      console.error('Payment delegation failed:', error);
      return { status: PaymentStatus.FAILED };
    }
  }
}
