import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, FilterQuery, Model, Types } from 'mongoose';
import { DEFAULT_CURRENCY, paginateOptions } from '../../../common/constants';
import {
  ImageAttachedEvent,
  ImageDetachedEvent,
  MediaEvent,
} from '../../../common/events/media.events';
import { escapeRegex, paginationHelpers, pick } from '../../../utils/helpers';
import { extractMediaIdFromUrl } from '../../../utils/helpers/media-helper';
import { getPaginatedData } from '../../../utils/mongodb/getPaginatedData';
import { generateSKU, generateSlug } from '../../../utils/product-helper';
import { BrandService } from '../brand/brand.service';
import { Brand, BrandDocument } from '../brand/schemas/brand.schema';
import { CategoryService } from '../category/category.service';
import {
  Category,
  CategoryDocument,
} from '../category/schemas/category.schema';
import { InventoryService } from '../inventory/inventory.service';
import { InventoryTransactionType } from '../inventory/schemas/inventory-history.schema';

import { ProductQueryDto } from './dto/product-query-options.dto';
import { CreateProductDto, UpdateProductDto } from './dto/product.dto';
import {
  PRODUCT_FILTER_FIELDS,
  PRODUCT_SORT_OPTIONS,
} from './product.constants';
import {
  Product,
  ProductDocument,
  ProductStatus,
} from './schemas/product.schema';

/** Statuses a public (storefront) request is allowed to see. */
const PUBLIC_PRODUCT_STATUSES: ProductStatus[] = [
  ProductStatus.ACTIVE,
  ProductStatus.OUT_OF_STOCK,
  ProductStatus.COMING_SOON,
];

@Injectable()
export class ProductService implements OnModuleInit {
  private readonly logger = new Logger(ProductService.name);

