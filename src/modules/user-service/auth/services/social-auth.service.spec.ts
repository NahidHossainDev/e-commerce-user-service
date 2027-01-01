import { UnauthorizedException } from '@nestjs/common';
import { model, Types } from 'mongoose';
import { AccountStatus, UserSchema } from '../../user/user.schema';
import { UserService } from '../../user/user.service';
import { AuthService } from './auth.service';
import { SocialAuthService } from './social-auth.service';

jest.mock('src/config', () => ({
  config: { social: { google: {}, facebook: {} } },
}));

const UserModel = model('SocialSpecUser', UserSchema);

describe('SocialAuthService', () => {
  const setup = (
    account: Record<string, unknown> | null,
    profile: Record<string, unknown> = {},
  ) => {
    const user =
      account &&
      UserModel.hydrate({
        _id: new Types.ObjectId(),
        email: 'a@example.com',
        password: 'old-hash',
        accountStatus: AccountStatus.ACTIVE,
        verification: { emailVerified: false, phoneVerified: true },
        security: { refreshTokenHash: 'old-token' },
        ...account,
      });
    const saved: Record<string, unknown>[] = [];
    if (user) {
      jest.spyOn(user, 'save').mockImplementation(() => {
        saved.push({
          passwordModified: user.isModified('password'),
          password: user.password,
          refreshTokenHash: user.get('security.refreshTokenHash') as unknown,
          accountStatus: user.accountStatus,
        });
        return Promise.resolve(user);
      });
    }
    const update = jest.fn().mockResolvedValue(user);
    const create = jest.fn().mockResolvedValue({});
    const issueTokens = jest.fn().mockResolvedValue({});
    const service = new SocialAuthService(
      {
        findByEmail: () => Promise.resolve(user),
        update,
        create,
      } as unknown as UserService,
      { issueTokens } as unknown as AuthService,
    );
    const payload = {
      email: 'a@example.com',
      sub: 's',
      id: 's',
      name: 'A',
      ...profile,
    };
    for (const method of ['verifyGoogleToken', 'verifyFacebookToken']) {
      jest
        .spyOn(
          service as unknown as Record<string, () => Promise<unknown>>,
          method,
        )
        .mockResolvedValue(payload);
    }
    const google = () => service.googleLogin({ googleIdToken: 't' });
    const facebook = () => service.facebookLogin({ facebookAccessToken: 't' });
    return { google, facebook, update, create, issueTokens, saved };
  };

  const updatesOf = (update: jest.Mock) =>
    (update.mock.calls as [string, Record<string, unknown>][])[0][1];

  const verified = { email_verified: true };

  describe('Google', () => {
    it('marks the email verified with a date when linking', async () => {
      const t = setup({}, verified);
      await t.google();
      expect(updatesOf(t.update)).toMatchObject({
        googleId: 's',
        'verification.emailVerified': true,
        'verification.emailVerifiedAt': expect.any(Date),
      });
      // Only these paths change, so phoneVerified survives.
      expect(updatesOf(t.update)).not.toHaveProperty('verification');
      expect(t.saved).toHaveLength(0);
    });

    it.each([false, undefined, 'true'])(
      'refuses to link when email_verified is %p',
      async (email_verified) => {
        const t = setup({}, { email_verified });
        await expect(t.google()).rejects.toThrow(UnauthorizedException);
        expect(t.update).not.toHaveBeenCalled();
        expect(t.saved).toHaveLength(0);
        expect(t.issueTokens).not.toHaveBeenCalled();
      },
    );

    it('activates a pending account and discards its password and session', async () => {
      const t = setup(
        { accountStatus: AccountStatus.PENDING_VERIFICATION },
        verified,
      );
      await t.google();
      expect(t.saved).toEqual([
        {
          passwordModified: true,
          password: expect.stringMatching(/^[0-9a-f]{32}$/),
          refreshTokenHash: undefined,
          accountStatus: AccountStatus.ACTIVE,
        },
      ]);
      expect(updatesOf(t.update)).toHaveProperty(
        ['verification.emailVerifiedAt'],
        expect.any(Date),
      );
      expect(t.issueTokens).toHaveBeenCalled();
    });

    it.each([
      AccountStatus.SUSPENDED,
      AccountStatus.BLOCKED,
      AccountStatus.DELETED,
    ])('does not activate a %s account', async (accountStatus) => {
      const t = setup({ accountStatus }, verified);
      await t.google();
      expect(t.saved).toHaveLength(0);
      expect(updatesOf(t.update)).not.toHaveProperty('accountStatus');
    });

    it('does not activate a soft-deleted pending account', async () => {
      const t = setup(
        {
          accountStatus: AccountStatus.PENDING_VERIFICATION,
          isDeleted: true,
        },
        verified,
      );
      await t.google();
      expect(t.saved).toHaveLength(0);
    });

    it('creates a new account with a verified email', async () => {
      const t = setup(null, verified);
      await t.google();
      const [[created]] = t.create.mock.calls as [
        [{ verification: Record<string, unknown> }],
      ];
      expect(created.verification).toMatchObject({
        emailVerified: true,
        emailVerifiedAt: expect.any(Date),
      });
    });

    it.each([false, undefined, 'true'])(
      'refuses to create an account when email_verified is %p',
      async (email_verified) => {
        const t = setup(null, { email_verified });
        await expect(t.google()).rejects.toThrow(UnauthorizedException);
        expect(t.create).not.toHaveBeenCalled();
        expect(t.issueTokens).not.toHaveBeenCalled();
      },
    );
  });

  describe('Facebook (no verification signal)', () => {
    it('neither verifies nor activates an existing account', async () => {
      const t = setup({ accountStatus: AccountStatus.PENDING_VERIFICATION });
      await t.facebook();
      expect(t.saved).toHaveLength(0);
      expect(Object.keys(updatesOf(t.update)).sort()).toEqual([
        'facebookId',
        'provider',
        'socialData.facebook',
      ]);
    });

    it('creates a new account with an unverified email', async () => {
      const t = setup(null);
      await t.facebook();
      const [[created]] = t.create.mock.calls as [
        [{ verification: Record<string, unknown> }],
      ];
      expect(created.verification.emailVerified).toBe(false);
    });
  });
});
