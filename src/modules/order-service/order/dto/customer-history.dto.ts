import { ApiProperty } from '@nestjs/swagger';

export class SharedPhoneAccountDto {
  @ApiProperty() userId: string;
  @ApiProperty({ nullable: true }) name: string | null;
  @ApiProperty() orderCount: number;
}

export class CustomerOrderHistoryDto {
  @ApiProperty() userId: string;
  @ApiProperty() total: number;
  @ApiProperty() delivered: number;
  @ApiProperty({ description: 'Orders with status DELIVERY_FAILED' })
  deliveryFailed: number;
  @ApiProperty() cancelled: number;
  @ApiProperty() returned: number;
  @ApiProperty() refunded: number;
  @ApiProperty({ description: 'PENDING, CONFIRMED, PACKED or SHIPPED' })
  active: number;
  @ApiProperty({ description: 'Sum of payableAmount of DELIVERED orders' })
  totalSpent: number;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  firstOrderAt: Date | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  lastOrderAt: Date | null;
  @ApiProperty({ type: [SharedPhoneAccountDto] })
  sharedPhoneAccounts: SharedPhoneAccountDto[];
}
