import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { OrderStatus } from 'src/common/interface';
import {
  OrderAuditAction,
  OrderAuditLog,
  OrderAuditLogDocument,
} from './schemas/order-audit-log.schema';

export interface OrderAuditEntry {
  orderId: string | Types.ObjectId;
  action: OrderAuditAction;
  fromStatus?: OrderStatus;
  toStatus?: OrderStatus;
  actorId: string;
  actorRole: string;
  /** Ids / field names only. */
  meta?: Record<string, unknown>;
}

@Injectable()
export class OrderAuditService {
  constructor(
    @InjectModel(OrderAuditLog.name)
    private readonly auditModel: Model<OrderAuditLogDocument>,
  ) {}

  /** Writes one entry; pass the caller's session to join its transaction. */
  async record(entry: OrderAuditEntry, session?: ClientSession): Promise<void> {
    await this.auditModel.create(
      [
        {
          orderId: new Types.ObjectId(entry.orderId.toString()),
          action: entry.action,
          fromStatus: entry.fromStatus,
          toStatus: entry.toStatus,
          actorId: new Types.ObjectId(entry.actorId),
          actorRole: entry.actorRole,
          meta: entry.meta ?? {},
        },
      ],
      session ? { session } : undefined,
    );
  }

  /** Newest first. */
  async listForOrder(orderId: string): Promise<OrderAuditLogDocument[]> {
    if (!Types.ObjectId.isValid(orderId)) {
      throw new NotFoundException('Order not found');
    }
    return this.auditModel
      .find({ orderId: new Types.ObjectId(orderId) })
      .sort({ createdAt: -1, _id: -1 })
      .lean<OrderAuditLogDocument[]>()
      .exec();
  }
}
