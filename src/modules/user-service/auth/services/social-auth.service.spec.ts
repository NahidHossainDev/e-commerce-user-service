import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import axios from 'axios';
import { model, Types } from 'mongoose';
import { AccountStatus, UserSchema } from '../../user/user.schema';
import { UserService } from '../../user/user.service';
import { AuthService } from './auth.service';
import { SocialAuthService } from './social-auth.service';
import { config } from 'src/config';

jest.mock('src/config', () => ({
  config: {
    social: {
      google: {},
      facebook: { appId: 'app-1', appSecret: 'secret-1' },
    },
  },
}));

const UserModel = model('SocialSpecUser', UserSchema);

describe('SocialAuthService', () => {
  const setup = (
    account: Record<string, unknown> | null,
    profile: Record<string, unknown> = {},
    linkedByFacebookId = false,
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
        findByFacebookId: () =>
          Promise.resolve(linkedByFacebookId ? user : null),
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
    it('refuses to link an existing account by email', async () => {
      const t = setup({ accountStatus: AccountStatus.PENDING_VERIFICATION });
      await expect(t.facebook()).rejects.toThrow(ConflictException);
      expect(t.update).not.toHaveBeenCalled();
      expect(t.create).not.toHaveBeenCalled();
      expect(t.saved).toHaveLength(0);
      expect(t.issueTokens).not.toHaveBeenCalled();
    });

    it('logs in the account already linked to the Facebook id', async () => {
      const t = setup({ facebookId: 's' }, { email: undefined }, true);
      await t.facebook();
      expect(Object.keys(updatesOf(t.update))).toEqual(['socialData.facebook']);
      expect(t.issueTokens).toHaveBeenCalled();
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

  describe('Facebook token check', () => {
    const service = new SocialAuthService(
      {} as UserService,
      {} as AuthService,
    );
    const verify = () =>
      (
        service as unknown as {
          verifyFacebookToken: (token: string) => Promise<unknown>;
        }
      ).verifyFacebookToken('user-token');
    const graph = (debug: Record<string, unknown>) =>
      jest
        .spyOn(axios, 'get')
        .mockImplementation((url) =>
          Promise.resolve(
            url.endsWith('/debug_token')
              ? { data: { data: debug } }
              : { data: { id: 's' } },
          ),
        );

    afterEach(() => {
      jest.restoreAllMocks();
      config.social.facebook.appSecret = 'secret-1';
    });

    it('accepts a valid token of this app', async () => {
      const get = graph({ is_valid: true, app_id: 'app-1' });
      await expect(verify()).resolves.toEqual({ id: 's' });
      expect(get).toHaveBeenCalledWith(
        'https://graph.facebook.com/debug_token',
        {
          params: {
            input_token: 'user-token',
            access_token: 'app-1|secret-1',
          },
        },
      );
    });

    it.each([
      { is_valid: true, app_id: 'another-app' },
      { is_valid: false, app_id: 'app-1' },
      {},
    ])('rejects %p without reading the profile', async (debug) => {
      const get = graph(debug);
      await expect(verify()).resolves.toBeNull();
      expect(get).toHaveBeenCalledTimes(1);
    });

    it('refuses token login when the app secret is not configured', async () => {
      config.social.facebook.appSecret = '';
      const get = jest.spyOn(axios, 'get');
      await expect(
        service.facebookLogin({ facebookAccessToken: 't' }),
      ).rejects.toThrow(BadRequestException);
      expect(get).not.toHaveBeenCalled();
    });
  });
});
