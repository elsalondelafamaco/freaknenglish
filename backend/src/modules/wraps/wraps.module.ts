import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { AdminWrapsController, PublicWrapsController } from './wraps.controller'
import { WrapsService } from './wraps.service'

@Module({
  imports: [AuthModule],
  controllers: [AdminWrapsController, PublicWrapsController],
  providers: [WrapsService],
})
export class WrapsModule {}
