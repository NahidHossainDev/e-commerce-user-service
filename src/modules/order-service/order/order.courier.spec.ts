// uuid ships ESM only, which jest does not transform here.
jest.mock('uuid', () => ({ v7: () => 'uuid', validate: () => true }));

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { OrderEvents } from 'src/common/events/order.events';
import { OrderStatus, PaymentMethod } from 'src/common/interface';
import { UpdateCourierDto, UpdateOrderStatusDto } from './dto/order.dto';
import { ACTOR, buildOrderService } from './order.spec-helpers';

const OID = '64b000000000000000000001';

const makeOrder = (status: OrderStatus) => ({
  _id: OID,
  orderId: 'ORD-1',
  userId: { toString: () => 'u1' },
  status,
  items: [],
  billingInfo: { payableAmount: 100, paymentMethod: PaymentMethod.COD },
  save: jest.fn().mockResolvedValue(undefined),
});

const errorsFor = async (cls: any, body: object) =>
  (await validate(plainToInstance(cls, body))).map((e) => e.property);

describe('Courier DTO validation', () => {
  it('accepts valid details and trims', async () => {
    const dto: any = plainToInstance(UpdateCourierDto, {
      courierName: '  Pathao ',
      trackingNumber: 'T-1',
      trackingUrl: 'https://track.example.com/t/1',
    });
    expect(await validate(dto)).toHaveLength(0);
    expect(dto.courierName).toBe('Pathao');
  });

  it('accepts an empty body (service decides)', async () => {
    expect(await errorsFor(UpdateCourierDto, {})).toEqual([]);
  });

  it.each([
    ['ftp://x.com/a', 'trackingUrl'],
    ['javascript:alert(1)', 'trackingUrl'],
    ['not a url', 'trackingUrl'],
    ['x'.repeat(501), 'trackingUrl'],
  ])('rejects trackingUrl %s', async (trackingUrl, prop) => {
    expect(await errorsFor(UpdateCourierDto, { trackingUrl })).toContain(prop);
  });

  it('rejects too-long and blank names/numbers', async () => {
    expect(
      await errorsFor(UpdateCourierDto, { courierName: 'x'.repeat(101) }),
    ).toContain('courierName');
    expect(
      await errorsFor(UpdateCourierDto, { trackingNumber: '   ' }),
    ).toContain('trackingNumber');
  });

  it('status DTO also accepts courier fields', async () => {
    expect(
      await errorsFor(UpdateOrderStatusDto, {
        status: OrderStatus.SHIPPED,
        courierName: 'RedX',
        trackingUrl: 'http://t.example.com',
      }),
    ).toEqual([]);
  });
});

describe('OrderService courier', () => {
  it('SHIPPED status update stores courier and puts it on the event', async () => {
    const order = makeOrder(OrderStatus.PACKED);
    const { service, emitter } = buildOrderService({
      model: { findById: jest.fn().mockResolvedValue(order) },
    });
    await service.updateStatus(
      OID,
      {
        status: OrderStatus.SHIPPED,
        courierName: 'Pathao',
        trackingNumber: 'T1',
        trackingUrl: 'https://t.example.com/1',
      },
      ACTOR,
    );
    expect(order).toMatchObject({
      status: OrderStatus.SHIPPED,
      courierName: 'Pathao',
      trackingNumber: 'T1',
      trackingUrl: 'https://t.example.com/1',
    });
    const call = emitter.emit.mock.calls.find(
      (c: any[]) => c[0] === OrderEvents.ORDER_STATUS_UPDATED,
    );
    expect(call[1]).toMatchObject({
      courierName: 'Pathao',
      trackingNumber: 'T1',
    });
  });

  it('rejects courier fields on a non-SHIPPED transition', async () => {
    const order = makeOrder(OrderStatus.PENDING);
    const { service } = buildOrderService({
      model: { findById: jest.fn().mockResolvedValue(order) },
    });
    await expect(
      service.updateStatus(
        OID,
        {
          status: OrderStatus.CONFIRMED,
          courierName: 'Pathao',
        },
        ACTOR,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(order.save).not.toHaveBeenCalled();
  });

  it.each([OrderStatus.CONFIRMED, OrderStatus.PACKED, OrderStatus.SHIPPED])(
    'updateCourier works in %s',
    async (status) => {
      const order = makeOrder(status);
      const { service } = buildOrderService({
        model: { findById: jest.fn().mockResolvedValue(order) },
      });
      await service.updateCourier(OID, { trackingNumber: 'N9' }, ACTOR);
      expect(order).toMatchObject({ trackingNumber: 'N9' });
      expect(order.save).toHaveBeenCalled();
    },
  );

  it.each([
    OrderStatus.PENDING,
    OrderStatus.DELIVERED,
    OrderStatus.CANCELLED,
    OrderStatus.DELIVERY_FAILED,
  ])('updateCourier is refused in %s', async (status) => {
    const order = makeOrder(status);
    const { service } = buildOrderService({
      model: { findById: jest.fn().mockResolvedValue(order) },
    });
    await expect(
      service.updateCourier(OID, { courierName: 'X' }, ACTOR),
    ).rejects.toThrow(BadRequestException);
    expect(order.save).not.toHaveBeenCalled();
  });

  it('updateCourier needs at least one field and a real order', async () => {
    const { service } = buildOrderService({
      model: { findById: jest.fn().mockResolvedValue(null) },
    });
    await expect(service.updateCourier(OID, {}, ACTOR)).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      service.updateCourier(OID, { courierName: 'X' }, ACTOR),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.updateCourier('nope', { courierName: 'X' }, ACTOR),
    ).rejects.toThrow(NotFoundException);
  });
});
