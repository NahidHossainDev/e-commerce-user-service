import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from 'src/common/decorators';
import { Roles } from 'src/common/decorators/roles.decorator';
import { JwtAuthGuard } from 'src/common/guards/jwt-auth.guard';
import { RolesGuard } from 'src/common/guards/roles.guard';
import {
  UserDocument,
  UserRole,
} from 'src/modules/user-service/user/user.schema';
import { BlocklistService } from '../blocklist.service';
import {
  BlocklistQueryOptions,
  CreateBlocklistDto,
} from '../dto/blocklist.dto';

@ApiTags('Admin / Blocklist')
@Controller('admin/blocklist')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
export class AdminBlocklistController {
  constructor(private readonly blocklistService: BlocklistService) {}

  @Get()
  @ApiOperation({ summary: 'List blocklist entries (Admin)' })
  findAll(@Query() query: BlocklistQueryOptions) {
    return this.blocklistService.findAll(query);
  }

  @Post()
  @ApiOperation({
    summary: 'Block a phone or address; reactivates an inactive entry (Admin)',
  })
  create(@CurrentUser() user: UserDocument, @Body() dto: CreateBlocklistDto) {
    return this.blocklistService.create(dto, user._id.toString());
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Unblock (soft: isActive=false) (Admin)' })
  remove(@Param('id') id: string) {
    return this.blocklistService.deactivate(id);
  }
}
