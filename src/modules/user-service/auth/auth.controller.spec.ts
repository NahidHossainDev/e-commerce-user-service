import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { AuthController } from './auth.controller';
import { RefreshTokenDto } from './dto/refresh-token.dto';

describe('AuthController.refresh', () => {
  const refreshTokens = jest.fn().mockResolvedValue({ accessToken: 'a' });
  const controller = new AuthController({ refreshTokens } as never, {} as never, {} as never);

  beforeEach(() => refreshTokens.mockClear());

  it('rotates using the token from the request body', async () => {
    await controller.refresh({ refreshToken: 'body-token' });
    expect(refreshTokens).toHaveBeenCalledWith('body-token');
  });

  it('ignores the refreshToken cookie (handler takes only the body)', () => {
    expect(controller.refresh.length).toBe(1);
  });

  it('DTO rejects a missing or empty refreshToken (cookie-only call -> 400)', async () => {
    for (const body of [{}, { refreshToken: '' }, { refreshToken: 5 }]) {
      const errors = await validate(plainToInstance(RefreshTokenDto, body));
      expect(errors.length).toBeGreaterThan(0);
    }
    const ok = await validate(
      plainToInstance(RefreshTokenDto, { refreshToken: 'x' }),
    );
    expect(ok).toHaveLength(0);
  });
});
