import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { QueryOptions } from 'src/common/dto';
import { OrderStatus, PaymentStatus } from '../schemas/order.schema';

export class OrderQueryOptions extends QueryOptions {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  searchTerm?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsMongoId()
  userId?: string;

  @ApiPropertyOptional({ enum: OrderStatus })
  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @ApiPropertyOptional({ enum: PaymentStatus })
  @IsOptional()
  @IsEnum(PaymentStatus)
  paymentStatus?: PaymentStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsMongoId()
  addressId?: string;

  @ApiPropertyOptional({
    description: 'Order number or customer phone (partial match)',
    maxLength: 50,
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  search?: string;

  @ApiPropertyOptional({
    enum: ['newest', 'oldest'],
    description:
      'Order by creation time. Default newest; use oldest for the PENDING queue.',
  })
  @IsOptional()
  @IsIn(['newest', 'oldest'])
  sort?: 'newest' | 'oldest';

  @ApiPropertyOptional({
    enum: ['true'],
    description: 'Only orders flagged for a confirmation call (admin queue)',
  })
  @IsOptional()
  @IsIn(['true'])
  needsConfirmation?: 'true';
}

/** GET /admin/orders/reports/cod: inclusive Asia/Dhaka calendar days. */
export class CodReportQueryDto {
  @ApiProperty({ example: '2026-12-01' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be YYYY-MM-DD' })
  from: string;

  @ApiProperty({
    example: '2026-12-31',
    description: 'Max 92 days from `from`',
  })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be YYYY-MM-DD' })
  to: string;
}
