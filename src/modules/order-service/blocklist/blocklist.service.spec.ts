import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { BlocklistService } from './blocklist.service';
import { BlocklistType } from './schemas/blocklist.schema';

const ADMIN = '64b000000000000000000009';

function setup(userPhone?: string) {
  const model: any = {
    findOne: jest.fn(),
    findById: jest.fn(),
    create: jest.fn().mockImplementation((d) => Promise.resolve(d)),
    exists: jest.fn().mockResolvedValue(null),
  };
  const userModel: any = {
    findById: jest.fn().mockReturnValue({
      select: () => ({
        lean: () => Promise.resolve({ phoneNumber: userPhone }),
      }),
    }),
  };
  return { model, userModel, service: new BlocklistService(model, userModel) };
}

describe('BlocklistService admin', () => {
  it('creates a normalised phone entry', async () => {
    const { service, model } = setup();
    model.findOne.mockResolvedValue(null);
    await service.create(
      { type: BlocklistType.PHONE, value: '+880 1712-345678', reason: 'fake' },
      ADMIN,
    );
    expect(model.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'PHONE',
        value: '01712345678',
        displayValue: '+880 1712-345678',
        isActive: true,
      }),
    );
  });

  it('rejects duplicate active entries', async () => {
    const { service, model } = setup();
    model.findOne.mockResolvedValue({ isActive: true });
    await expect(
      service.create(
        { type: BlocklistType.PHONE, value: '01712345678', reason: 'x' },
        ADMIN,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('reactivates an inactive entry and updates the reason', async () => {
    const { service, model } = setup();
    const existing: any = {
      isActive: false,
      reason: 'old',
      save: jest.fn().mockImplementation(function (this: any) {
        return Promise.resolve(this);
      }),
    };
    model.findOne.mockResolvedValue(existing);
    const res: any = await service.create(
      { type: BlocklistType.PHONE, value: '01712345678', reason: 'new' },
      ADMIN,
    );
    expect(res.isActive).toBe(true);
    expect(res.reason).toBe('new');
    expect(model.create).not.toHaveBeenCalled();
  });

  it('soft-deactivates and 404s on unknown id', async () => {
    const { service, model } = setup();
    const entry: any = {
      isActive: true,
      save: jest.fn().mockResolvedValue('ok'),
    };
    model.findById.mockResolvedValue(entry);
    await service.deactivate('x');
    expect(entry.isActive).toBe(false);
    model.findById.mockResolvedValue(null);
    await expect(service.deactivate('y')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('builds the filter from a whitelist only', () => {
    const { service } = setup();
    const filter = service.buildFilter({
      type: BlocklistType.PHONE,
      isActive: 'true',
      searchTerm: 'a.b',
      $where: 'evil',
      value: { $ne: null },
    } as any);
    expect(filter.type).toBe('PHONE');
    expect(filter.isActive).toBe(true);
    expect((filter as any).$where).toBeUndefined();
    expect((filter as any).value).toBeUndefined();
    expect(filter.$or).toHaveLength(2);
    expect(JSON.stringify(filter.$or)).toContain('a\\\\.b');
  });

  it('ignores invalid type', () => {
    const { service } = setup();
    expect(service.buildFilter({ type: 'X' } as any)).toEqual({});
  });
});

describe('BlocklistService create validation / address key', () => {
  it('400 on empty or invalid values', async () => {
    const { service, model } = setup();
    model.findOne.mockResolvedValue(null);
    for (const dto of [
      { type: BlocklistType.PHONE, value: '   ', reason: 'x' },
      { type: BlocklistType.PHONE, value: '12345', reason: 'x' },
      { type: BlocklistType.ADDRESS, value: ' ,, ', reason: 'x' },
    ]) {
      await expect(service.create(dto as any, ADMIN)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
  });

  it('address entry key equals the checkout key', async () => {
    const { service, model } = setup();
    model.findOne.mockResolvedValue(null);
    await service.create(
      {
        type: BlocklistType.ADDRESS,
        value: 'House 1, Rd 5',
        city: 'Dhaka',
        postalCode: '১২০৫',
        reason: 'x',
      },
      ADMIN,
    );
    const key = model.create.mock.calls[0][0].value;
    model.exists.mockResolvedValue(null);
    await service.isBlocked({
      userId: 'u',
      street: 'house 1 road 5',
      city: 'DHAKA',
      postalCode: '1205',
    });
    expect(model.exists.mock.calls[0][0].$or).toContainEqual({
      type: 'ADDRESS',
      value: key,
    });
  });
});

describe('BlocklistService.isBlocked', () => {
  const addr = {
    userId: 'u1',
    phone: '01800000000',
    street: 'House 1',
    city: 'Dhaka',
  };

  it('is false when nothing matches', async () => {
    const { service } = setup('01900000000');
    expect(await service.isBlocked(addr)).toBe(false);
  });

  it('matches a phone saved in an evasive format', async () => {
    const { service, model } = setup();
    await service.isBlocked({ ...addr, phone: '+৮৮০ 1712-345678 ext 9' });
    expect(model.exists.mock.calls[0][0].$or[0]).toEqual({
      type: 'PHONE',
      value: { $in: ['01712345678'] },
    });
  });

  it('queries shipping phone, user phone and address key (active only)', async () => {
    const { service, model } = setup('+8801900000000');
    model.exists.mockResolvedValue({ _id: 1 });
    expect(await service.isBlocked(addr)).toBe(true);
    const q = model.exists.mock.calls[0][0];
    expect(q.isActive).toBe(true);
    expect(q.$or).toEqual([
      { type: 'PHONE', value: { $in: ['01800000000', '01900000000'] } },
      { type: 'ADDRESS', value: 'house 1 dhaka' },
    ]);
  });
});
