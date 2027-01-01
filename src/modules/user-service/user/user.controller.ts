import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  BadRequestException,
  ForbiddenException,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from 'src/common/decorators';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from 'src/common/decorators/roles.decorator';
import { JwtAuthGuard } from 'src/common/guards/jwt-auth.guard';
import { RolesGuard } from 'src/common/guards/roles.guard';
import { hasRole, isAdminUser } from 'src/common/guards/user-roles.util';
import { ApiWrappedResponse } from 'src/utils/response/swagger.helper';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UserQueryOptions } from './dto/user-query-options.dto';
import {
  PaginatedUsersResponseDto,
  UserResponseDto,
} from './dto/user-response.dto';
import { UserDocument, UserRole } from './user.schema';
import { UserService } from './user.service';

function assertSelfOrAdmin(user: UserDocument, id: string): void {
  if (user._id.toString() !== id && !isAdminUser(user)) {
    throw new ForbiddenException('You can only access your own account');
  }
}

@ApiTags('User')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('user')
export class UserController {
  constructor(private readonly userService: UserService) {}

  @Post()
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Create a new user (admin only)' })
  @ApiWrappedResponse({
    status: 201,
    description: 'User created successfully.',
    type: UserResponseDto,
  })
  async create(@Body() createUserDto: CreateUserDto): Promise<UserResponseDto> {
    return (await this.userService.create(
      createUserDto,
    )) as unknown as UserResponseDto;
  }

  @Get()
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({
    summary: 'List all users with pagination and filters (admin only)',
  })
  @ApiWrappedResponse({
    status: 200,
    description: 'Paginated list of users.',
    type: PaginatedUsersResponseDto,
  })
  async findAll(
    @Query() query: UserQueryOptions,
  ): Promise<PaginatedUsersResponseDto> {
    return (await this.userService.findAll(
      query,
    )) as unknown as PaginatedUsersResponseDto;
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single user by ID (self or admin)' })
  @ApiWrappedResponse({
    status: 200,
    description: 'User found.',
    type: UserResponseDto,
  })
  async findOne(
    @CurrentUser() currentUser: UserDocument,
    @Param('id') id: string,
  ): Promise<UserResponseDto> {
    assertSelfOrAdmin(currentUser, id);
    return (await this.userService.findOne(id)) as unknown as UserResponseDto;
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      'Update a user by ID. Customers may only update their own phoneNumber and profile; their email cannot be changed.',
  })
  @ApiWrappedResponse({
    status: 200,
    description: 'User updated successfully.',
    type: UserResponseDto,
  })
  async update(
    @CurrentUser() currentUser: UserDocument,
    @Param('id') id: string,
    @Body() updateUserDto: UpdateUserDto,
  ): Promise<UserResponseDto> {
    assertSelfOrAdmin(currentUser, id);

    if (!isAdminUser(currentUser)) {
      // Self-service: drop every privileged field. The email is a login
      // identity and there is no flow to verify a new one, so it is never
      // written; sending the current one back is allowed.
      const { email, phoneNumber, profile } = updateUserDto;
      if (email !== undefined) {
        const target = await this.userService.findOne(id);
        if (
          (email ?? '').toLowerCase() !== (target.email ?? '').toLowerCase()
        ) {
          throw new BadRequestException('Email cannot be changed');
        }
      }
      updateUserDto = Object.fromEntries(
        Object.entries({ phoneNumber, profile }).filter(
          ([, v]) => v !== undefined,
        ),
      ) as UpdateUserDto;
    } else if (!hasRole(currentUser, UserRole.SUPER_ADMIN)) {
      // Plain admins cannot touch SUPER_ADMINs or hand out SUPER_ADMIN.
      const target = await this.userService.findOne(id);
      const grantsSuperAdmin =
        updateUserDto.primaryRole === UserRole.SUPER_ADMIN ||
        updateUserDto.roles?.some((r) => r.type === UserRole.SUPER_ADMIN);
      if (target?.primaryRole === UserRole.SUPER_ADMIN || grantsSuperAdmin) {
        throw new ForbiddenException(
          'Only a SUPER_ADMIN can manage SUPER_ADMIN accounts',
        );
      }
    }

    return (await this.userService.update(id, updateUserDto, {
      unverifyChangedPhone: !isAdminUser(currentUser),
    })) as unknown as UserResponseDto;
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Delete a user by ID (admin only)' })
  @ApiWrappedResponse({
    status: 200,
    description: 'User deleted - returns the deleted document.',
    type: UserResponseDto,
  })
  async remove(@Param('id') id: string): Promise<UserResponseDto> {
    return (await this.userService.remove(id)) as unknown as UserResponseDto;
  }
}
