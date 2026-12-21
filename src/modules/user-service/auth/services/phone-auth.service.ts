import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { config } from 'src/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  AccountStatus,
  AuthProvider,
} from 'src/modules/user-service/user/user.schema';
import { UserService } from 'src/modules/user-service/user/user.service';
import { AUTH_CONSTANTS } from '../constants/auth.constants';
import { PhoneStartDto, PhoneVerifyDto } from '../dto/phone-auth.dto';
import { AUTH_EVENTS, PhoneOtpRequestedEvent } from '../events/auth.events';
import {
  generateHash,
  generateOtp,
  generateRandomPassword,
} from '../helper/helper';
import { OtpLog, OtpLogDocument } from '../schemas/otp-log.schema';
import { Otp, OtpDocument } from '../schemas/otp.schema';
import { AuthService } from './auth.service';

@Injectable()
export class PhoneAuthService {
  private readonly logger = new Logger(PhoneAuthService.name);

  constructor(
    private readonly userService: UserService,
    private readonly eventEmitter: EventEmitter2,
    private readonly authService: AuthService,
    @InjectModel(Otp.name)
    private readonly otpModel: Model<OtpDocument>,
    @InjectModel(OtpLog.name)
    private readonly otpLogModel: Model<OtpLogDocument>,
  ) {}

  async phoneStart(payload: PhoneStartDto) {
    const { phoneNumber } = payload;

    // No SMS gateway is integrated yet: fail loudly instead of pretending
    // an OTP was sent. SMS_PROVIDER=console logs the OTP for development.
    if (!config.sms.provider) {
      throw new ServiceUnavailableException(
        'Phone sign-in is not available right now. Please use email instead.',
      );
    }

    // Daily Limit Check
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const count = await this.otpLogModel.countDocuments({
      phoneNumber,
      attemptedAt: { $gte: today },
    });

    if (count >= 5) {
      this.logger.warn(`Daily SMS limit reached for ${phoneNumber}`);
      throw new BadRequestException(
        'Daily SMS limit reached. Try again tomorrow.',
      );
    }

    // Per-number hourly limit and a global daily cap (SMS costs money)
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const lastHour = await this.otpLogModel.countDocuments({
      phoneNumber,
      attemptedAt: { $gte: hourAgo },
    });
    if (lastHour >= 3) {
      throw new BadRequestException(
        'Too many codes requested. Please try again in an hour.',
      );
    }
    const sentToday = await this.otpLogModel.countDocuments({
      attemptedAt: { $gte: today },
    });
    if (sentToday >= config.sms.dailyCap) {
      this.logger.error(
        `Global daily SMS cap (${config.sms.dailyCap}) reached`,
      );
      throw new ServiceUnavailableException(
        'Phone sign-in is busy right now. Please use email or try later.',
      );
    }

    // Generate 6-digit numeric OTP
    const rawOtp = generateOtp();
    const otpHash = generateHash(rawOtp);

    // Store hashed OTP
    await this.otpModel.findOneAndUpdate(
      { phoneNumber },
      {
        phoneNumber,
        otpHash,
        expiresAt: new Date(
          Date.now() + AUTH_CONSTANTS.PHONE_OTP_EXPIRY_MINUTES * 60 * 1000,
        ),
        attempts: 0,
        verified: false,
      },
      { upsert: true, new: true },
    );

    // Emit Event
    this.eventEmitter.emit(
      AUTH_EVENTS.PHONE_OTP_REQUESTED,
      new PhoneOtpRequestedEvent(phoneNumber, rawOtp),
    );

    // Log Attempt
    await this.otpLogModel.create({
      phoneNumber,
      attemptedAt: new Date(),
      success: true,
    });

    return {
      message: 'OTP sent successfully',
    };
  }

  /** Checks the OTP for a phone and marks it used. Throws on any failure. */
  private async consumeOtp(phoneNumber: string, otp: string) {
    const otpHash = generateHash(otp);

    const otpRecord = await this.otpModel.findOne({
      phoneNumber,
      expiresAt: { $gt: new Date() },
      verified: false,
    });

    if (!otpRecord) {
      throw new BadRequestException('Invalid or expired OTP');
    }

    if (otpRecord.attempts >= 5) {
      throw new BadRequestException(
        'Too many invalid attempts. Please request a new OTP.',
      );
    }

    if (otpRecord.otpHash !== otpHash) {
      otpRecord.attempts += 1;
      await otpRecord.save();
      throw new BadRequestException('Invalid OTP');
    }

    otpRecord.verified = true;
    await otpRecord.save();
  }

  /** A phone already verified on another account cannot be linked again. */
  private async assertPhoneFreeForUser(userId: string, phoneNumber: string) {
    const owner = await this.userService.findByPhoneNumber(phoneNumber);
    if (
      owner &&
      owner._id.toString() !== userId &&
      owner.verification?.phoneVerified
    ) {
      throw new BadRequestException('This phone number cannot be used');
    }
  }

  /** Logged-in customer asks for an OTP to verify a phone for their account. */
  async linkPhoneStart(userId: string, payload: PhoneStartDto) {
    await this.assertPhoneFreeForUser(userId, payload.phoneNumber);
    return this.phoneStart(payload);
  }

  /**
   * Verifies the OTP and attaches the phone to the logged-in account. Unlike
   * phoneVerify this never creates a user or switches the session.
   */
  async linkPhoneVerify(userId: string, payload: PhoneVerifyDto) {
    await this.assertPhoneFreeForUser(userId, payload.phoneNumber);
    await this.consumeOtp(payload.phoneNumber, payload.otp);

    const user = await this.userService.findOne(userId);
    const currentVerification =
      (user.verification as any)?.toObject?.() ?? user.verification;
    await this.userService.update(userId, {
      phoneNumber: payload.phoneNumber,
      verification: {
        ...currentVerification,
        phoneVerified: true,
        phoneVerifiedAt: new Date(),
      },
    } as any);
    return { message: 'Phone number verified' };
  }

  async phoneVerify(payload: PhoneVerifyDto) {
    const { phoneNumber, otp } = payload;
    await this.consumeOtp(phoneNumber, otp);

    // Find or Create User
    let user = await this.userService.findByPhoneNumber(phoneNumber);
    if (!user) {
      const newUser = {
        phoneNumber,
        password: generateRandomPassword(),
        profile: { fullName: `User ${phoneNumber.slice(-4)}` },
        accountStatus: AccountStatus.ACTIVE,
        provider: AuthProvider.LOCAL,
        verification: {
          phoneVerified: true,
          phoneVerifiedAt: new Date(),
          emailVerified: false,
        },
      };
      user = await this.userService.create(newUser);
    } else {
      // Spreading the Mongoose subdocument would carry its internal keys
      // ($__, _doc) and make the update write back the old values.
      const currentVerification =
        (user.verification as any)?.toObject?.() ?? user.verification;
      const updatedUser = {
        accountStatus: AccountStatus.ACTIVE,
        verification: {
          ...currentVerification,
          phoneVerified: true,
          phoneVerifiedAt: new Date(),
        },
      };
      await this.userService.update(user._id.toString(), updatedUser);
    }

    return this.authService.issueTokens(user);
  }

  async resendPhoneOtp(phoneNumber: string) {
    return this.phoneStart({ phoneNumber });
  }
}
