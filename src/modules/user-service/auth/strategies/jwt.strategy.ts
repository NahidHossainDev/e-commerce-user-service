import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { isLockedOut } from 'src/common/guards/account-status.util';
import { config } from 'src/config';
import { UserService } from 'src/modules/user-service/user/user.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private userService: UserService) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        ExtractJwt.fromAuthHeaderAsBearerToken(),
        (req: any) => req?.cookies?.accessToken || req?.cookies?.COOKIE_ACCESS_TOKEN,
      ]),
      ignoreExpiration: false,
      secretOrKey: config.jwtSecretKey,
    });
  }

  async validate(payload: any) {
    // Refresh tokens use a different secret, but never accept one as access.
    if (payload?.typ === 'refresh') {
      throw new UnauthorizedException();
    }
    const user = await this.userService.findOne(payload.sub);
    if (!user) {
      throw new UnauthorizedException();
    }
    // Blocked/suspended/deleted users lose access on their next request.
    if (isLockedOut(user)) {
      throw new UnauthorizedException(`Account is ${user.accountStatus}`);
    }
    return user;
  }
}
