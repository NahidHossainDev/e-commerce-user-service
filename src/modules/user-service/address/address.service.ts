import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  AddressValidateEvent,
  AddressValidationResult,
  UserEvents,
} from 'src/common/events/user.events';
import { Address, AddressDocument } from './address.schema';
import { CreateAddressDto } from './dto/create-address.dto';
import { UpdateAddressDto } from './dto/update-address.dto';

@Injectable()
export class AddressService {
  constructor(
    @InjectModel(Address.name)
    private readonly addressModel: Model<AddressDocument>,
  ) {}
  async create(createAddressDto: CreateAddressDto) {
    const count = await this.addressModel.countDocuments({
      userId: createAddressDto.userId,
    });

    if (count >= 5) {
      throw new BadRequestException('Maximum 5 addresses allowed per user');
    }

    // The first address is always the default; a new default replaces the old.
    const isDefault = count === 0 || Boolean(createAddressDto.isDefault);
    if (isDefault && count > 0) {
      await this.addressModel.updateMany(
        { userId: createAddressDto.userId, isDefault: true },
        { isDefault: false },
      );
    }

    return this.addressModel.create({ ...createAddressDto, isDefault });
  }

  async findAllByUser(userId: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user ID');
    }
    const addresses = await this.addressModel
      .find({ userId })
      .sort({ isDefault: -1 })
      .exec();
    return addresses;
  }

  /**
   * `ownerId` scopes the lookup to one user's addresses; pass `null` only for
   * admins, who may act on any address.
   */
  private ownedFilter(id: string, ownerId: string | null) {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid address ID');
    }
    return ownerId === null
      ? { _id: new Types.ObjectId(id) }
      : { _id: new Types.ObjectId(id), userId: new Types.ObjectId(ownerId) };
  }

  async findOne(id: string, ownerId: string | null) {
    const address = await this.addressModel
      .findOne(this.ownedFilter(id, ownerId))
      .exec();
    if (!address) throw new NotFoundException('Address not found');
    return address;
  }

  async update(
    id: string,
    updateAddressDto: UpdateAddressDto,
    ownerId: string | null,
  ) {
    // Never let an update move the address to another user.
    const { userId: _ignored, ...changes } = updateAddressDto as
      UpdateAddressDto & { userId?: string };
    const updated = await this.addressModel.findOneAndUpdate(
      this.ownedFilter(id, ownerId),
      changes,
      { new: true },
    );
    if (!updated) throw new NotFoundException('Address not found');

    if (changes.isDefault === true) {
      await this.addressModel.updateMany(
        { userId: updated.userId, isDefault: true, _id: { $ne: updated._id } },
        { isDefault: false },
      );
    }
    return updated;
  }

  async remove(id: string, ownerId: string | null) {
    const deleted = await this.addressModel.findOneAndDelete(
      this.ownedFilter(id, ownerId),
    );
    if (!deleted) throw new NotFoundException('Address not found');

    // Keep one default while the user still has addresses.
    if (deleted.isDefault) {
      await this.addressModel.findOneAndUpdate(
        { userId: deleted.userId },
        { isDefault: true },
        { sort: { updatedAt: -1 } },
      );
    }
    return { message: 'Address deleted successfully' };
  }

  async setDefaultAddress(userId: string, addressId: string) {
    if (!Types.ObjectId.isValid(userId) || !Types.ObjectId.isValid(addressId)) {
      throw new BadRequestException('Invalid user ID or address ID');
    }

    const address = await this.addressModel.findOne(
      this.ownedFilter(addressId, userId),
    );
    if (!address) throw new NotFoundException('Address not found');

    // Unset previous default address
    await this.addressModel.updateMany(
      { userId: address.userId, isDefault: true },
      { isDefault: false },
    );

    address.isDefault = true;
    return address.save();
  }

  @OnEvent(UserEvents.VALIDATE_ADDRESS)
  async validateAddressOwnership(
    payload: AddressValidateEvent,
  ): Promise<AddressValidationResult> {
    const address = await this.addressModel.findById(payload.addressId);
    if (!address) {
      return { isValid: false, error: 'Address not found' };
    }

    if (address.userId.toString() !== payload.userId) {
      return { isValid: false, error: 'Address does not belong to user' };
    }

    return { isValid: true, address: address.toObject() };
  }
}
