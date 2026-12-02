import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BrandModule } from '../brand/brand.module';
import { Brand, BrandSchema } from '../brand/schemas/brand.schema';
import { CategoryModule } from '../category/category.module';
import {
  Category,
  CategorySchema,
} from '../category/schemas/category.schema';
import { InventoryModule } from '../inventory/inventory.module';
import { AdminProductController } from './controller/admin-product.controller';
import { ProductController } from './product.controller';
import { ProductEventsController } from './product.events.controller';
import { ProductService } from './product.service';
import { Product, ProductSchema } from './schemas/product.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Product.name, schema: ProductSchema },
      { name: Category.name, schema: CategorySchema },
      { name: Brand.name, schema: BrandSchema },
    ]),
    InventoryModule,
    CategoryModule,
    BrandModule,
  ],
  controllers: [
    ProductController,
    AdminProductController,
    ProductEventsController,
  ],
  providers: [ProductService],
  exports: [ProductService, MongooseModule],
})
export class ProductModule {}
