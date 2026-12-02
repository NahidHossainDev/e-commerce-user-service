import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from 'src/common/decorators';
import { JwtAuthGuard } from 'src/common/guards/jwt-auth.guard';
import { RolesGuard } from 'src/common/guards/roles.guard';
import { isAdminUser } from 'src/common/guards/user-roles.util';
import { UserDocument } from 'src/modules/user-service/user/user.schema';
import { ApiWrappedResponse } from 'src/utils/response/swagger.helper';
import { AddressService } from './address.service';
import {
  AddressMessageResponseDto,
  AddressResponseDto,
} from './dto/address-response.dto';
import { CreateAddressDto } from './dto/create-address.dto';
import { UpdateAddressDto } from './dto/update-address.dto';

/** Customers are scoped to their own addresses; admins (null) are not. */
function ownerScope(user: UserDocument): string | null {
  return isAdminUser(user) ? null : user._id.toString();
}

@ApiTags('Address')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('address')
export class AddressController {
  constructor(private readonly addressService: AddressService) {}

  @Post()
  @ApiOperation({ summary: 'Create a new address' })
  @ApiWrappedResponse({
    status: 201,
    description: 'Address created successfully.',
    type: AddressResponseDto,
  })
  async create(
    @CurrentUser() user: UserDocument,
    @Body() createAddressDto: CreateAddressDto,
  ): Promise<AddressResponseDto> {
    // Only admins may create an address for someone else.
    const userId =
      isAdminUser(user) && createAddressDto.userId
        ? createAddressDto.userId
        : user._id.toString();
    return (await this.addressService.create({
      ...createAddressDto,
      userId,
    })) as unknown as AddressResponseDto;
  }

  @Get()
  @ApiOperation({ summary: 'Get all addresses for a user' })
  @ApiWrappedResponse({
    status: 200,
    description: 'List of user addresses.',
    type: AddressResponseDto,
    isArray: true,
  })
  async findAll(
    @CurrentUser() user: UserDocument,
    @Query('userId') userId?: string,
  ): Promise<AddressResponseDto[]> {
    // Only admins may list another user's addresses.
    const targetUserId =
      isAdminUser(user) && userId ? userId : user._id.toString();
    return (await this.addressService.findAllByUser(
      targetUserId,
    )) as unknown as AddressResponseDto[];
  }

  @Patch(':id/default')
  @ApiOperation({ summary: 'Set an address as default' })
  @ApiWrappedResponse({
    status: 200,
    description: 'Address set as default successfully.',
    type: AddressResponseDto,
  })
  async setDefault(
    @CurrentUser() user: UserDocument,
    @Param('id') id: string,
  ): Promise<AddressResponseDto> {
    return (await this.addressService.setDefaultAddress(
      user._id.toString(),
      id,
    )) as unknown as AddressResponseDto;
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single address by ID' })
  @ApiWrappedResponse({
    status: 200,
    description: 'Address found.',
    type: AddressResponseDto,
  })
  async findOne(
    @CurrentUser() user: UserDocument,
    @Param('id') id: string,
  ): Promise<AddressResponseDto> {
    return (await this.addressService.findOne(
      id,
      ownerScope(user),
    )) as unknown as AddressResponseDto;
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update an address by ID' })
  @ApiWrappedResponse({
    status: 200,
    description: 'Address updated successfully.',
    type: AddressResponseDto,
  })
  async update(
    @CurrentUser() user: UserDocument,
    @Param('id') id: string,
    @Body() updateAddressDto: UpdateAddressDto,
  ): Promise<AddressResponseDto> {
    return (await this.addressService.update(
      id,
      updateAddressDto,
      ownerScope(user),
    )) as unknown as AddressResponseDto;
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete an address by ID' })
  @ApiWrappedResponse({
    status: 200,
    description: 'Address deleted successfully.',
    type: AddressMessageResponseDto,
  })
  async remove(
    @CurrentUser() user: UserDocument,
    @Param('id') id: string,
  ): Promise<AddressMessageResponseDto> {
    return (await this.addressService.remove(
      id,
      ownerScope(user),
    )) as unknown as AddressMessageResponseDto;
  }
}
