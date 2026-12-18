import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  Order,
  OrderSchema,
} from 'src/modules/order-service/order/schemas/order.schema';
import { Brand, BrandSchema } from '../brand/schemas/brand.schema';
import { Product, ProductSchema } from '../product/schemas/product.schema';
import { ReviewController } from './review.controller';
import { ReviewService } from './review.service';
import {
  RatingSummary,
  RatingSummarySchema,
} from './schemas/rating-summary.schema';
import { Review, ReviewSchema } from './schemas/review.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Review.name, schema: ReviewSchema },
      { name: RatingSummary.name, schema: RatingSummarySchema },
      { name: Product.name, schema: ProductSchema },
      { name: Brand.name, schema: BrandSchema },
      { name: Order.name, schema: OrderSchema },
    ]),
  ],
  controllers: [ReviewController],
  providers: [ReviewService],
  exports: [ReviewService],
})
export class ReviewModule {}
