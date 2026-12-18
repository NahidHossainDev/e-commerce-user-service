import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { paginateOptions } from 'src/common/constants';
import { escapeRegex, paginationHelpers, pick } from 'src/utils/helpers';
import { getPaginatedData } from 'src/utils/mongodb/getPaginatedData';
import { CreateReviewDto } from './dto/create-review.dto';
import { ReviewQueryOptionsDto } from './dto/review-query-options.dto';
import { UpdateReviewDto } from './dto/update-review.dto';
import {
  reviewFilterableFields,
  reviewSearchableFields,
} from './review.constants';
import { OrderStatus } from 'src/common/interface';
import {
  Order,
  OrderDocument,
} from 'src/modules/order-service/order/schemas/order.schema';
import { Brand, BrandDocument } from '../brand/schemas/brand.schema';
import {
  Product,
  ProductDocument,
} from '../product/schemas/product.schema';
import {
  RatingSummary,
  RatingSummaryDocument,
} from './schemas/rating-summary.schema';
import {
  Review,
  ReviewDocument,
  ReviewStatus,
  VoteType,
} from './schemas/review.schema';

@Injectable()
export class ReviewService {
  constructor(
    @InjectModel(Review.name)
    private readonly reviewModel: Model<ReviewDocument>,
    @InjectModel(RatingSummary.name)
    private readonly ratingSummaryModel: Model<RatingSummaryDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(Brand.name)
    private readonly brandModel: Model<BrandDocument>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
  ) {}

  async create(
    userId: string,
    createReviewDto: CreateReviewDto,
  ): Promise<ReviewDocument> {
    const existingReview = await this.reviewModel.findOne({
      productId: createReviewDto.productId,
      user: userId,
    });

    if (existingReview) {
      throw new ConflictException('You have already reviewed this product');
    }

    const productObjectId = new Types.ObjectId(createReviewDto.productId);
    const isVerifiedPurchase = Boolean(
      await this.orderModel.exists({
        userId: new Types.ObjectId(userId),
        status: OrderStatus.DELIVERED,
        'items.productId': productObjectId,
      }),
    );

    // Reviews wait for moderation; only APPROVED ones are public and rated.
    const review = await this.reviewModel.create({
      productId: createReviewDto.productId,
      title: createReviewDto.title,
      comment: createReviewDto.comment,
      rating: createReviewDto.rating,
      user: userId,
      status: ReviewStatus.PENDING,
      isVerifiedPurchase,
    });

    await this.updateRatingSummary(
      new Types.ObjectId(createReviewDto.productId),
    );

    return review;
  }

  async findAll(query: ReviewQueryOptionsDto) {
    const paginateQueries = pick(
      query,
      paginateOptions as (keyof ReviewQueryOptionsDto)[],
    );
    const filterQuery: any = pick(query, reviewFilterableFields);

    if (filterQuery.searchTerm) {
      filterQuery.$or = reviewSearchableFields.map((field) => ({
        [field]: { $regex: escapeRegex(filterQuery.searchTerm), $options: 'i' },
      }));
      delete filterQuery.searchTerm;
    }

    const pagination = paginationHelpers.calculatePagination(paginateQueries);

    return await getPaginatedData<ReviewDocument>({
      model: this.reviewModel,
      paginationQuery: pagination,
      filterQuery,
    });
  }

  async findOne(id: string): Promise<ReviewDocument> {
    const review = await this.reviewModel.findById(id).exec();
    if (!review) {
      throw new NotFoundException(`Review with ID ${id} not found`);
    }
    return review;
  }

  async update(
    id: string,
    updateReviewDto: UpdateReviewDto,
    adminId?: string,
  ): Promise<ReviewDocument> {
    const updateData: any = { ...updateReviewDto };

    if (updateReviewDto.adminResponse && adminId) {
      updateData.adminResponse = {
        message: updateReviewDto.adminResponse,
        respondedBy: adminId,
        respondedAt: new Date(),
      };
    }

    const updatedReview = await this.reviewModel
      .findByIdAndUpdate(id, updateData, { new: true })
      .exec();

    if (!updatedReview) {
      throw new NotFoundException(`Review with ID ${id} not found`);
    }

    // If rating changed or status changed to/from APPROVED, update summary
    // Since CreateReviewDto rating is immutable in this simple implementation,
    // we only need to worry if status changes affects inclusion.
    await this.updateRatingSummary(updatedReview.productId);

    return updatedReview;
  }

  async remove(id: string): Promise<ReviewDocument> {
    const deletedReview = await this.reviewModel.findByIdAndDelete(id).exec();

    if (!deletedReview) {
      throw new NotFoundException(`Review with ID ${id} not found`);
    }

    await this.updateRatingSummary(deletedReview.productId);

    return deletedReview;
  }

