import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { CartItemKeyDto } from '../../cart/dto/cart.dto';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from '../schemas/order.schema';

// --- Order DTOs ---

export class PaymentIntentDto {
  @IsOptional()
  @IsEnum(PaymentMethod)
  method?: PaymentMethod;

  @IsOptional()
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod;

  @IsOptional()
  @IsBoolean()
  useWallet?: boolean;

  @IsOptional()
  @IsBoolean()
  useCashback?: boolean;
}

export class ApplyCouponDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  code: string;
}

export class CheckoutDto {
  @ApiProperty()
  @IsMongoId()
  @IsNotEmpty()
  addressId: string;

  @ApiProperty()
  @Type(() => PaymentIntentDto)
  @ValidateNested()
  paymentIntent: PaymentIntentDto;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  couponId?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  note?: string;

  @ApiProperty({
    required: false,
    type: [CartItemKeyDto],
    description:
      'Cart items to order. When given, only these are ordered and the rest stay in the cart.',
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CartItemKeyDto)
  @IsOptional()
  selectedItems?: CartItemKeyDto[];
}

/** Admin correction of an order's shipping address (before it ships). */
export class UpdateShippingAddressDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  fullName?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  phoneNumber?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  type?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  street?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  city?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  state?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  postalCode?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  country?: string;
}

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** Optional courier / tracking details (admin only). */
export class CourierDetailsDto {
  @ApiProperty({ required: false, maxLength: 100, example: 'Pathao' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  courierName?: string;

  @ApiProperty({ required: false, maxLength: 100 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  trackingNumber?: string;

  @ApiProperty({
    required: false,
    maxLength: 500,
    description: 'Must start with http:// or https://',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'trackingUrl must be a valid http or https URL' },
  )
  trackingUrl?: string;
}

/** PATCH /admin/orders/:id/courier. At least one field is required. */
export class UpdateCourierDto extends CourierDetailsDto {}

export class UpdateOrderStatusDto extends CourierDetailsDto {
  @ApiProperty({ enum: OrderStatus })
  @IsEnum(OrderStatus)
  status: OrderStatus;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  reason?: string;
}

export class UpdatePaymentStatusDto {
  @ApiProperty({ enum: PaymentStatus })
  @IsEnum(PaymentStatus)
  status: PaymentStatus;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  transactionId?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  failureReason?: string;
}

export class CancelOrderDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  reason: string;
}

export class RetryPaymentDto {
  @ApiProperty({ enum: PaymentMethod, example: PaymentMethod.SSL })
  @IsEnum(PaymentMethod)
  paymentMethod: PaymentMethod;
}

/** POST /admin/orders/:id/notes */
export class AddOrderNoteDto {
  @ApiProperty({ maxLength: 500, description: 'Internal note (admin only)' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  note: string;
}

/** The only statuses an admin may apply to many orders at once. */
export const BULK_ORDER_STATUSES = [
  OrderStatus.CONFIRMED,
  OrderStatus.PACKED,
  OrderStatus.SHIPPED,
  OrderStatus.CANCELLED,
] as const;

/** POST /admin/orders/bulk-status */
export class BulkOrderStatusDto {
  @ApiProperty({
    type: [String],
    maxItems: 50,
    description: 'Unique order _ids (1-50)',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsMongoId({ each: true })
  orderIds: string[];

  @ApiProperty({ enum: BULK_ORDER_STATUSES })
  @IsIn(BULK_ORDER_STATUSES)
  status: OrderStatus;

  @ApiProperty({ required: false, maxLength: 500 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class BulkOrderStatusResultDto {
  @ApiProperty() orderId: string;
  @ApiProperty() ok: boolean;
  @ApiProperty({ required: false }) error?: string;
}

/** Public order tracking: the order number plus the delivery phone on the order. */
export class TrackOrderDto {
  @ApiProperty({ example: 'ORD-261220-0001' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  orderId: string;

  @ApiProperty({ example: '01712345678' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  phoneNumber: string;
}
