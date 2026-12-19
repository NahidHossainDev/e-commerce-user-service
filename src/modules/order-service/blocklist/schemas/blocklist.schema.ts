import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type BlocklistDocument = HydratedDocument<Blocklist>;

export enum BlocklistType {
  PHONE = 'PHONE',
  ADDRESS = 'ADDRESS',
}

@Schema({ timestamps: true, collection: 'blocklists' })
export class Blocklist {
  _id: Types.ObjectId;

  @Prop({ required: true, enum: BlocklistType })
  type: BlocklistType;

  /** Normalised key (see blocklist.normalize.ts). */
  @Prop({ required: true, trim: true })
  value: string;

  @Prop({ required: true, trim: true })
  displayValue: string;

  @Prop({ required: true, trim: true })
  reason: string;

  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  @Prop({ type: Types.ObjectId, ref: 'User' })
  createdBy: Types.ObjectId;
}

export const BlocklistSchema = SchemaFactory.createForClass(Blocklist);
BlocklistSchema.index({ type: 1, value: 1 }, { unique: true });
