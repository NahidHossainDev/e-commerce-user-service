import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, Types } from 'mongoose';
import { paginateOptions } from 'src/common/constants';
import { IPaginatedResponse } from 'src/common/interface';
import type { UserDocument } from 'src/modules/user-service/user/user.schema';
import { escapeRegex, paginationHelpers, pick } from 'src/utils/helpers';
import { getPaginatedData } from 'src/utils/mongodb/getPaginatedData';
import { normalizeAddress, normalizePhone } from './blocklist.normalize';
import { BlocklistQueryOptions, CreateBlocklistDto } from './dto/blocklist.dto';
import {
  Blocklist,
  BlocklistDocument,
  BlocklistType,
} from './schemas/blocklist.schema';

export const BLOCKED_ORDER_MESSAGE =
  'We could not place this order. Please contact support.';

export const blocklistFilterableFields = ['type'] as const;
export const blocklistSearchableFields = ['value', 'displayValue'] as const;

@Injectable()
export class BlocklistService {
  private readonly logger = new Logger(BlocklistService.name);

  constructor(
    @InjectModel(Blocklist.name)
    private readonly blocklistModel: Model<BlocklistDocument>,
    // string token keeps this file free of the env-dependent user.schema import
    @InjectModel('User') private readonly userModel: Model<UserDocument>,
  ) {}

  private toKey(type: BlocklistType, value: string): string {
    return type === BlocklistType.PHONE
      ? normalizePhone(value)
      : normalizeAddress({ street: value });
  }

  /** Builds the Mongo filter from an explicit whitelist (never spreads the DTO). */
  buildFilter(query: BlocklistQueryOptions): FilterQuery<BlocklistDocument> {
    const picked = pick(query, blocklistFilterableFields as any) as {
      type?: BlocklistType;
    };
    const filter: FilterQuery<BlocklistDocument> = {};
    if (picked.type && Object.values(BlocklistType).includes(picked.type)) {
      filter.type = picked.type;
    }
    if (query.isActive === 'true') filter.isActive = true;
    else if (query.isActive === 'false') filter.isActive = false;
    if (query.searchTerm) {
      const rx = { $regex: escapeRegex(query.searchTerm), $options: 'i' };
      filter.$or = blocklistSearchableFields.map((f) => ({ [f]: rx }));
    }
    return filter;
  }

  async findAll(
    query: BlocklistQueryOptions,
  ): Promise<IPaginatedResponse<BlocklistDocument>> {
    const pagination = paginationHelpers.calculatePagination(
      pick(query, paginateOptions),
    );
    return getPaginatedData<BlocklistDocument>({
      model: this.blocklistModel,
      paginationQuery: pagination,
      filterQuery: this.buildFilter(query),
    });
  }

  async create(
    dto: CreateBlocklistDto,
    adminId: string,
  ): Promise<BlocklistDocument> {
    const value = this.toKey(dto.type, dto.value);
    if (!value) throw new ConflictException('Value cannot be empty');
    const createdBy = new Types.ObjectId(adminId);

    const existing = await this.blocklistModel.findOne({
      type: dto.type,
      value,
    });
    if (existing) {
      if (existing.isActive) {
        throw new ConflictException('This entry is already blocked');
      }
      existing.isActive = true;
      existing.reason = dto.reason;
      existing.displayValue = dto.value;
      existing.createdBy = createdBy;
      return existing.save();
    }
    return this.blocklistModel.create({
      type: dto.type,
      value,
      displayValue: dto.value,
      reason: dto.reason,
      isActive: true,
      createdBy,
    });
  }

  async deactivate(id: string): Promise<BlocklistDocument> {
    const entry = await this.blocklistModel.findById(id);
    if (!entry) throw new NotFoundException('Blocklist entry not found');
    entry.isActive = false;
    return entry.save();
  }

  /**
   * True when the shipping phone, the user's own phone or the address key is
   * actively blocked. Callers must not reveal which one matched.
   */
  async isBlocked(params: {
    userId: string;
    phone?: string | null;
    street?: string | null;
    city?: string | null;
    postalCode?: string | null;
  }): Promise<boolean> {
    const user = await this.userModel
      .findById(params.userId)
      .select('phoneNumber')
      .lean();
    const phones = [params.phone, (user as any)?.phoneNumber]
      .map((p) => normalizePhone(p))
      .filter(Boolean);
    const addressKey = normalizeAddress(params);

    const or: FilterQuery<BlocklistDocument>[] = [];
    if (phones.length) {
      or.push({ type: BlocklistType.PHONE, value: { $in: phones } });
    }
    if (addressKey) {
      or.push({ type: BlocklistType.ADDRESS, value: addressKey });
    }
    if (!or.length) return false;

    const hit = await this.blocklistModel.exists({ isActive: true, $or: or });
    if (hit) {
      this.logger.warn(`Blocklisted checkout attempt by user ${params.userId}`);
    }
    return !!hit;
  }
}
