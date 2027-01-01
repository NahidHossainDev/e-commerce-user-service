import { Test, TestingModule } from '@nestjs/testing';
import { UserService } from './user.service';

describe('UserService', () => {
  let service: UserService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [UserService],
    })
      // Stub every dependency (models, other services): these are smoke tests.
      .useMocker(() => ({}))
      .compile();

    service = module.get<UserService>(UserService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('phone verification on update', () => {
    const run = async (phoneNumber: string, unverifyChangedPhone: boolean) => {
      const findByIdAndUpdate = jest
        .fn()
        .mockResolvedValue({ _id: 'u1', profile: {} });
      const subject = new UserService(
        {
          findById: () =>
            Promise.resolve({ phoneNumber: '+8801700000000', profile: {} }),
          findByIdAndUpdate,
        } as never,
        { emit: jest.fn() } as never,
      );
      await subject.update('u1', { phoneNumber }, { unverifyChangedPhone });
      const [[, payload]] = findByIdAndUpdate.mock.calls as [
        [string, Record<string, unknown>],
      ];
      return payload;
    };

    it('drops the verified flag when the number changes', async () => {
      await expect(run('+8801800000000', true)).resolves.toMatchObject({
        'verification.phoneVerified': false,
      });
    });

    it.each([
      ['+8801700000000', true],
      ['+8801800000000', false],
    ])('keeps it for %s (unverify: %p)', async (phone, unverify) => {
      await expect(run(phone, unverify)).resolves.toEqual({
        phoneNumber: phone,
      });
    });
  });
});
