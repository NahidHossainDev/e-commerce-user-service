import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import axios from 'axios';
import { OAuth2Client } from 'google-auth-library';
import { config } from 'src/config';
import {
  AccountStatus,
  AuthProvider,
  UserDocument,
} from 'src/modules/user-service/user/user.schema';
import { UserService } from 'src/modules/user-service/user/user.service';
import { FacebookLoginDto, GoogleLoginDto } from '../dto/social-auth.dto';
import { generateRandomPassword } from '../helper/helper';
import { AuthService } from './auth.service';

@Injectable()
export class SocialAuthService {
  private readonly logger = new Logger(SocialAuthService.name);

  constructor(
    private readonly userService: UserService,
    private readonly authService: AuthService,
  ) {}

  generateGoogleAuthUrl(options?: {
    callbackUrl?: string;
    redirectUri?: string;
    /** Opaque value the frontend stores in a cookie and checks on the callback (login CSRF protection). */
    nonce?: string;
  }): string {
    const clientId = config.social.google.clientId;
    if (!clientId) {
      throw new BadRequestException(
        'Google Client ID is not configured on the backend.',
      );
    }

    const redirectUri =
      options?.redirectUri ||
      config.social.google.callbackUrl ||
      `${config.social.frontendAppUrl}/api/auth/google/callback`;

    const stateObj = {
      callbackUrl: options?.callbackUrl || '/',
      nonce: options?.nonce,
      ts: Date.now(),
    };
    const state = Buffer.from(JSON.stringify(stateObj)).toString('base64url');

    const client = new OAuth2Client(
      clientId,
      config.social.google.clientSecret,
      redirectUri,
    );

    return client.generateAuthUrl({
      access_type: 'offline',
      scope: ['openid', 'email', 'profile'],
      prompt: 'select_account',
      response_type: 'code',
      state,
      redirect_uri: redirectUri,
    });
  }

