import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsInt, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';

export class OrderItemDto {
  @IsString()
  slug!: string; // we order by slug (alias of packageCode)

  @IsInt() @Min(1) @Max(20)
  count: number = 1;

  // For Day-Pass plans only. Provider validates the range against the plan.
  @IsOptional() @IsInt() @Min(1) @Max(365)
  periodNum?: number;
}

export class CreateOrderDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items!: OrderItemDto[];
}
