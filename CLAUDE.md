# e-commerce-user-service: NestJS backend (all domains)

Single NestJS monolith serving **both** frontends at `http://localhost:5500/api/v1` (Swagger `/api/v1/docs`). Despite the name it owns users, catalog, cart, orders, coupons, delivery, refunds, issues, payments, wallet, notifications, media and CMS.

System-wide docs: [../CLAUDE.md](../CLAUDE.md) · [API contracts](../docs/claude/api-contracts.md) · [Data models](../docs/claude/data-models.md) · [Business rules](../docs/claude/domain-and-business-rules.md) · [Auth](../docs/claude/auth-and-permissions.md) · [Known issues](../docs/claude/known-issues.md)

## Stack (installed versions)
NestJS 11.1 (`@nestjs/core` 11.1.6) · Mongoose 8.19.3 (`@nestjs/mongoose` 11) · passport-jwt + `@nestjs/jwt` 11 · class-validator 0.14 / class-transformer 0.5 · `@nestjs/event-emitter` 3 · `@nestjs/throttler` 6 · `@nestjs/swagger` 11 · bcrypt 6 · sharp 0.34 · `@aws-sdk/client-s3` 3 (R2) · `@supabase/supabase-js` 2 · nodemailer 7 · google-auth-library 10 · TypeScript 5.7 · Jest 29 · Node 20.

## Commands
```bash
yarn dev            # nest start --watch
yarn build          # nest build → dist/ (dist is committed)
yarn start:prod     # node dist/main.js
yarn lint           # eslint --fix (mutates files)
yarn format         # prettier --write
yarn test           # jest unit specs (src/**/*.spec.ts), mostly boilerplate
yarn test:e2e       # test/*.e2e-spec.ts (needs DB)
EXPORT_SWAGGER=true yarn dev   # also writes ./openapi.json
```
`yarn seed` loads idempotent dev data (SUPER_ADMIN from `SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD`, catalog, delivery zones, coupon, CMS home). `yarn enums:sync` regenerates the frontends' `src/generated/backend-enums.ts` after an enum change. Docker: `docker-compose.yml`. Requires a MongoDB **replica set** (transactions). Env vars: [env-and-setup.md](../docs/claude/env-and-setup.md#backend-e-commerce-user-serviceenv-read-in-srcconfigts-unless-noted).

## Folder structure
```
src/
  main.ts                      bootstrap: cookie-parser, CORS, Swagger, prefix api/v1, global filter/pipe/interceptor
  app.module.ts                Config, Mongoose, EventEmitter(wildcard), Throttler(100/60s), domain modules
  config.ts                    env parsing + validation (throws on missing required vars)
  common/
    constants/                 AppCurrency (BDT default), paginateOptions
    decorators/                @CurrentUser(), @Roles()
    dto/queryOptions.dto.ts    base QueryOptions (page, limit, sortBy, sortOrder)
    events/                    cross-module event names + payload classes (inventory, media, order, product, user)
    guards/                    JwtAuthGuard, OptionalJwtAuthGuard, RolesGuard
    interface/                 OrderStatus, PaymentStatus, PaymentMethod, UserRole, IPaginatedResponse, IGenericError
    schemas/price.schema.ts    shared Price sub-document
  modules/
    user-service/{auth,user,address,wishlist}
    product-service/{product,category,brand,inventory,review,unit}
    order-service/{order,cart,coupon,refund,issue,delivery}
    payment-service/{payment,wallet}
    communication-service/notification   in-app notifications + email providers + templates
    media/                     upload, WebP optimisation, storage adapters (R2 / Supabase), attach/detach listener
    cms/{pages,components}     storefront page builder data
  utils/
    response/                  GlobalExceptionFilter, GlobalResponseTransformer, ApiWrappedResponse
    errors/                    class-validator/Mongoose error mappers
    helpers/                   pick, paginationHelpers, createSlug, extractMediaIdFromUrl, generateBaseId (uuidv7)
    mongodb/getPaginatedData.ts  find/aggregate + count → {data, meta}
    product-helper.ts          generateSlug, generateSKU, calculateDiscountedPrice
test/                          e2e specs
openapi.json                   generated Swagger (authoritative contract snapshot)
```

