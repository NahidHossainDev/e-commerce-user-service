import { Schema as MongooseSchema, model, Types } from 'mongoose';
import { ProductCheckAvailabilityEvent } from '../../../common/events/product.events';
import { ProductEventsController } from './product.events.controller';
import { ProductService } from './product.service';
import { ProductSchema } from './schemas/product.schema';

const ProductModel = model(
  'AvailabilitySpecProduct',
  ProductSchema as unknown as MongooseSchema,
);

/** A document as Mongoose returns it from a query, not a plain object. */
const hydratedProduct = () =>
  ProductModel.hydrate({
    _id: new Types.ObjectId(),
    title: 'Pan',
    slug: 'pan',
    status: 'ACTIVE',
    stock: 10,
    price: {
      basePrice: 500,
      discountPrice: 450,
      discountRate: 10,
      currency: 'BDT',
    },
    variants: [
      { name: 'K-1', sku: 'K-1', stock: 5, additionalPrice: 0 },
      { name: 'K-3', sku: 'K-3', stock: 5, additionalPrice: 160 },
    ],
  });

describe('ProductEventsController.handleCheckAvailability', () => {
  const check = (variantSku?: string) => {
    const service = {
      findOneAdmin: () => Promise.resolve(hydratedProduct()),
    } as unknown as ProductService;
    return new ProductEventsController(service).handleCheckAvailability(
      new ProductCheckAvailabilityEvent({ productId: 'p', variantSku }),
    );
  };

  it.each([
    [undefined, 500, 450],
    ['K-1', 500, 450],
    ['K-3', 660, 594],
  ])(
    'returns a plain numeric price for variant %s',
    async (sku, basePrice, discountPrice) => {
      const result = await check(sku);
      expect({ ...result.price }).toEqual({
        basePrice,
        discountPrice,
        discountRate: 10,
        currency: 'BDT',
      });
    },
  );
});
