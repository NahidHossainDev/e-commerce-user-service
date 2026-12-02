import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import {
  InventoryAdjustEvent,
  InventoryEvents,
} from 'src/common/events/inventory.events';
import { Product, ProductDocument } from '../product/schemas/product.schema';
import {
  AdjustStockDto,
  CreateInventoryDto,
  UpdateInventoryDto,
} from './dto/inventory.dto';
import {
  InventoryTransactionType,
  ProductInventoryHistory,
  ProductInventoryHistoryDocument,
} from './schemas/inventory-history.schema';
import {
  ProductInventory,
  ProductInventoryDocument,
} from './schemas/inventory.schema';

@Injectable()
export class InventoryService {
  constructor(
    @InjectModel(ProductInventory.name)
    private inventoryModel: Model<ProductInventoryDocument>,
    @InjectModel(ProductInventoryHistory.name)
    private historyModel: Model<ProductInventoryHistoryDocument>,
    @InjectModel(Product.name)
    private productModel: Model<ProductDocument>,
  ) {}

  async create(
    createInventoryDto: CreateInventoryDto,
    session: ClientSession | null = null,
  ): Promise<ProductInventoryDocument> {
    const existing = await this.inventoryModel
      .findOne({
        $or: [
          { productId: new Types.ObjectId(createInventoryDto.productId) },
          { sku: createInventoryDto.sku.toLowerCase() },
        ],
      })
      .session(session);

    if (existing) {
      throw new ConflictException('Inventory or SKU already exists');
    }

    const normalizedSku = createInventoryDto.sku.toLowerCase();
    const barcode =
      createInventoryDto.barcode === undefined ||
      createInventoryDto.barcode === null ||
      (typeof createInventoryDto.barcode === 'string' &&
        createInventoryDto.barcode.trim() === '')
        ? undefined
        : createInventoryDto.barcode.trim();

    const inventory = new this.inventoryModel({
      ...createInventoryDto,
      productId: new Types.ObjectId(createInventoryDto.productId),
      sku: normalizedSku,
      barcode,
    });

    const savedInventory = await inventory.save({ session: session as any });

    // Initial History Record
    const history = new this.historyModel({
      productId: savedInventory.productId,
      inventoryId: savedInventory._id,
      sku: savedInventory.sku,
      quantity: savedInventory.stockQuantity,
      quantityBefore: 0,
      quantityAfter: savedInventory.stockQuantity,
      type: InventoryTransactionType.INITIAL,
      reason: 'Initial stock setup',
    });
    await history.save({ session: session as any });

    // Sync with Product Collection
    await this.syncProduct(savedInventory, session);

    return savedInventory;
  }

  async findByProductId(productId: string): Promise<ProductInventoryDocument> {
    const inventory = await this.inventoryModel.findOne({
      productId: new Types.ObjectId(productId),
    });
    if (!inventory) {
      throw new NotFoundException(
        `Inventory for product ${productId} not found`,
      );
    }
    return inventory;
  }

  async adjustStock(
    productId: string,
    adjustStockDto: AdjustStockDto,
    session: ClientSession | null = null,
  ): Promise<ProductInventoryDocument> {
    const { quantity, type, variantSku, referenceId, reason, note } =
      adjustStockDto;

    const inventory = await this.inventoryModel
      .findOne({ productId: new Types.ObjectId(productId) })
      .session(session);
    if (!inventory) {
      throw new NotFoundException(
        `Inventory for product ${productId} not found`,
      );
    }

    let quantityBefore: number;
    let quantityAfter: number;

    if (variantSku) {
      const variantIdx = inventory.variantStock.findIndex(
        (v) => v.variantSku === variantSku,
      );
      if (variantIdx === -1) {
        throw new NotFoundException(
          `Variant SKU ${variantSku} not found in inventory`,
        );
      }

      quantityBefore = inventory.variantStock[variantIdx].stockQuantity;
      quantityAfter = quantityBefore + quantity;

      if (quantityAfter < 0) {
        throw new BadRequestException('Insufficient stock for variant');
      }

      inventory.variantStock[variantIdx].stockQuantity = quantityAfter;
    } else {
      quantityBefore = inventory.stockQuantity;
      quantityAfter = quantityBefore + quantity;

      if (quantityAfter < 0) {
        throw new BadRequestException('Insufficient stock for product');
      }

      inventory.stockQuantity = quantityAfter;
    }

    if (type === InventoryTransactionType.SALE) {
      inventory.totalSold += Math.abs(quantity);
      inventory.lastSoldAt = new Date();
    } else if (type === InventoryTransactionType.RESTOCK) {
      inventory.lastRestockedAt = new Date();
    }

    await inventory.save({ session: session as any });

    // Sync with Product Collection (incl. variants[].stock)
    await this.syncProduct(inventory, session);

    // Log history
    const history = new this.historyModel({
      productId: inventory.productId,
      inventoryId: inventory._id,
      sku: inventory.sku,
      variantSku,
      quantity,
      quantityBefore,
      quantityAfter,
      type,
      referenceId,
      reason,
      note,
    });
    await history.save({ session: session as any });

    return inventory;
  }

