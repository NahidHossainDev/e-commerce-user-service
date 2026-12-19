import { CartService } from './cart.service';

const PID = '64b000000000000000000001';
const UID = '64b000000000000000000002';

const line = (variantSku?: string) => ({
  productId: { toString: () => PID },
  productName: 'P',
  productThumbnail: '',
  slug: 'p',
  price: { basePrice: 100, discountPrice: 0, discountRate: 0, currency: 'BDT' },
  availableStock: 10,
  variantSku,
  quantity: 1,
  isSelected: true,
  isOutOfStock: false,
});

describe('CartService exact variantSku matching (B61)', () => {
  let cart: any;
  let service: CartService;

  beforeEach(() => {
    cart = {
      _id: 'c1',
      userId: UID,
      items: [line('RED'), line(undefined)],
      save: jest.fn().mockResolvedValue(undefined),
    };
    const model: any = { findOne: jest.fn().mockResolvedValue(cart) };
    const emitter: any = {
      emitAsync: jest.fn().mockResolvedValue([
        {
          isAvailable: true,
          availableStock: 10,
          title: 'P',
          thumbnail: '',
          price: line().price,
        },
      ]),
    };
    service = new CartService(model, emitter);
  });

  const skus = () => cart.items.map((i: any) => i.variantSku);

  it('removing the product without sku keeps the variant line', async () => {
    await service.removeItem(UID, PID);
    expect(skus()).toEqual(['RED']);
  });

  it('removing with a sku keeps the no-variant line', async () => {
    await service.removeItem(UID, PID, 'RED');
    expect(skus()).toEqual([undefined]);
  });

  it('composite id `pid::RED` only removes the RED line', async () => {
    await service.removeItem(UID, `${PID}::RED`);
    expect(skus()).toEqual([undefined]);
  });

  it('update without sku changes only the no-variant line', async () => {
    await service.updateItemQuantity(UID, PID, { quantity: 4 } as any);
    expect(cart.items.map((i: any) => i.quantity)).toEqual([1, 4]);
  });

  it('update with a sku changes only that variant line', async () => {
    await service.updateItemQuantity(UID, PID, {
      quantity: 3,
      variantSku: 'RED',
    } as any);
    expect(cart.items.map((i: any) => i.quantity)).toEqual([3, 1]);
  });

  it('add with a new sku creates a separate line', async () => {
    await service.addToCart(UID, {
      productId: PID,
      quantity: 1,
      variantSku: 'BLUE',
    } as any);
    expect(skus()).toEqual(['RED', undefined, 'BLUE']);
  });

  it('add without sku merges into the no-variant line only', async () => {
    await service.addToCart(UID, { productId: PID, quantity: 2 } as any);
    expect(cart.items.map((i: any) => i.quantity)).toEqual([1, 3]);
  });
});
