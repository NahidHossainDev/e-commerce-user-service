import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Connection } from 'mongoose';

/** Liveness/readiness probe for Cloud Run: GET /api/v1/health */
@ApiExcludeController()
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  @Get()
  check() {
    // readyState 1 = connected
    if (this.connection.readyState !== 1) {
      throw new ServiceUnavailableException('database not connected');
    }
    return { status: 'ok' };
  }
}
