import { ServiceUnavailableException } from '@nestjs/common';
import { Connection, ConnectionStates } from 'mongoose';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  const make = (readyState: number) =>
    new HealthController({ readyState } as unknown as Connection);

  it('returns ok when the database is connected', () => {
    expect(make(ConnectionStates.connected).check()).toEqual({ status: 'ok' });
  });

  it('throws 503 when the database is not connected', () => {
    for (const state of [
      ConnectionStates.disconnected,
      ConnectionStates.connecting,
    ]) {
      expect(() => make(state).check()).toThrow(ServiceUnavailableException);
    }
  });
});