## Core conventions (details in [conventions.md](../docs/claude/conventions.md#backend-nestjs-e-commerce-user-service))
- Responses are wrapped automatically: return plain data from controllers. Errors → throw Nest `HttpException` subclasses.
- `ValidationPipe({transform, whitelist})`: undecorated body fields are silently dropped.
- Admin routes: separate `admin-<feature>.controller.ts`, `@Controller('admin/<feature>')`, class-level `@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)`.
- Customer data: always scope queries by `user._id` from `@CurrentUser()`.
- Cross-module: inject exported services, or `eventEmitter.emitAsync(EVENT, payload)` with a listener (`@OnEvent`). Event map: [architecture.md §3](../docs/claude/architecture.md#3-in-process-event-map).
- Multi-collection writes: Mongo session + transaction (pattern in `order.service.ts#checkout`).
- Images: emit `MediaEvent.IMAGE_ATTACHED/DETACHED` when an entity stores/replaces an uploaded URL (`brand.service.ts`).
- Prettier: single quotes, trailing commas, width 80, LF.

## Recipes

### Add an endpoint to an existing feature
1. DTO in `dto/` with class-validator + `@ApiProperty` (copy `order-service/coupon/dto/coupon.dto.ts`).
2. Service method (throw `NotFoundException` etc.).
3. Controller method; **static paths above `:id` routes**. Admin → `controller/admin-*.controller.ts`.
4. Document with `@ApiOperation` + `@ApiWrappedResponse`.
5. Update `../docs/claude/api-contracts.md` and the calling frontend's types.

### Add a new feature module
Copy `src/modules/order-service/coupon/`:
1. `schemas/x.schema.ts` (`@Schema({timestamps:true, collection:'xs'})`, indexes).
2. `dto/x.dto.ts`, `dto/x.query-options.dto.ts extends QueryOptions`.
3. `x.service.ts` with `@InjectModel(X.name)`; paginate with `pick` + explicit filter whitelist + `getPaginatedData` (see conventions; **don't** spread the query DTO into the filter).
4. `controller/x.controller.ts` + `controller/admin-x.controller.ts`.
5. `x.module.ts`: `MongooseModule.forFeature`, `controllers: [both]`, `providers`, `exports: [XService]`.
6. Import/export it in the domain module (e.g. `order-service.module.ts`).
7. Add the collection to `../docs/claude/data-models.md`.

### Add a model field
Add `@Prop` to the schema, the DTO field with validators (else it's stripped), update frontend types in `e-commerce-admin-frontend/src/features/<f>/api/types.ts` and/or `e-commerce-public-frontend/src/libs/api/<m>/<m>.types.ts`.

### Protect a route
`@UseGuards(JwtAuthGuard)` (customer) or `@UseGuards(JwtAuthGuard, RolesGuard) @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)` (admin). Guest-optional: `OptionalJwtAuthGuard` (see `coupon/controller/coupon.controller.ts`).

### Emit and handle a domain event
Define name + payload class in `src/common/events/<x>.events.ts`; emit with `this.eventEmitter.emit(...)` or `await this.eventEmitter.emitAsync(...)` (result array, take `[0]`); handle with `@OnEvent(NAME)` in a provider of the owning module (e.g. `inventory.service.ts#handleAdjustStock`).

## Gotchas / don't
- Read [known-issues.md](../docs/claude/known-issues.md) before touching auth, payments, refunds, wallet, inventory or CMS. Payments are simulator-only, SMS is console-only, wallet top-up/cashback are unfinished.
- Build list filters from an explicit whitelist and `escapeRegex` user search terms (see `refund.service.ts#findAll`). Role checks in handlers: `src/common/guards/user-roles.util.ts`.
- Don't throw `new Error()` (→ 500). Don't add fields named `isNew`/`id` to schemas.
- `user.password`/`security` are `select:false`: use `userService.findOne(id, true)` / `findByEmail(email, true)` when needed. Password hashing happens only on `.save()`.
- Refresh token hash is single-session: issuing tokens logs out other sessions. Refresh tokens use `config.jwtRefreshSecretKey` and `typ:'refresh'`.
- `config.ts` throws at import if NATS/Redis/R2 vars are missing even though unused.
- `src/modules/order-service/refund/docs/*.md` describe intended design, not current behaviour.
- `dist/` is committed: rebuild before committing if you deploy from it (TODO: confirm deploy process). The `fix/known-issues` commits did not rebuild `dist/`.
