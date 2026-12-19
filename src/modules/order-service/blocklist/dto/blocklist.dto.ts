import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { QueryOptions } from 'src/common/dto/queryOptions.dto';
import { BlocklistType } from '../schemas/blocklist.schema';

export class CreateBlocklistDto {
  @ApiProperty({ enum: BlocklistType })
  @IsEnum(BlocklistType)
  type: BlocklistType;

  @ApiProperty({
    description:
      'PHONE: a Bangladesh mobile number (any format). ADDRESS: the street line (city and postalCode are also required).',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  value: string;

  @ApiPropertyOptional({
    description:
      'Required when type=ADDRESS (checkout addresses always have a city, so the key only matches with it).',
  })
  @ValidateIf((o: CreateBlocklistDto) => o.type === BlocklistType.ADDRESS)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional({
    description: 'Required when type=ADDRESS (same reason as city).',
  })
  @ValidateIf((o: CreateBlocklistDto) => o.type === BlocklistType.ADDRESS)
  @IsString()
  @IsNotEmpty()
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
