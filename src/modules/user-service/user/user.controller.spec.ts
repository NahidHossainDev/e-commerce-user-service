import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { UserController } from './user.controller';
import { UserDocument, UserRole } from './user.schema';
import { UserService } from './user.service';

describe('UserController', () => {
  let controller: UserController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [UserController],
      providers: [UserService],
    })
      // Stub every dependency (models, other services): these are smoke tests.
      .useMocker(() => ({}))
      .compile();

    controller = module.get<UserController>(UserController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('email on self-update', () => {
    const userOf = (primaryRole: UserRole) =>
      ({ _id: 'u1', primaryRole, roles: [] }) as unknown as UserDocument;

    const setup = (email?: string) => {
      const update = jest.fn().mockResolvedValue({});
      const service = {
        findOne: () => Promise.resolve({ email }),
        update,
      } as unknown as UserService;
      const subject = new UserController(service);
      const patch = (dto: object, role = UserRole.CUSTOMER) =>
        subject.update(userOf(role), 'u1', dto);
      return { patch, update };
    };

    it.each(['other@example.com', '', null])(
      'refuses a customer changing it to %p',
      async (email) => {
        const t = setup('a@example.com');
        await expect(t.patch({ email })).rejects.toThrow(BadRequestException);
        expect(t.update).not.toHaveBeenCalled();
      },
    );

    it('refuses a customer adding one to an account without it', async () => {
      const t = setup();
      await expect(t.patch({ email: 'a@example.com' })).rejects.toThrow(
        BadRequestException,
      );
    });

    it('accepts the current one in any case without writing it', async () => {
      const t = setup('a@example.com');
      await t.patch({
        email: 'A@Example.com',
        profile: { fullName: 'A' },
      });
      expect(t.update.mock.calls[0].slice(0, 2)).toEqual([
        'u1',
        {
          profile: { fullName: 'A' },
        },
      ]);
    });

    it('lets an admin change it', async () => {
      const t = setup('a@example.com');
      await t.patch({ email: 'b@example.com' }, UserRole.SUPER_ADMIN);
      expect(t.update.mock.calls[0].slice(0, 2)).toEqual([
        'u1',
        { email: 'b@example.com' },
      ]);
    });
  });
});