  generateFacebookAuthUrl(options?: {
    callbackUrl?: string;
    redirectUri?: string;
    /** Opaque value the frontend stores in a cookie and checks on the callback (login CSRF protection). */
    nonce?: string;
  }): string {
    const appId = config.social.facebook.appId;
    if (!appId) {
      throw new BadRequestException(
        'Facebook App ID is not configured on the backend.',
      );
    }

    const redirectUri =
      options?.redirectUri ||
      config.social.facebook.callbackUrl ||
      `${config.social.frontendAppUrl}/api/auth/facebook/callback`;

    const stateObj = {
      callbackUrl: options?.callbackUrl || '/',
      nonce: options?.nonce,
      ts: Date.now(),
    };
    const state = Buffer.from(JSON.stringify(stateObj)).toString('base64url');

    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'email,public_profile',
      state,
    });

    return `https://www.facebook.com/v21.0/dialog/oauth?${params.toString()}`;
  }

  async googleLogin(payload: GoogleLoginDto) {
    const { googleIdToken, code, redirectUri } = payload;
    let googleUser: any = null;

    if (code) {
      const clientId = config.social.google.clientId;
      const clientSecret = config.social.google.clientSecret;
      if (!clientSecret) {
        this.logger.error('GOOGLE_CLIENT_SECRET is missing in backend .env');
        throw new BadRequestException(
          'Google Client Secret is missing. Please set GOOGLE_CLIENT_SECRET in backend .env',
        );
      }

      const effectiveRedirectUri =
        redirectUri ||
        config.social.google.callbackUrl ||
        `${config.social.frontendAppUrl}/api/auth/google/callback`;

      const client = new OAuth2Client(
        clientId,
        clientSecret,
        effectiveRedirectUri,
      );

      try {
        const { tokens } = await client.getToken(code);
        if (!tokens.id_token) {
          throw new UnauthorizedException(
            'No ID token received from Google code exchange.',
          );
        }

        const ticket = await client.verifyIdToken({
          idToken: tokens.id_token,
          audience: clientId,
        });
        googleUser = ticket.getPayload();
      } catch (error: any) {
        const errorDetail =
          error?.response?.data?.error_description ||
          error?.message ||
          'Failed to exchange authorization code with Google.';
        this.logger.error(`Google code exchange failed: ${errorDetail}`);
        throw new UnauthorizedException(errorDetail);
      }
    } else if (googleIdToken) {
      googleUser = await this.verifyGoogleToken(googleIdToken);
    } else {
      throw new BadRequestException(
        'Either code or googleIdToken must be provided.',
      );
    }

    if (!googleUser || !googleUser.email) {
      this.logger.warn('Invalid Google Token attempt');
      throw new UnauthorizedException('Invalid Google Token or user profile');
    }

    const {
      email,
      name,
      sub: googleId,
      picture,
      given_name,
      family_name,
      locale,
      email_verified,
    } = googleUser;

    const googleProfile = {
      id: googleId,
      email,
      fullName: name,
      firstName: given_name,
      lastName: family_name,
      avatarUrl: picture,
      locale,
      emailVerified: email_verified === true,
      syncedAt: new Date(),
    };

    let user = await this.userService.findByEmail(email, true);
    if (user) {
      const updates: any = {
        'socialData.google': googleProfile,
      };
      if (!googleProfile.emailVerified && user.googleId !== googleId) {
        this.logger.warn('Refused to link an unverified Google email');
        throw new UnauthorizedException(
          'Your Google email is not verified. Verify it with Google or log in with your password.',
        );
      }
      if (!user.googleId) {
        updates.googleId = googleId;
        updates.provider = AuthProvider.GOOGLE;
      }
      if (!user.profile?.imageUrl && picture) {
        updates['profile.imageUrl'] = picture;
      }
      if (googleProfile.emailVerified) {
        await this.activatePendingAccount(user);
        if (!user.verification?.emailVerified) {
          updates['verification.emailVerified'] = true;
          updates['verification.emailVerifiedAt'] = new Date();
        }
      }
      await this.userService.update(user._id.toString(), updates);
    } else {
      if (!googleProfile.emailVerified) {
        this.logger.warn('Refused to sign up an unverified Google email');
        throw new UnauthorizedException(
          'Your Google email is not verified. Verify it with Google first.',
        );
      }
      const newUser = {
        email,
        password: generateRandomPassword(),
        profile: {
          fullName: name as string,
          ...(picture ? { imageUrl: picture } : {}),
        },
        googleId,
        provider: AuthProvider.GOOGLE,
        accountStatus: AccountStatus.ACTIVE,
        verification: {
          emailVerified: true,
          emailVerifiedAt: new Date(),
          phoneVerified: false,
        },
        socialData: {
          google: googleProfile,
        },
      };
      user = await this.userService.create(newUser);
    }

    return this.authService.issueTokens(user);
  }

  async facebookLogin(payload: FacebookLoginDto) {
    const { facebookAccessToken, code, redirectUri } = payload;
    let fbUser: any = null;

    // Both are needed to check which app a token was issued to.
    const { appId, appSecret } = config.social.facebook;
    if (!appId || !appSecret) {
      this.logger.error('FACEBOOK_APP_ID or FACEBOOK_APP_SECRET is missing');
      throw new BadRequestException('Facebook login is not configured.');
    }

    if (code) {
      const effectiveRedirectUri =
        redirectUri ||
        config.social.facebook.callbackUrl ||
        `${config.social.frontendAppUrl}/api/auth/facebook/callback`;

      try {
        const params = new URLSearchParams({
          client_id: appId,
          redirect_uri: effectiveRedirectUri,
          client_secret: appSecret,
          code,
        });

        const tokenRes = await axios.get(
          `https://graph.facebook.com/v21.0/oauth/access_token?${params.toString()}`,
        );
        const accessToken = tokenRes.data?.access_token;
        if (!accessToken) {
          throw new UnauthorizedException(
            'No access token received from Facebook code exchange.',
          );
        }
        fbUser = await this.verifyFacebookToken(accessToken);
      } catch (error: any) {
        this.logger.error(
          `Facebook code exchange failed: ${error?.response?.data?.error?.message || error?.message}`,
        );
        throw new UnauthorizedException(
          error?.response?.data?.error?.message ||
            'Failed to exchange authorization code with Facebook.',
        );
      }
    } else if (facebookAccessToken) {
      fbUser = await this.verifyFacebookToken(facebookAccessToken);
    } else {
      throw new BadRequestException(
        'Either code or facebookAccessToken must be provided.',
      );
    }

    if (!fbUser) {
      this.logger.warn('Invalid Facebook Token attempt');
      throw new UnauthorizedException('Invalid Facebook Token');
    }

    const { email, name, id: facebookId } = fbUser;
    const fbAvatarUrl = fbUser.picture?.data?.url;

    const facebookProfile = {
      id: facebookId,
      email,
      fullName: name,
      avatarUrl: fbAvatarUrl,
      syncedAt: new Date(),
    };

    // The Facebook id is the only identity Facebook proves.
    let user = await this.userService.findByFacebookId(facebookId);
    if (user) {
      const updates: any = {
        'socialData.facebook': facebookProfile,
      };
      if (!user.profile?.imageUrl && fbAvatarUrl) {
        updates['profile.imageUrl'] = fbAvatarUrl;
      }
      await this.userService.update(user._id.toString(), updates);
    } else {
      if (!email) {
        throw new BadRequestException(
          'Email not provided by Facebook. Please use phone login.',
        );
      }
      // Facebook does not say whether the email is confirmed, so it cannot
      // prove ownership of an existing account.
      if (await this.userService.findByEmail(email)) {
        throw new ConflictException(
          'An account with this email already exists. Please log in with the method you signed up with.',
        );
      }
      const newUser = {
        email,
        password: generateRandomPassword(),
        profile: {
          fullName: name,
          ...(fbAvatarUrl ? { imageUrl: fbAvatarUrl } : {}),
        },
        facebookId,
        provider: AuthProvider.FACEBOOK,
        accountStatus: AccountStatus.ACTIVE,
        verification: {
          // Facebook does not say whether the email is confirmed.
          emailVerified: false,
          phoneVerified: false,
        },
        socialData: {
          facebook: facebookProfile,
        },
      };
      user = await this.userService.create(newUser);
    }

    return this.authService.issueTokens(user);
  }

  /**
   * The provider proved who owns the email, so an unverified sign-up can be
   * activated. Whoever registered it may not be the owner: their password and
   * session must stop working. `userService.update` drops `password`, so this
   * saves the document.
   */
  private async activatePendingAccount(user: UserDocument) {
    if (
      user.accountStatus !== AccountStatus.PENDING_VERIFICATION ||
      user.isDeleted
    ) {
      return;
    }
    user.password = generateRandomPassword();
    user.set('security.refreshTokenHash', undefined);
    user.accountStatus = AccountStatus.ACTIVE;
    await user.save();
  }

  private async verifyGoogleToken(token: string) {
    const client = new OAuth2Client(config.social.google.clientId);
    try {
      const ticket = await client.verifyIdToken({
        idToken: token,
        audience: config.social.google.clientId,
      });
      return ticket.getPayload();
    } catch (error) {
      return null;
    }
  }

  /**
   * `/me` answers for a token of any Facebook app, so first ask Facebook which
   * app the token belongs to.
   */
  private async verifyFacebookToken(token: string) {
    const { appId, appSecret } = config.social.facebook;
    if (!appId || !appSecret) return null;
    try {
      const debug = await axios.get('https://graph.facebook.com/debug_token', {
        params: {
          input_token: token,
          access_token: `${appId}|${appSecret}`,
        },
      });
      const info = debug.data?.data;
      if (info?.is_valid !== true || String(info.app_id) !== appId) {
        return null;
      }

      const { data } = await axios.get('https://graph.facebook.com/me', {
        params: {
          fields: 'id,name,email,picture.type(large)',
          access_token: token,
        },
      });
      return data?.id ? data : null;
    } catch {
      return null;
    }
  }
}
