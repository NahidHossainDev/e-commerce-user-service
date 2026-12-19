import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from 'src/modules/user-service/user/user.schema';
import { BlocklistService } from './blocklist.service';
import { AdminBlocklistController } from './controller';
import { Blocklist, BlocklistSchema } from './schemas/blocklist.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Blocklist.name, schema: BlocklistSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [AdminBlocklistController],
  providers: [BlocklistService],
  exports: [BlocklistService],
})
export class BlocklistModule {}