  async vote(
    id: string,
    userId: string,
    voteType: VoteType,
  ): Promise<ReviewDocument> {
    const review = await this.reviewModel.findById(id);
    if (!review) {
      throw new NotFoundException(`Review with ID ${id} not found`);
    }

    const existingVoteIndex = review.votedBy.findIndex(
      (v) => v.user.toString() === userId,
    );

    if (existingVoteIndex !== -1) {
      const existingVote = review.votedBy[existingVoteIndex];
      if (existingVote.voteType === voteType) {
        // Remove vote if same type (toggle off)
        review.votedBy.splice(existingVoteIndex, 1);
        if (voteType === VoteType.HELPFUL) review.helpfulVotes--;
        else review.unhelpfulVotes--;
      } else {
        // Change vote type
        existingVote.voteType = voteType;
        if (voteType === VoteType.HELPFUL) {
          review.helpfulVotes++;
          review.unhelpfulVotes--;
        } else {
          review.unhelpfulVotes++;
          review.helpfulVotes--;
        }
      }
    } else {
      // Add new vote
      review.votedBy.push({ user: new Types.ObjectId(userId), voteType });
      if (voteType === VoteType.HELPFUL) review.helpfulVotes++;
      else review.unhelpfulVotes++;
    }

    return review.save();
  }

  async getRatingSummary(productId: string): Promise<RatingSummaryDocument> {
    const summary = await this.ratingSummaryModel.findOne({ productId }).exec();
    if (!summary) {
      throw new NotFoundException(
        `Rating summary for product ${productId} not found`,
      );
    }
    return summary;
  }

  private async updateRatingSummary(productId: Types.ObjectId): Promise<void> {
    const stats = await this.reviewModel.aggregate([
      { $match: { productId, status: ReviewStatus.APPROVED } },
      {
        $group: {
          _id: '$productId',
          totalReviews: { $sum: 1 },
          averageRating: { $avg: '$rating' },
          totalRatings: { $sum: '$rating' },
          five: { $sum: { $cond: [{ $eq: ['$rating', 5] }, 1, 0] } },
          four: { $sum: { $cond: [{ $eq: ['$rating', 4] }, 1, 0] } },
          three: { $sum: { $cond: [{ $eq: ['$rating', 3] }, 1, 0] } },
          two: { $sum: { $cond: [{ $eq: ['$rating', 2] }, 1, 0] } },
          one: { $sum: { $cond: [{ $eq: ['$rating', 1] }, 1, 0] } },
        },
      },
    ]);

    if (stats.length === 0) {
      await this.ratingSummaryModel.findOneAndUpdate(
        { productId },
        {
          totalReviews: 0,
          totalRatings: 0,
          averageRating: 0,
          ratingDistribution: { five: 0, four: 0, three: 0, two: 0, one: 0 },
        },
        { upsert: true },
      );
      await this.syncProductRating(productId, 0, 0);
      return;
    }

    const {
      totalReviews,
      averageRating,
      totalRatings,
      five,
      four,
      three,
      two,
      one,
    } = stats[0];

    await this.ratingSummaryModel.findOneAndUpdate(
      { productId },
      {
        totalReviews,
        totalRatings,
        averageRating: Math.round(averageRating * 10) / 10, // Round to 1 decimal
        ratingDistribution: { five, four, three, two, one },
      },
      { upsert: true },
    );

    await this.syncProductRating(
      productId,
      Math.round(averageRating * 10) / 10,
      totalReviews,
    );
  }

  /**
   * Copies the summary onto the product (used for rating sort/filters) and
   * recomputes its brand's review-weighted average.
   */
  private async syncProductRating(
    productId: Types.ObjectId,
    averageRating: number,
    reviewCount: number,
  ): Promise<void> {
    const product = await this.productModel.findByIdAndUpdate(
      productId,
      { averageRating, reviewCount },
      { new: true, projection: { brandId: 1 } },
    );
    if (!product?.brandId) return;

    const brandId = String(product.brandId);
    const [stats] = await this.productModel.aggregate<{
      weighted: number;
      reviews: number;
    }>([
      {
        $match: {
          // brandId may be stored as a string or an ObjectId.
          brandId: { $in: [brandId, new Types.ObjectId(brandId)] },
          isDeleted: { $ne: true },
          reviewCount: { $gt: 0 },
        },
      },
      {
        $group: {
          _id: null,
          weighted: { $sum: { $multiply: ['$averageRating', '$reviewCount'] } },
          reviews: { $sum: '$reviewCount' },
        },
      },
    ]);
    const brandAverage = stats?.reviews
      ? Math.round((stats.weighted / stats.reviews) * 10) / 10
      : 0;
    await this.brandModel.updateOne(
      { _id: brandId },
      { averageRating: brandAverage },
    );
  }
}
