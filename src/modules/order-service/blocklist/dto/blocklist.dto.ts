import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsIn,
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
      'PHONE: a Bangladesh mobile number (any format). ADDRESS: the street line (add city / postalCode as separate fields).',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  value: string;

  @ApiPropertyOptional({
    description:
      'ADDRESS only: city. Include it (and postalCode) when the checkout address has them so the key matches; `value` is then the street.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional({ description: 'ADDRESS only: postal code' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  postalCode?: string;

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
  @IsIn(['true', 'false'])
  @Transform(({ value }) =>
    value === true ? 'true' : value === false ? 'false' : value,
  )
  isActive?: 'true' | 'false';

  @ApiPropertyOptional({ description: 'Search in value / displayValue' })
  @IsOptional()
  @IsString()
  searchTerm?: string;
}