  async getHistory(
    productId: string,
  ): Promise<ProductInventoryHistoryDocument[]> {
    return this.historyModel
      .find({ productId: new Types.ObjectId(productId) })
      .sort({ createdAt: -1 });
  }

  async update(
    productId: string,
    updateInventoryDto: UpdateInventoryDto,
  ): Promise<ProductInventoryDocument> {
    const updateData: any = {
      ...updateInventoryDto,
    };

    const updateQuery: any = {};
    const unsetQuery: any = {};

    if (
      updateInventoryDto.barcode === null ||
      (typeof updateInventoryDto.barcode === 'string' &&
        updateInventoryDto.barcode.trim() === '')
    ) {
      delete updateData.barcode;
      unsetQuery.barcode = '';
    } else if (updateInventoryDto.barcode !== undefined) {
      updateData.barcode = updateInventoryDto.barcode.trim();
    }

    if (Object.keys(updateData).length > 0) {
      updateQuery.$set = updateData;
    }
    if (Object.keys(unsetQuery).length > 0) {
      updateQuery.$unset = unsetQuery;
    }

    const inventory = await this.inventoryModel.findOneAndUpdate(
      { productId: new Types.ObjectId(productId) },
      updateQuery,
      { new: true },
    );

    if (!inventory) {
      throw new NotFoundException(
        `Inventory for product ${productId} not found`,
      );
    }

    if (
      updateInventoryDto.stockQuantity !== undefined ||
      updateInventoryDto.variantStock !== undefined
    ) {
      await this.syncProduct(inventory, null);
    }
    return inventory;
  }

  /**
   * Set absolute stock levels (product and/or per-variant SKU), logging each
   * change as an ADJUSTMENT. Unknown variant SKUs are added to the inventory.
   */
  async setStockLevels(
    productId: string,
    levels: { stock?: number; variants?: { sku: string; stock: number }[] },
    reason: string,
    session: ClientSession | null = null,
  ): Promise<ProductInventoryDocument> {
    const inventory = await this.inventoryModel
      .findOne({ productId: new Types.ObjectId(productId) })
      .session(session);
    if (!inventory) {
      throw new NotFoundException(
        `Inventory for product ${productId} not found`,
      );
    }

    const changes: {
      variantSku?: string;
      quantityBefore: number;
      quantityAfter: number;
    }[] = [];

    if (levels.stock !== undefined && levels.stock !== inventory.stockQuantity) {
      changes.push({
        quantityBefore: inventory.stockQuantity,
        quantityAfter: levels.stock,
      });
      inventory.stockQuantity = levels.stock;
    }

    for (const v of levels.variants ?? []) {
      if (!v.sku) continue;
      const entry = inventory.variantStock.find((e) => e.variantSku === v.sku);
      const before = entry?.stockQuantity ?? 0;
      if (entry) {
        entry.stockQuantity = v.stock;
      } else {
        inventory.variantStock.push({
          variantSku: v.sku,
          stockQuantity: v.stock,
        } as any);
      }
      if (before !== v.stock || !entry) {
        changes.push({
          variantSku: v.sku,
          quantityBefore: before,
          quantityAfter: v.stock,
        });
      }
    }

    if (changes.length === 0) return inventory;

    await inventory.save({ session: session as any });
    await this.syncProduct(inventory, session);
    await this.historyModel.insertMany(
      changes.map((c) => ({
        productId: inventory.productId,
        inventoryId: inventory._id,
        sku: inventory.sku,
        variantSku: c.variantSku,
        quantity: c.quantityAfter - c.quantityBefore,
        quantityBefore: c.quantityBefore,
        quantityAfter: c.quantityAfter,
        type: InventoryTransactionType.ADJUSTMENT,
        reason,
      })),
      { session: session as any },
    );
    return inventory;
  }

  /** Mirror inventory quantities onto the product (stock, isInStock, variants[].stock). */
  private async syncProduct(
    inventory: ProductInventoryDocument,
    session: ClientSession | null,
  ): Promise<void> {
    const variantStock = inventory.variantStock ?? [];
    const anyVariantInStock = variantStock.some((v) => v.stockQuantity > 0);

    await this.productModel.updateOne(
      { _id: inventory.productId },
      {
        $set: {
          stock: inventory.stockQuantity,
          isInStock: inventory.stockQuantity > 0 || anyVariantInStock,
          lastStockSyncAt: new Date(),
        },
      },
      { session: session as any },
    );

    for (const v of variantStock) {
      await this.productModel.updateOne(
        { _id: inventory.productId },
        { $set: { 'variants.$[v].stock': v.stockQuantity } },
        { arrayFilters: [{ 'v.sku': v.variantSku }], session: session as any },
      );
    }
  }

  @OnEvent(InventoryEvents.ADJUST_STOCK)
  async handleAdjustStock(payload: InventoryAdjustEvent) {
    return this.adjustStock(
      payload.productId,
      {
        quantity: payload.quantity,
        type: payload.type as any,
        variantSku: payload.variantSku,
        referenceId: payload.referenceId,
        reason: payload.reason,
      },
      payload.session,
    );
  }
}
