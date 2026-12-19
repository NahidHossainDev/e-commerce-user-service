import { OrderService } from './order.service';

/** Shared builder for OrderService unit specs (positional constructor). */
export function buildOrderService(
  overrides: {
    model?: any;
    emitter?: any;
    connection?: any;
    couponService?: any;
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
  );
  return { service, model, emitter, connection, session };
}
