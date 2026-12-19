import { OrderService } from './order.service';

export const ACTOR = { id: '64b0000000000000000000aa', role: 'ADMIN' };

/** Refund model stub: no refund documents exist. */
export const noRefunds = () => ({
  exists: jest.fn().mockReturnValue({
    session: jest.fn().mockResolvedValue(null),
  }),
});

/** Shared builder for OrderService unit specs (positional constructor). */
export function buildOrderService(
  overrides: {
    model?: any;
    emitter?: any;
    connection?: any;
    couponService?: any;
    audit?: any;
    refundModel?: any;
  } = {},
) {
  const session = {
    startTransaction: jest.fn(),
    commitTransaction: jest.fn().mockResolvedValue(undefined),
    abortTransaction: jest.fn().mockResolvedValue(undefined),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
  const emitter = overrides.emitter ?? {
    emitAsync: jest.fn().mockResolvedValue([]),
    emit: jest.fn(),
  };
  const model = overrides.model ?? {};
  const connection = overrides.connection ?? {
    startSession: jest.fn().mockResolvedValue(session),
  };
  const audit = overrides.audit ?? {
    record: jest.fn().mockResolvedValue(undefined),
    listForOrder: jest.fn().mockResolvedValue([]),
  };
  const service = new OrderService(
    model,
    {} as any,
    overrides.couponService ?? {
      decrementUsage: jest.fn().mockResolvedValue(undefined),
    },
    {} as any,
    emitter,
    connection,
    {} as any,
    {} as any,
    {} as any,
    audit,
    overrides.refundModel ?? noRefunds(),
  );
  return { service, model, emitter, connection, session, audit };
}
