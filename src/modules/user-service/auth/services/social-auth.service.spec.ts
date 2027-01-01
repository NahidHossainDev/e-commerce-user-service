import { model, Types } from 'mongoose';
import { UserSchema } from '../../user/user.schema';
import { UserService } from '../../user/user.service';
import { AuthService } from './auth.service';
import { SocialAuthService } from './social-auth.service';

jest.mock('src/config', () => ({
  config: { social: { google: {}, facebook: {} } },
}));

const UserModel = model('SocialSpecUser', UserSchema);

describe('SocialAuthService: linking an existing account', () => {
  const link = async (provider: 'google' | 'facebook') => {
    const user = UserModel.hydrate({
      _id: new Types.ObjectId(),
      email: 'a@example.com',
      verification: { emailVerified: false, phoneVerified: true },
    });
    const update = jest.fn().mockResolvedValue(user);
    const service = new SocialAuthService(
      {
        findByEmail: () => Promise.resolve(user),
        update,
      } as unknown as UserService,
      {
        issueTokens: () => Promise.resolve({}),
      } as unknown as AuthService,
    );
    const profile = { email: 'a@example.com', sub: 's', id: 's', name: 'A' };
    jest
      .spyOn(
        service as unknown as Record<string, () => Promise<unknown>>,
        provider === 'google' ? 'verifyGoogleToken' : 'verifyFacebookToken',
      )
      .mockResolvedValue(profile);

    if (provider === 'google') {
      await service.googleLogin({ googleIdToken: 't' });
    } else {
      await service.facebookLogin({ facebookAccessToken: 't' });
    }

    // Cast the update the way Mongoose does before sending it.
    const [[, updates]] = update.mock.calls as [[string, object]];
    const query = UserModel.findByIdAndUpdate(user._id, updates);
    const cast = (
      query as unknown as {
        _castUpdate: (u: unknown) => {
          $set: { verification: { toObject: () => Record<string, unknown> } };
        };
      }
    )._castUpdate(query.getUpdate());
    return cast.$set.verification.toObject();
  };

  it.each(['google', 'facebook'] as const)(
    '%s marks the email verified and keeps the phone flag',
    async (provider) => {
      await expect(link(provider)).resolves.toMatchObject({
        emailVerified: true,
        phoneVerified: true,
      });
    },
  );
});
