import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { createHash, randomUUID } from 'crypto';
import { config } from 'src/config';
import { UserService } from 'src/modules/user-service/user/user.service';
import { AUTH_CONSTANTS } from '../constants/auth.constants';
import { ChangePasswordDto } from '../dto/change-password.dto';
import { LoginDto } from '../dto/login.dto';
import { RegisterDto } from '../dto/register.dto';

import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import * as crypto from 'crypto';
import { ClientSession, Connection, Model } from 'mongoose';
import { CreateUserDto } from '../../user/dto/create-user.dto';
import { AccountStatus, UserDocument, UserRole } from '../../user/user.schema';
import {
  ForgotPasswordDto,
  ResetPasswordDto,
} from '../dto/forgot-password.dto';
import { VerifyEmailDto } from '../dto/verify-email.dto';
import {
  AUTH_EVENTS,
  PasswordResetRequestedEvent,
  UserRegisteredEvent,
  UserResendVerificationEvent,
} from '../events/auth.events';
import { generateHash } from '../helper/helper';
import {
  VerificationToken,
  VerificationTokenDocument,
  VerificationTokenType,
} from '../schemas/verification-token.schema';
import { isLockedOut } from 'src/common/guards/account-status.util';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private userService: UserService,
    private jwtService: JwtService,
    private eventEmitter: EventEmitter2,
    @InjectModel(VerificationToken.name)
    private verificationTokenModel: Model<VerificationTokenDocument>,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  async register(payload: RegisterDto) {
    const { password, fullName } = payload;
    const email = payload.email.trim().toLowerCase();

    const existingUser = await this.userService.findByEmail(email);
    if (existingUser) {
      if (existingUser.accountStatus === AccountStatus.PENDING_VERIFICATION) {
        const rawToken = await this.createVerificationToken(
          existingUser._id,
          VerificationTokenType.EMAIL_VERIFICATION,
        );

        this.eventEmitter.emit(
          AUTH_EVENTS.USER_REGISTERED,
          new UserRegisteredEvent(
            existingUser._id.toString(),
            email,
            rawToken,
            existingUser.profile?.fullName || fullName,
          ),
        );

        return {
          message:
            'We sent you a verification email. Please verify to continue.',
        };
      }

      throw new ConflictException('Email already exists');
    }

    const session = await this.connection.startSession();
    session.startTransaction();

    try {
      const userPayload: Partial<CreateUserDto> = {
        ...payload,
        email,
        password,
        profile: { fullName },
        accountStatus: AccountStatus.PENDING_VERIFICATION,
        primaryRole: UserRole.CUSTOMER,
      };

      const newUser = await this.userService.create(
        userPayload as CreateUserDto,
        session,
      );

      const rawToken = await this.createVerificationToken(
        newUser._id,
        VerificationTokenType.EMAIL_VERIFICATION,
        session,
      );

      await session.commitTransaction();

      this.eventEmitter.emit(
        AUTH_EVENTS.USER_REGISTERED,
        new UserRegisteredEvent(
          newUser._id.toString(),
          email,
          rawToken,
          fullName,
        ),
      );

      return {
        message: 'We sent you a verification email. Please verify to continue.',
      };
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      await session.endSession();
    }
  }

  async verifyEmail(payload: VerifyEmailDto) {
    const { token } = payload;
    const tokenHash = generateHash(token);

    const tokenRecord = await this.verificationTokenModel.findOne({
      tokenHash,
      type: VerificationTokenType.EMAIL_VERIFICATION,
      used: false,
      expiresAt: { $gt: new Date() },
    });

    if (!tokenRecord) {
      throw new BadRequestException('Invalid or expired verification token');
    }

    tokenRecord.used = true;
    await tokenRecord.save();

    const updatedUser = {
      accountStatus: AccountStatus.ACTIVE,
      verification: {
        emailVerified: true,
        emailVerifiedAt: new Date(),
        phoneVerified: false,
      },
    };
    await this.userService.update(tokenRecord.userId.toString(), updatedUser);
    return { message: 'Email verified successfully' };
  }

  async resendVerification(email: string) {
    const user = await this.userService.findByEmail(email.trim().toLowerCase());
    if (!user) {
      throw new BadRequestException('User not found');
    }

    if (user.verification.emailVerified) {
      throw new BadRequestException('Email is already verified');
    }

    // Throttling: Check if there's a recent token (within 2 minutes)
    const recentToken = await this.verificationTokenModel.findOne({
      userId: user._id,
      type: VerificationTokenType.EMAIL_VERIFICATION,
      createdAt: {
        $gt: new Date(
          Date.now() - AUTH_CONSTANTS.VERIFICATION_THROTTLE_MINUTES * 60 * 1000,
        ),
      },
    });

    if (recentToken) {
      throw new BadRequestException(
        'Please wait a moment before requesting another link',
      );
    }

    const rawToken = await this.createVerificationToken(
      user._id,
      VerificationTokenType.EMAIL_VERIFICATION,
    );

    this.eventEmitter.emit(
      AUTH_EVENTS.USER_RESEND_VERIFICATION,
      new UserResendVerificationEvent(
        user._id.toString(),
        user.email!,
        rawToken,
        user.profile.fullName,
      ),
    );

    return { message: 'Verification email resent' };
  }

  async forgotPassword(payload: ForgotPasswordDto) {
    const email = payload.email.trim().toLowerCase();
    const user = await this.userService.findByEmail(email, true);

    if (user && user.accountStatus !== AccountStatus.DELETED) {
      const secret = config.jwtSecretKey + user.password;
      const tokenPayload = {
        sub: user._id.toString(),
        email: user.email,
        type: 'password_reset',
      };

      const resetToken = this.jwtService.sign(tokenPayload, {
        secret,
        expiresIn: '15m',
      });

      this.eventEmitter.emit(
        AUTH_EVENTS.PASSWORD_RESET_REQUESTED,
        new PasswordResetRequestedEvent(
          user._id.toString(),
          user.email!,
          resetToken,
          user.profile?.fullName || '',
        ),
      );
    }

    // Always return a generic success message to prevent user enumeration
    return {
      message:
        'If an account with that email exists, a password reset link has been sent.',
    };
  }

  async verifyResetToken(token: string) {
    let unverifiedPayload: { sub?: string; type?: string };
    try {
      unverifiedPayload = this.jwtService.decode(token);
    } catch {
      throw new BadRequestException('Invalid or expired reset token');
    }

    if (
      !unverifiedPayload ||
      !unverifiedPayload.sub ||
      unverifiedPayload.type !== 'password_reset'
    ) {
      throw new BadRequestException('Invalid or expired reset token');
    }

    const user = await this.userService.findOne(unverifiedPayload.sub, true);
    if (!user || user.isDeleted) {
      throw new BadRequestException('Invalid or expired reset token');
    }

    const secret = config.jwtSecretKey + user.password;
    try {
      this.jwtService.verify(token, { secret });
    } catch {
      throw new BadRequestException('Invalid or expired reset token');
    }

    return { valid: true, user };
  }

  async resetPassword(payload: ResetPasswordDto) {
    const { token, newPassword } = payload;
    const { user } = await this.verifyResetToken(token);

    user.password = newPassword;
    if (!user.security) {
      user.security = {} as any;
    }
    user.security.refreshTokenHash = undefined;
    user.security.passwordChangedAt = new Date();

    await user.save();

    return { message: 'Password has been reset successfully.' };
  }

  async login(loginDto: LoginDto): Promise<{
    accessToken: string;
    refreshToken: string;
    user: ReturnType<AuthService['sanitizeUser']>;
  }> {
    const { phoneNumber, password } = loginDto;

    const email = loginDto.email?.trim().toLowerCase();

    if (!email && !phoneNumber) {
      throw new BadRequestException('Email or Phone Number is required');
    }

    let user: UserDocument | null = null;
    if (email) {
      user = await this.userService.findByEmail(email, true);
    } else if (phoneNumber) {
      user = await this.userService.findByPhoneNumber(phoneNumber, true);
    }

    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    // Brute Force Protection
    if (user.security.lockUntil && user.security.lockUntil > new Date()) {
      this.logger.warn(`Login attempt on locked account: ${user.email}`);
      throw new UnauthorizedException(
        `Account is locked until ${user.security.lockUntil.toISOString()}`,
      );
    }

    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      // Increment failed attempts
      const attempts = (user.security.failedLoginAttempts || 0) + 1;
      const updates: any = { failedLoginAttempts: attempts };

      if (attempts >= AUTH_CONSTANTS.MAX_FAILED_LOGIN_ATTEMPTS) {
        updates.lockUntil = new Date(
          Date.now() + AUTH_CONSTANTS.ACCOUNT_LOCKOUT_MINUTES * 60 * 1000,
        ); // 15 minutes
        updates.failedLoginAttempts = 0;
      }
      await this.userService.updateSecurity(user._id.toString(), updates);
      this.logger.warn(`Failed login attempt for user: ${user.email}`);
      throw new UnauthorizedException('Invalid credentials');
    }

    // Reset failed attempts on success
    if (user.security.failedLoginAttempts > 0 || user.security.lockUntil) {
      await this.userService.updateSecurity(user._id.toString(), {
        failedLoginAttempts: 0,
        lockUntil: undefined,
      });
    }

    if (
      user.accountStatus === AccountStatus.SUSPENDED ||
      user.accountStatus === AccountStatus.BLOCKED ||
      user.accountStatus === AccountStatus.DELETED ||
      user.accountStatus === AccountStatus.PENDING_VERIFICATION
    ) {
      const message =
        user.accountStatus === AccountStatus.PENDING_VERIFICATION
          ? 'Please verify your email to login'
          : `Account is ${user.accountStatus}`;
      throw new UnauthorizedException(message);
    }

    if (loginDto.portal === 'customer') {
      if (user.primaryRole !== UserRole.CUSTOMER) {
        throw new ForbiddenException(
          'Admin accounts cannot log in to the customer portal',
        );
      }
    } else if (loginDto.portal === 'admin') {
      if (
        user.primaryRole !== UserRole.ADMIN &&
        user.primaryRole !== UserRole.SUPER_ADMIN
      ) {
        throw new ForbiddenException(
          'Only admin accounts can log in to the admin portal',
        );
      }
    }

    return this.issueTokens(user);
  }

  async logout(userId: string) {
    const user = await this.userService.updateRefreshToken(userId, null);
    return { acknowledged: true, modifiedCount: user ? 1 : 0 };
  }

  async refreshTokens(refreshToken: string) {
    let payload: { sub?: string; typ?: string };
    try {
      payload = this.jwtService.verify(refreshToken, {
        secret: config.jwtRefreshSecretKey,
      });
    } catch {
      throw new UnauthorizedException('Invalid Refresh Token');
    }
    if (payload.typ !== 'refresh' || !payload.sub) {
      throw new UnauthorizedException('Invalid Refresh Token');
    }

    const user = await this.userService.findOne(payload.sub, true);
    if (!user || !user.security.refreshTokenHash || isLockedOut(user)) {
      throw new UnauthorizedException('Access Denied');
    }

    const refreshTokenMatches = await bcrypt.compare(
      this.digestToken(refreshToken),
      user.security.refreshTokenHash,
    );
    if (!refreshTokenMatches) {
      throw new UnauthorizedException('Access Denied');
    }

    // Rotate tokens
    return this.issueTokens(user);
  }

  /**
   * bcrypt only reads the first 72 bytes, and every JWT of a user shares that
   * prefix (header + `sub`/`email`), so hash a SHA-256 digest of the token.
   */
  private digestToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  async issueTokens(user: UserDocument) {
    const payload = {
      sub: user._id,
      email: user.email,
      role: user.primaryRole,
    };
    const accessToken = this.jwtService.sign({ ...payload, typ: 'access' });
    const refreshToken = this.jwtService.sign(
      { ...payload, typ: 'refresh', jti: randomUUID() },
      {
        expiresIn: '7d',
        secret: config.jwtRefreshSecretKey,
      },
    );

    const refreshTokenHash = await bcrypt.hash(
      this.digestToken(refreshToken),
      Number(config.saltRound),
    );
    await this.userService.updateRefreshToken(
      user._id.toString(),
      refreshTokenHash,
    );

    return {
      accessToken,
      refreshToken,
      user: this.sanitizeUser(user),
    };
  }

  sanitizeUser(user: UserDocument) {
    const u = user.toObject();
    return {
      _id: u._id,
      email: u.email,
      phoneNumber: u.phoneNumber,
      profile: u.profile,
      roles: u.roles,
      primaryRole: u.primaryRole,
      accountStatus: u.accountStatus,
    };
  }

  async changePassword(
    userId: string,
    changePasswordDto: ChangePasswordDto,
  ): Promise<{ message: string }> {
    const { currentPassword, newPassword } = changePasswordDto;

    if (currentPassword === newPassword) {
      throw new BadRequestException(
        'New password cannot be the same as current password',
      );
    }

    const user = await this.userService.findOne(userId, true);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const isPasswordValid = await bcrypt.compare(currentPassword, user.password);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid current password');
    }

    user.password = newPassword;
    if (!user.security) {
      user.security = {} as any;
    }
    user.security.refreshTokenHash = undefined;
    user.security.passwordChangedAt = new Date();

    await user.save();

    return { message: 'Password changed successfully.' };
  }

  async getMe(userId: string) {
    const user = await this.userService.findOne(userId);
    return this.sanitizeUser(user);
  }

  private async createVerificationToken(
    userId: any,
    type: VerificationTokenType,
    session?: ClientSession,
  ) {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = generateHash(rawToken);

    const tokenDoc = new this.verificationTokenModel({
      userId,
      tokenHash,
      type,
      expiresAt: new Date(
        Date.now() +
          AUTH_CONSTANTS.EMAIL_VERIFICATION_EXPIRY_MINUTES * 60 * 1000,
      ),
    });
    await tokenDoc.save({ session });

    return rawToken;
  }
}