  constructor(
    @InjectModel(Product.name)
    private productModel: Model<ProductDocument>,
    @InjectModel(Category.name)
    private readonly categoryModel: Model<CategoryDocument>,
    @InjectModel(Brand.name)
    private readonly brandModel: Model<BrandDocument>,
    private readonly inventoryService: InventoryService,
    private readonly categoryService: CategoryService,
    private readonly brandService: BrandService,
    private readonly eventEmitter: EventEmitter2,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  /**
   * One-time data migration: products used to store the "new arrival" flag as
   * `isNew`, which clashes with Mongoose's Document#isNew. Copies it to
   * `isNewArrival` and drops the old field; a no-op once migrated.
   */
  async onModuleInit(): Promise<void> {
    try {
      const { modifiedCount } = await this.productModel.collection.updateMany(
        { isNew: { $exists: true } },
        [
          { $set: { isNewArrival: { $ifNull: ['$isNewArrival', '$isNew'] } } },
          { $unset: 'isNew' },
        ],
      );
      if (modifiedCount) {
        this.logger.log(`Migrated isNew → isNewArrival on ${modifiedCount} products`);
      }
    } catch (err) {
      this.logger.warn(
        `isNew → isNewArrival migration failed: ${(err as Error).message}`,
      );
    }

    // Older databases hold a title-only text index (from a since-removed
    // `text: true` on title). MongoDB allows one text index per collection, so
    // drop it and build the declared title/keywords/tags one.
    try {
      const indexes = await this.productModel.collection.indexes();
      if (indexes.some((i) => i.name === 'title_text')) {
        await this.productModel.collection.dropIndex('title_text');
        await this.productModel.createIndexes();
        this.logger.log('Replaced the title_text index with the products text index');
      }
    } catch (err) {
      this.logger.warn(`Text index migration failed: ${(err as Error).message}`);
    }
  }

  async create(createProductDto: CreateProductDto): Promise<ProductDocument> {
    const session = await this.connection.startSession();
    session.startTransaction();

    try {
      const slug = generateSlug(createProductDto.title);
      const existing = await this.productModel
        .findOne({ slug })
        .session(session);
      if (existing) {
        throw new ConflictException('Product with this title already exists');
      }

      // Fetch category and brand names for SKU generation
      const category = await this.categoryService.findOne(
        createProductDto.categoryId,
      );
      const brand = createProductDto.brandId
        ? await this.brandService.findOne(createProductDto.brandId)
        : null;

      const sku =
        createProductDto.sku ||
        generateSKU(brand?.name || 'GEN', category.name);

      const barcode =
        createProductDto.barcode === undefined ||
        createProductDto.barcode === null ||
        (typeof createProductDto.barcode === 'string' &&
          createProductDto.barcode.trim() === '')
          ? undefined
          : createProductDto.barcode.trim();

      const cleanMedia = (createProductDto.media || []).filter(
        (m) => m && typeof m.url === 'string' && m.url.trim() !== '',
      );

      const normalizedPrice = this.normalizePrice(createProductDto.price);

      // Give every variant a SKU up front so the product and its inventory
      // record use the same variant key.
      const variants = (createProductDto.variants || []).map((v, i) => ({
        ...v,
        sku: v.sku || this.defaultVariantSku(sku, v.name, i),
        stock: v.stock ?? 0,
      }));

      const product = new this.productModel({
        ...createProductDto,
        variants,
        price: normalizedPrice,
        media: cleanMedia,
        slug,
        sku,
        barcode,
        stock: createProductDto.stock || 0,
        isInStock: (createProductDto.stock || 0) > 0,
      });

      const savedProduct = await product.save({ session });

      await this.inventoryService.create(
        {
          productId: (savedProduct._id as Types.ObjectId).toString(),
          sku: savedProduct.sku,
          stockQuantity: createProductDto.stock || 0,
          lowStockThreshold: 5,
          variantStock: variants.map((v) => ({
            variantSku: v.sku,
            stockQuantity: v.stock,
          })),
        },
        session,
      );
      await session.commitTransaction();

      this.emitMediaEvents(savedProduct, 'attach');
      await this.refreshCatalogCounts([savedProduct]);

      return savedProduct;
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      await session.endSession();
    }
  }

  async findAllPublic(queryDto: ProductQueryDto) {
    const paginateQueries = pick(
      queryDto,
      paginateOptions as unknown as (keyof ProductQueryDto)[],
    );
    const filterQuery = this.buildProductFilter(queryDto, true);

    const pagination = paginationHelpers.calculatePagination(
      paginateQueries as any,
    );
    // Public safety cap: Maximum 30 products per page
    if (pagination.limit > 30) {
      pagination.limit = 30;
      pagination.skip = (pagination.page - 1) * pagination.limit;
    }
    this.applySorting(pagination);

    const result = await getPaginatedData<ProductDocument>({
      model: this.productModel,
      paginationQuery: pagination,
      filterQuery,
      populate: ['categoryId', 'brandId', 'subCategoryIds'],
    });

    result.data = result.data.map((item: any) => {
      const obj = item.toObject ? item.toObject() : { ...item };
      delete obj.vendorId;
      delete obj.isDeleted;
      delete obj.deletedAt;
      delete obj.lastStockSyncAt;

      if (obj.categoryId && !obj.category) {
        obj.category = obj.categoryId;
      }
      if (obj.brandId && !obj.brand) {
        obj.brand = obj.brandId;
      }
      if (obj.subCategoryIds && !obj.subCategories) {
        obj.subCategories = obj.subCategoryIds;
      }
      return obj;
    });

    return result;
  }

  async findAllAdmin(queryDto: ProductQueryDto) {
    const paginateQueries = pick(
      queryDto,
      paginateOptions as unknown as (keyof ProductQueryDto)[],
    );
    const filterQuery = this.buildProductFilter(queryDto, false);

    const pagination = paginationHelpers.calculatePagination(
      paginateQueries as any,
    );
    this.applySorting(pagination);

    return await getPaginatedData<ProductDocument>({
      model: this.productModel,
      paginationQuery: pagination,
      filterQuery,
      populate: [
        { path: 'categoryId', select: 'name' },
        { path: 'brandId', select: 'name logo' },
        { path: 'subCategoryIds', select: 'name' },
      ],
    });
  }

  async findOnePublic(idOrSlug: string): Promise<ProductDocument> {
    const query = Types.ObjectId.isValid(idOrSlug)
      ? { _id: new Types.ObjectId(idOrSlug) }
      : { slug: idOrSlug };

    const product = await this.productModel
      .findOne({
        ...query,
        isDeleted: false,
        status: ProductStatus.ACTIVE,
      })
      .select('-vendorId -isDeleted -deletedAt -lastStockSyncAt -__v')
      .populate(['categoryId', 'brandId', 'subCategoryIds']);

    if (!product) {
      throw new NotFoundException('Product not found');
    }
    // Fire-and-forget: a failed counter update must not fail the read.
    void this.productModel
      .updateOne({ _id: product._id }, { $inc: { viewCount: 1 } })
      .exec()
      .catch(() => undefined);
    return product;
  }

  async findOneAdmin(id: string): Promise<ProductDocument> {
    const product = await this.productModel
      .findOne({
        _id: new Types.ObjectId(id),
      })
      .populate(['categoryId', 'brandId', 'subCategoryIds']);
    if (!product) {
      throw new NotFoundException('Product not found');
    }
    return product;
  }

  async update(
    id: string,
    updateProductDto: UpdateProductDto,
  ): Promise<ProductDocument> {
    const oldProduct = await this.findOneAdmin(id);
    const updateData: any = {
      ...updateProductDto,
    };

    if (updateProductDto.media) {
      updateData.media = updateProductDto.media.filter(
        (m) => m && typeof m.url === 'string' && m.url.trim() !== '',
      );
    }

    if (updateProductDto.title) {
      const slug = generateSlug(updateProductDto.title);
      if (slug !== oldProduct.slug) {
        // Same rule as create: titles (and so slugs) are unique.
        const taken = await this.productModel.exists({
          slug,
          _id: { $ne: oldProduct._id },
        });
        if (taken) {
          throw new ConflictException('Product with this title already exists');
        }
      }
      updateData.slug = slug;
    }

    // Stock lives in the inventory record; it is applied below through
    // InventoryService, which writes history and syncs it back to the product.
    delete updateData.stock;
    delete updateData.isInStock;
    if (updateProductDto.variants) {
      updateData.variants = updateProductDto.variants.map((v, i) => {
        const existing = (oldProduct.variants || []).find(
          (o) => o.sku && o.sku === v.sku,
        );
        return {
          ...v,
          sku: v.sku || this.defaultVariantSku(oldProduct.sku, v.name, i),
          stock: v.stock ?? existing?.stock ?? 0,
        };
      });
    }

    if (updateProductDto.price) {
      const existingPrice = oldProduct.price
        ? typeof (oldProduct.price as any).toObject === 'function'
          ? (oldProduct.price as any).toObject()
          : oldProduct.price
        : {};
      updateData.price = this.normalizePrice({
        ...existingPrice,
        ...updateProductDto.price,
      });
    }

    const updateQuery: any = {};
    const unsetQuery: any = {};

    if (
      updateProductDto.barcode === null ||
      (typeof updateProductDto.barcode === 'string' &&
        updateProductDto.barcode.trim() === '')
    ) {
      delete updateData.barcode;
      unsetQuery.barcode = '';
    } else if (updateProductDto.barcode !== undefined) {
      updateData.barcode = updateProductDto.barcode.trim();
    }

    if (Object.keys(updateData).length > 0) {
      updateQuery.$set = updateData;
    }
    if (Object.keys(unsetQuery).length > 0) {
      updateQuery.$unset = unsetQuery;
    }

    const product = await this.productModel.findOneAndUpdate(
      { _id: new Types.ObjectId(id) },
      updateQuery,
      { new: true },
    );

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    if (updateProductDto.stock !== undefined || updateData.variants) {
      await this.inventoryService.setStockLevels(
        id,
        {
          stock: updateProductDto.stock,
          variants: (updateData.variants as { sku: string; stock: number }[])
            ?.map((v) => ({ sku: v.sku, stock: v.stock })),
        },
        'Stock edited on product',
      );
      const synced = await this.productModel.findById(id);
      if (synced) Object.assign(product, synced.toObject());
    }

    if (
      updateProductDto.thumbnail &&
      updateProductDto.thumbnail !== oldProduct.thumbnail
    ) {
      this.emitMediaEvents(oldProduct, 'detach', true);
      this.emitMediaEvents(product, 'attach', true);
    }

    if (updateProductDto.media) {
      const oldMediaUrls = new Set((oldProduct.media || []).map((m) => m.url));
      const newMediaUrls = new Set((product.media || []).map((m) => m.url));

      (oldProduct.media || []).forEach((m) => {
        if (!newMediaUrls.has(m.url)) {
          const mediaId = extractMediaIdFromUrl(m.url);
          if (mediaId) {
            this.eventEmitter.emit(
              MediaEvent.IMAGE_DETACHED,
              new ImageDetachedEvent(mediaId),
            );
          }
        }
      });

      (product.media || []).forEach((m) => {
        if (!oldMediaUrls.has(m.url)) {
          const mediaId = extractMediaIdFromUrl(m.url);
          if (mediaId) {
            this.eventEmitter.emit(
              MediaEvent.IMAGE_ATTACHED,
              new ImageAttachedEvent(
                mediaId,
                (product._id as Types.ObjectId).toString(),
                'product',
              ),
            );
          }
        }
      });
    }

    await this.refreshCatalogCounts([oldProduct, product]);

    return product;
  }

  async remove(id: string): Promise<void> {
    const before = await this.productModel.findById(id).lean();
    const result = await this.productModel.updateOne(
      { _id: new Types.ObjectId(id) },
      {
        $set: {
          isDeleted: true,
          deletedAt: new Date(),
          status: ProductStatus.ARCHIVED,
        },
      },
    );

    if (result.matchedCount === 0) {
      throw new NotFoundException('Product not found');
    }
    if (before) await this.refreshCatalogCounts([before]);
  }

  async hardDelete(id: string): Promise<void> {
    const product = await this.findOneAdmin(id);
    const result = await this.productModel.deleteOne({
      _id: new Types.ObjectId(id),
    });

    if (result.deletedCount === 0) {
      throw new NotFoundException('Product not found');
    }

    this.emitMediaEvents(product, 'detach');
    await this.refreshCatalogCounts([product]);
  }

  async updateStatus(
    id: string,
    status: ProductStatus,
  ): Promise<ProductDocument> {
    const product = await this.productModel.findOneAndUpdate(
      { _id: new Types.ObjectId(id) },
      { $set: { status } },
      { new: true },
    );
    if (!product) throw new NotFoundException('Product not found');
    await this.refreshCatalogCounts([product]);
    return product;
  }

  async restore(id: string): Promise<ProductDocument> {
    const product = await this.productModel.findOneAndUpdate(
      { _id: new Types.ObjectId(id), isDeleted: true },
      {
        $set: {
          isDeleted: false,
          deletedAt: null,
          status: ProductStatus.DRAFT,
        },
      },
      { new: true },
    );

    if (!product) {
      throw new NotFoundException('Product not found or not deleted');
    }
    await this.refreshCatalogCounts([product]);
    return product;
  }

  /** `<PRODUCTSKU>-<NAM>-<n>`: position keeps same-prefix names unique. */
  private defaultVariantSku(productSku: string, name: string, index: number) {
    return `${productSku}-${name.substring(0, 3).toUpperCase()}-${index + 1}`;
  }

  async bulkUpdateStatus(ids: string[], status: ProductStatus): Promise<any> {
    const filter = { _id: { $in: ids.map((id) => new Types.ObjectId(id)) } };
    const result = await this.productModel.updateMany(filter, {
      $set: { status },
    });
    await this.refreshCatalogCounts(await this.productModel.find(filter).lean());
    return result;
  }

  /** Called when an order is delivered for the first time. */
  async incrementSales(
    items: { productId: string; quantity: number }[],
  ): Promise<void> {
    const ops = items
      .filter((i) => Types.ObjectId.isValid(i.productId) && i.quantity > 0)
      .map((i) => ({
        updateOne: {
          filter: { _id: new Types.ObjectId(i.productId) },
          update: { $inc: { salesCount: i.quantity } },
        },
      }));
    if (ops.length) await this.productModel.bulkWrite(ops);
  }

  /**
   * Recounts `productCount` (ACTIVE, not deleted) for the categories and
   * brands the given products belong to. Pass the product before and after a
   * change so a moved product updates both sides.
   */
  private async refreshCatalogCounts(
    products: Array<{
      categoryId?: unknown;
      subCategoryIds?: unknown[];
      brandId?: unknown;
    } | null>,
  ): Promise<void> {
    const idOf = (ref: any): string | null => {
      const raw = ref?._id ?? ref;
      return raw && Types.ObjectId.isValid(String(raw)) ? String(raw) : null;
    };
    const categoryIds = new Set<string>();
    const brandIds = new Set<string>();
    for (const p of products) {
      if (!p) continue;
      const cat = idOf(p.categoryId);
      if (cat) categoryIds.add(cat);
      for (const sub of p.subCategoryIds ?? []) {
        const id = idOf(sub);
        if (id) categoryIds.add(id);
      }
      const brand = idOf(p.brandId);
      if (brand) brandIds.add(brand);
    }

    // Product refs may be stored as strings or ObjectIds: match both.
    const both = (id: string) => [id, new Types.ObjectId(id)];
    const live = { isDeleted: { $ne: true }, status: ProductStatus.ACTIVE };

    for (const id of categoryIds) {
      const productCount = await this.productModel.countDocuments({
        ...live,
        $or: [
          { categoryId: { $in: both(id) } },
          { subCategoryIds: { $in: both(id) } },
        ],
      });
      await this.categoryModel.updateOne({ _id: id }, { productCount });
    }
    for (const id of brandIds) {
      const productCount = await this.productModel.countDocuments({
        ...live,
        brandId: { $in: both(id) },
      });
      await this.brandModel.updateOne({ _id: id }, { productCount });
    }
  }

  async updateStock(productId: string, quantityChange: number): Promise<void> {
    await this.inventoryService.adjustStock(productId, {
      quantity: quantityChange,
      type:
        quantityChange > 0
          ? InventoryTransactionType.RESTOCK
          : InventoryTransactionType.SALE,
      reason: 'Manual adjustment via Product Service',
    });
  }

  async findByIds(ids: string[]): Promise<ProductDocument[]> {
    if (!ids || ids.length === 0) {
      return [];
    }
    // Safety cap: Maximum 30 IDs per request for public lookup
    const safeIds = ids.slice(0, 30);
    const objectIds = safeIds
      .filter((id) => Types.ObjectId.isValid(id))
      .map((id) => new Types.ObjectId(id));

    const products = await this.productModel
      .find({
        _id: { $in: objectIds },
        isDeleted: false,
        status: { $in: PUBLIC_PRODUCT_STATUSES },
      })
      .select('-vendorId -isDeleted -deletedAt -lastStockSyncAt -__v')
      .populate(['categoryId', 'brandId', 'subCategoryIds'])
      .exec();

    const productMap = new Map(
      products.map((product) => [
        (product._id as Types.ObjectId).toString(),
        product,
      ]),
    );
    const result: ProductDocument[] = [];
    for (const id of safeIds) {
      const found = productMap.get(id);
      if (found) {
        result.push(found);
      }
    }
    return result;
  }

  // --- Private Helpers ---

  private buildProductFilter(
    query: ProductQueryDto,
    isPublic = true,
  ): FilterQuery<ProductDocument> {
    const filter: FilterQuery<ProductDocument> = {};

    if (isPublic) {
      filter.isDeleted = false;
      // Customers may narrow to another storefront-visible status, never to
      // DRAFT/INACTIVE/ARCHIVED/BLOCKED etc.
      filter.status =
        query.status &&
        PUBLIC_PRODUCT_STATUSES.includes(query.status as ProductStatus)
          ? (query.status as ProductStatus)
          : ProductStatus.ACTIVE;
    } else {
      if (query.status) {
        filter.status = query.status as ProductStatus;
      }
    }

    if (query.vendorId && Types.ObjectId.isValid(query.vendorId)) {
      filter.vendorId = new Types.ObjectId(query.vendorId);
    }

    const normalizeToArray = (val: any): string[] => {
      if (!val) return [];
      if (Array.isArray(val)) {
        return val
          .flatMap((v) => (typeof v === 'string' ? v.split(',') : [v]))
          .map((s) => String(s).trim())
          .filter(Boolean);
      }
      if (typeof val === 'string') {
        return val
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
      return [String(val)];
    };

    // 1. Brand Filter (brandId / brand) - supports single, comma-separated, or array of IDs
    const brandRaw = query.brandId || query.brand;
    const brandVals = normalizeToArray(brandRaw);
    if (brandVals.length > 0) {
      const objectIds = brandVals
        .filter((id) => Types.ObjectId.isValid(id))
        .map((id) => new Types.ObjectId(id));
      const matchValues = [...brandVals, ...objectIds];

      filter.$and = filter.$and || [];
      filter.$and.push({
        $or: [
          { 'brand.id': { $in: matchValues } },
          { 'brand._id': { $in: matchValues } },
          { brand: { $in: matchValues } },
          { brandId: { $in: matchValues } },
        ],
      });
    }

    // 2. Category Filter (categoryId / category) - supports single, comma-separated, or array of IDs
    const catRaw = query.categoryId || query.category;
    const catVals = normalizeToArray(catRaw);
    if (catVals.length > 0) {
      const objectIds = catVals
        .filter((id) => Types.ObjectId.isValid(id))
        .map((id) => new Types.ObjectId(id));
      const matchValues = [...catVals, ...objectIds];

      filter.$and = filter.$and || [];
      filter.$and.push({
        $or: [
          { 'category.id': { $in: matchValues } },
          { 'category._id': { $in: matchValues } },
          { category: { $in: matchValues } },
          { categoryId: { $in: matchValues } },
          { 'subCategories.id': { $in: matchValues } },
          { 'subCategories._id': { $in: matchValues } },
          { subCategoryIds: { $in: matchValues } },
        ],
      });
    }

    // 3. Search Filter (searchTerm)
    if (query.searchTerm && query.searchTerm.trim()) {
      const term = query.searchTerm.trim();
      const regex = new RegExp(escapeRegex(term), 'i');
      const searchConditions: any[] = [
        { title: { $regex: regex } },
        { description: { $regex: regex } },
        { tags: { $in: [regex] } },
        { keywords: { $in: [regex] } },
      ];
      if (Types.ObjectId.isValid(term)) {
        searchConditions.push({ _id: new Types.ObjectId(term) });
      }
      filter.$and = filter.$and || [];
      filter.$and.push({ $or: searchConditions });
    }

    // 4. Price Range Filter (minPrice, maxPrice)
    if (query.minPrice !== undefined || query.maxPrice !== undefined) {
      const priceCond: Record<string, number> = {};
      if (query.minPrice !== undefined && !isNaN(Number(query.minPrice))) {
        priceCond.$gte = Number(query.minPrice);
      }
      if (query.maxPrice !== undefined && !isNaN(Number(query.maxPrice))) {
        priceCond.$lte = Number(query.maxPrice);
      }

      if (Object.keys(priceCond).length > 0) {
        filter.$and = filter.$and || [];
        filter.$and.push({
          $or: [
            { 'price.discountPrice': priceCond },
            { 'price.basePrice': priceCond },
          ],
        });
      }
    }

    // 5. Boolean Flags
    if (typeof query.isOnOffer === 'boolean') filter.isOnOffer = query.isOnOffer;
    if (typeof query.isBestSeller === 'boolean') filter.isBestSeller = query.isBestSeller;
    if (typeof query.isFeatured === 'boolean') filter.isFeatured = query.isFeatured;
    // `isNew` is the pre-rename query name, still accepted for old links.
    const isNewArrival =
      typeof query.isNewArrival === 'boolean' ? query.isNewArrival : query.isNew;
    if (typeof isNewArrival === 'boolean') filter.isNewArrival = isNewArrival;
    if (typeof query.isPerishable === 'boolean') filter.isPerishable = query.isPerishable;

    return filter;
  }

  private applySorting(pagination: any) {
    if (pagination.sortBy && (PRODUCT_SORT_OPTIONS as any)[pagination.sortBy]) {
      const sortOption = (PRODUCT_SORT_OPTIONS as any)[pagination.sortBy];
      const field = Object.keys(sortOption)[0];
      pagination.sortBy = field;
      pagination.sortOrder = sortOption[field];
    } else if (pagination.sortBy === 'price') {
      pagination.sortBy = 'price.basePrice';
    }
  }

  private normalizePrice(price: any): any {
    if (!price) {
      throw new BadRequestException('Product price is required');
    }

    const basePrice = Number(price.basePrice);
    if (isNaN(basePrice) || basePrice < 0) {
      throw new BadRequestException('Base price must be a valid non-negative number');
    }

    let discountPrice =
      price.discountPrice !== undefined &&
      price.discountPrice !== null &&
      price.discountPrice !== ''
        ? Number(price.discountPrice)
        : undefined;

    let discountRate =
      price.discountRate !== undefined &&
      price.discountRate !== null &&
      price.discountRate !== ''
        ? Number(price.discountRate)
        : undefined;

    if (discountPrice !== undefined) {
      if (isNaN(discountPrice) || discountPrice < 0) {
        throw new BadRequestException('Discount price cannot be negative');
      }
      if (discountPrice > basePrice) {
        throw new BadRequestException('Discount price cannot exceed base price');
      }
      if (discountPrice === basePrice) {
        discountPrice = undefined;
        discountRate = 0;
      } else {
        discountRate =
          basePrice > 0
            ? Math.round(((basePrice - discountPrice) / basePrice) * 100)
            : 0;
      }
    } else if (discountRate !== undefined && discountRate > 0) {
      if (isNaN(discountRate) || discountRate < 0 || discountRate > 100) {
        throw new BadRequestException('Discount rate must be between 0 and 100');
      }
      discountPrice = Math.round(basePrice * (1 - discountRate / 100) * 100) / 100;
    } else {
      discountPrice = undefined;
      discountRate = 0;
    }

    return {
      ...price,
      basePrice,
      discountPrice,
      discountRate: discountRate ?? 0,
      currency: price.currency || DEFAULT_CURRENCY,
    };
  }

  private emitMediaEvents(
    product: ProductDocument,
    type: 'attach' | 'detach',
    thumbnailOnly = false,
  ) {
    const productId = (product._id as Types.ObjectId).toString();
    const thumbnailId = extractMediaIdFromUrl(product.thumbnail);

    if (thumbnailId) {
      this.eventEmitter.emit(
        type === 'attach'
          ? MediaEvent.IMAGE_ATTACHED
          : MediaEvent.IMAGE_DETACHED,
        type === 'attach'
          ? new ImageAttachedEvent(thumbnailId, productId, 'product')
          : new ImageDetachedEvent(thumbnailId),
      );
    }

    if (!thumbnailOnly && product.media && product.media.length > 0) {
      product.media.forEach((m) => {
        const mediaId = extractMediaIdFromUrl(m.url);
        if (mediaId) {
          this.eventEmitter.emit(
            type === 'attach'
              ? MediaEvent.IMAGE_ATTACHED
              : MediaEvent.IMAGE_DETACHED,
            type === 'attach'
              ? new ImageAttachedEvent(mediaId, productId, 'product')
              : new ImageDetachedEvent(mediaId),
          );
        }
      });
    }
  }
}
