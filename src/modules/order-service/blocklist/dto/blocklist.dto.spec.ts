import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateBlocklistDto } from './blocklist.dto';

const check = (o: object) =>
  validate(plainToInstance(CreateBlocklistDto, o)).then((e) =>
    e.map((x) => x.property),
  );

describe('CreateBlocklistDto', () => {
  it('requires city and postalCode for ADDRESS', async () => {
    const props = await check({
      type: 'ADDRESS',
      value: 'House 1',
      reason: 'x',
    });
    expect(props).toEqual(expect.arrayContaining(['city', 'postalCode']));
  });
  it('accepts a full ADDRESS', async () => {
    expect(
      await check({
        type: 'ADDRESS',
        value: 'House 1',
        city: 'Dhaka',
        postalCode: '1205',
        reason: 'x',
      }),
    ).toEqual([]);
  });
  it('does not require city for PHONE', async () => {
    expect(
      await check({ type: 'PHONE', value: '01712345678', reason: 'x' }),
    ).toEqual([]);
  });
});
