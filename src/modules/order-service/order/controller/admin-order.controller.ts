import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from 'src/common/decorators';
import { UserDocument } from 'src/modules/user-service/user/user.schema';
import { Throttle } from '@nestjs/throttler';
import { Roles } from 'src/common/decorators/roles.decorator';
import { JwtAuthGuard } from 'src/common/guards/jwt-auth.guard';
import { RolesGuard } from 'src/common/guards/roles.guard';
import { UserRole } from 'src/common/interface';
import {
  AddOrderNoteDto,
  BulkOrderStatusDto,
  BulkOrderStatusResultDto,
  UpdateCourierDto,
  UpdateOrderStatusDto,
  UpdatePaymentStatusDto,
  UpdateShippingAddressDto,
} from '../dto/order.dto';
import { CustomerOrderHistoryDto } from '../dto/customer-history.dto';
import {
  CodReportQueryDto,
  OrderQueryOptions,
} from '../dto/order.query-options.dto';
import { OrderActor, OrderService } from '../order.service';

const toActor = (user: UserDocument): OrderActor => ({
  id: user._id.toString(),
  role: user.primaryRole,
});

@ApiTags('Admin Orders')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@Controller('admin/orders')
export class AdminOrderController {
  constructor(private readonly orderService: OrderService) {}

  @Get('stats')
  @ApiOperation({ summary: 'Get order overview statistics' })
  getStats() {
    return this.orderService.getStats();
  }

  @Get('reports/cod')
  @ApiOperation({
    summary:
      'Per-day COD delivered / failed / cancelled counts and amounts (Asia/Dhaka days, max 92)',
  })
  codReport(@Query() query: CodReportQueryDto) {
    return this.orderService.getCodReport(query);
  }

  @Get()
  @ApiOperation({
    summary:
      'Get all orders (filters: status, paymentStatus, search = order no. or phone, sort = newest|oldest)',
  })
  findAll(@Query() query: OrderQueryOptions) {
    return this.orderService.findAllForAdmin(query);
  }

  @Get('customer-history/:userId')
  @ApiOperation({
    summary:
      "Customer order history counts, spend and accounts sharing the customer's phone",
  })
  @ApiOkResponse({ type: CustomerOrderHistoryDto })
  customerHistory(@Param('userId') userId: string) {
    return this.orderService.getCustomerHistory(userId);
  }

  @Get(':id/audit')
  @ApiOperation({
    summary: 'Audit trail of staff actions on an order (newest first)',
  })
  audit(@Param('id') id: string) {
    return this.orderService.getAuditLog(id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get order details by system ID' })
  findOne(@Param('id') id: string) {
    return this.orderService.findOneForAdmin(id);
  }

  @Patch('status/:id')
  @ApiOperation({ summary: 'Update order status' })
  updateStatus(
    @Param('id') id: string,
    @Body() dto: UpdateOrderStatusDto,
    @CurrentUser() user: UserDocument,
  ) {
    return this.orderService.updateStatus(id, dto, toActor(user));
  }

  @Post('bulk-status')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({
    summary:
      'Apply CONFIRMED / PACKED / SHIPPED / CANCELLED to up to 50 orders; per-order result, one failure never aborts the rest',
  })
  @ApiOkResponse({ type: [BulkOrderStatusResultDto] })
  bulkStatus(
    @Body() dto: BulkOrderStatusDto,
    @CurrentUser() user: UserDocument,
  ) {
    return this.orderService.bulkUpdateStatus(dto, toActor(user));
  }

  @Post(':id/notes')
  @ApiOperation({
    summary: 'Add an internal note (admin only, never shown to customers)',
  })
  addNote(
    @Param('id') id: string,
    @Body() dto: AddOrderNoteDto,
    @CurrentUser() user: UserDocument,
  ) {
    return this.orderService.addAdminNote(id, dto, toActor(user));
  }

  @Patch(':id/courier')
  @ApiOperation({
    summary:
      'Set courier name / tracking number / tracking URL (CONFIRMED, PACKED or SHIPPED only)',
  })
  updateCourier(
    @Param('id') id: string,
    @Body() dto: UpdateCourierDto,
    @CurrentUser() user: UserDocument,
  ) {
    return this.orderService.updateCourier(id, dto, toActor(user));
  }

  @Patch('shipping-address/:id')
  @ApiOperation({
    summary:
      "Correct the order's shipping address snapshot (only before it ships)",
  })
  updateShippingAddress(
    @Param('id') id: string,
    @Body() dto: UpdateShippingAddressDto,
    @CurrentUser() user: UserDocument,
  ) {
    return this.orderService.updateShippingAddress(id, dto, toActor(user));
  }

  @Patch('payment-status/:id')
  @ApiOperation({ summary: 'Update order payment status' })
  updatePaymentStatus(
    @Param('id') id: string,
    @Body() dto: UpdatePaymentStatusDto,
    @CurrentUser() user: UserDocument,
  ) {
    return this.orderService.updatePaymentStatus(id, dto, toActor(user));
  }
}
