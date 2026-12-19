import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { QueryOptions } from 'src/common/dto/queryOptions.dto';
import { BlocklistType } from '../schemas/blocklist.schema';

export class CreateBlocklistDto {
  @ApiProperty({ enum: BlocklistType })
  @IsEnum(BlocklistType)
  type: BlocklistType;

  @ApiProperty({
    description:
      'PHONE: the phone number (any Bangladesh format). ADDRESS: the full address text (street, city, postal code).',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  value: string;

  @ApiProperty({ description: 'Internal reason (never shown to customers)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

export class BlocklistQueryOptions extends QueryOptions {
  @ApiPropertyOptional({ enum: BlocklistType })
  @IsOptional()
  @IsEnum(BlocklistType)
  type?: BlocklistType;

  @ApiPropertyOptional({ enum: ['true', 'false'] })
  @IsOptional()
  @Transform(({ value }) =>
    value === true ? 'true' : value === false ? 'false' : value,
  )
  isActive?: 'true' | 'false';

  @ApiPropertyOptional({ description: 'Search in value / displayValue' })
  @IsOptional()
  @IsString()
  searchTerm?: string;
}
