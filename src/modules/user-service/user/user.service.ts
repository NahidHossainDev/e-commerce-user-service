import { Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, FilterQuery, Model } from 'mongoose';
import { paginateOptions } from 'src/common/constants';
import {
  ImageAttachedEvent,
  ImageDetachedEvent,
  MediaEvent,
} from 'src/common/events/media.events';
import { escapeRegex, paginationHelpers, pick } from 'src/utils/helpers';
import { extractMediaIdFromUrl } from 'src/utils/helpers/media-helper';
import { getPaginatedData } from 'src/utils/mongodb/getPaginatedData';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UserQueryOptions } from './dto/user-query-options.dto';
import { User, UserDocument } from './user.schema';
@Injectable()
export class UserService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async create(
    payload: CreateUserDto,
    session?: ClientSession,
  ): Promise<UserDocument> {
    const user = new this.userModel(payload);
    const savedUser = await user.save({ session });

    if (savedUser.profile?.imageUrl) {
      const mediaId = extractMediaIdFromUrl(savedUser.profile.imageUrl);
      if (mediaId) {
        this.eventEmitter.emit(
          MediaEvent.IMAGE_ATTACHED,
          new ImageAttachedEvent(mediaId, savedUser._id.toString(), 'user'),
        );
      }
    }

    return savedUser;
  }

  async findAll(query: UserQueryOptions) {
    const paginateQueries = pick(query, paginateOptions);
    const filters: FilterQuery<UserDocument> = {};

    if (query.searchTerm) {
      const term = escapeRegex(query.searchTerm);
      filters.$or = [
        { email: { $regex: term, $options: 'i' } },
        { phoneNumber: { $regex: term, $options: 'i' } },
        { 'profile.fullName': { $regex: term, $options: 'i' } },
      ];
    }
    if (query.gender) filters['profile.gender'] = query.gender;
    if (query.userRole) filters.primaryRole = query.userRole;

    const pagination = paginationHelpers.calculatePagination(paginateQueries);

    return await getPaginatedData<UserDocument>({
      model: this.userModel,
      paginationQuery: pagination,
      filterQuery: filters,
    });
  }

  async findOne(id: string, includeSensitive = false) {
    if (includeSensitive) {
      const user = await (this.userModel
        .findById(id)
        .select('+password +security')
        .exec() as Promise<UserDocument | null>);
      if (!user) throw new NotFoundException('User not found');
      return user;
    }
    const user = await this.userModel.findById(id).exec();
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async update(
    id: string,
    updateUserDto: UpdateUserDto,
    { unverifyChangedPhone = false } = {},
  ) {
    const oldUser = await this.userModel.findById(id);
    if (!oldUser) throw new NotFoundException('User not found');

    const { password, ...updatePayload } = updateUserDto as any;

    // A verified flag belongs to the number that received the OTP.
    if (
      unverifyChangedPhone &&
      updatePayload.phoneNumber !== undefined &&
      updatePayload.phoneNumber !== oldUser.phoneNumber
    ) {
      updatePayload['verification.phoneVerified'] = false;
    }

    const updated = await this.userModel.findByIdAndUpdate(id, updatePayload, {
      new: true,
    });

    if (!updated) throw new NotFoundException('User not found');

    // --- Media Events ---
    const oldImageUrl = oldUser.profile?.imageUrl;
    const newImageUrl = (updateUserDto.profile as any)?.imageUrl;

    if (newImageUrl && newImageUrl !== oldImageUrl) {
      const oldId = extractMediaIdFromUrl(oldImageUrl);
      const newId = extractMediaIdFromUrl(newImageUrl);
      const userId = updated._id.toString();

      if (oldId) {
        this.eventEmitter.emit(
          MediaEvent.IMAGE_DETACHED,
          new ImageDetachedEvent(oldId),
        );
      }
      if (newId) {
        this.eventEmitter.emit(
          MediaEvent.IMAGE_ATTACHED,
          new ImageAttachedEvent(newId, userId, 'user'),
        );
      }
    }

    return updated;
  }

  async remove(id: string) {
    const user = await this.userModel.findById(id);
    if (!user) throw new NotFoundException('User not found');

    const deleted = await this.userModel.findByIdAndDelete(id);

    if (user.profile?.imageUrl) {
      const mediaId = extractMediaIdFromUrl(user.profile.imageUrl);
      if (mediaId) {
        this.eventEmitter.emit(
          MediaEvent.IMAGE_DETACHED,
          new ImageDetachedEvent(mediaId),
        );
      }
    }

    return deleted;
  }

  async findByEmail(
    email: string,
    includeSensitive = false,
  ): Promise<UserDocument | null> {
    if (includeSensitive) {
      return this.userModel
        .findOne({ email })
        .select('+password +security')
        .exec() as Promise<UserDocument | null>;
    }
    return this.userModel.findOne({ email }).exec();
  }

  async findByPhoneNumber(
    phoneNumber: string,
    includeSensitive = false,
  ): Promise<UserDocument | null> {
    if (includeSensitive) {
      return this.userModel
        .findOne({ phoneNumber })
        .select('+password +security')
        .exec() as Promise<UserDocument | null>;
    }
    return this.userModel.findOne({ phoneNumber }).exec();
  }

  async findByGoogleId(googleId: string): Promise<UserDocument | null> {
    return this.userModel.findOne({ googleId });
  }

  async findByFacebookId(facebookId: string): Promise<UserDocument | null> {
    return this.userModel.findOne({ facebookId });
  }

  async updateRefreshToken(userId: string, hashedToken: string | null) {
    return this.userModel.findByIdAndUpdate(userId, {
      'security.refreshTokenHash': hashedToken,
    });
  }

  async updateSecurity(
    userId: string,
    securityUpdates: Partial<User['security']>,
  ) {
    const updateQuery = Object.keys(securityUpdates).reduce((acc, key) => {
      acc[`security.${key}`] = securityUpdates[key];
      return acc;
    }, {});

    return this.userModel.findByIdAndUpdate(userId, updateQuery, { new: true });
  }
}
