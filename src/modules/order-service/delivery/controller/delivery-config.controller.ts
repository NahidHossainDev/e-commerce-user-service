import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CouponService } from '../../coupon/coupon.service';
import { DeliveryConfigService } from '../delivery-config.service';
import { CalculateDeliveryFeeDto } from '../dto/delivery-config.dto';

@ApiTags('Delivery Configuration')
@Controller('delivery-config')
export class DeliveryConfigController {
  constructor(
    private readonly deliveryConfigService: DeliveryConfigService,
    private readonly couponService: CouponService,
  ) {}

  @Get('public')
  @ApiOperation({ summary: 'Get active delivery configuration and zones for storefront' })
  async getPublicConfig() {
    const config = await this.deliveryConfigService.getOrCreateConfig();
    return {
      defaultFee: config.defaultFee,
      enableGlobalFreeDelivery: config.enableGlobalFreeDelivery,
      globalFreeDeliveryMinOrder: config.globalFreeDeliveryMinOrder,
      zones: (config.zones || [])
        .filter((z) => z.isActive)
        .map((z) => ({
          _id: z._id,
          name: z.name,
          code: z.code,
          deliveryFee: z.deliveryFee,
          isDefault: z.isDefault,
          matchedCities: z.matchedCities,
          freeDeliveryPolicy: z.freeDeliveryPolicy,
          minOrderForFreeDelivery: z.minOrderForFreeDelivery,
          estimatedDays: z.estimatedDays,
        })),
    };
  }

  @Post('calculate')
  @ApiOperation({ summary: 'Preview delivery fee calculation for given cart subtotal and city' })
  async calculateFee(@Body() dto: CalculateDeliveryFeeDto) {
    return this.deliveryConfigService.calculateDeliveryFee(
      dto.subTotal,
      dto.city,
      dto.couponCode ? await this.findUsableCoupon(dto.couponCode) : undefined,
    );
  }

  /**
   * The preview only needs the coupon's discount type. An unknown, inactive or
   * out-of-window code is ignored here; checkout validates coupons fully.
   */
  private async findUsableCoupon(code: string) {
    try {
      const coupon = await this.couponService.findActiveCouponByCode(code);
      const now = new Date();
      if (coupon.validFrom && coupon.validFrom > now) return undefined;
      if (coupon.validTo && coupon.validTo < now) return undefined;
      return coupon;
    } catch {
      return undefined;
    }
  }
}
