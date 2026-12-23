import { Module } from '@nestjs/common'
import { AdminModule } from '../admin/admin.module'
import { AuthModule } from '../auth/auth.module'
import { ExchangeModule } from '../exchange/exchange.module'
import { PromotionsModule } from '../promotions/promotions.module'
import { SchedulingModule } from '../scheduling/scheduling.module'
import { AdminReservasController, PublicReservasController } from './reservas.controller'
import { ReservasService } from './reservas.service'

@Module({
  imports: [AuthModule, AdminModule, SchedulingModule, PromotionsModule, ExchangeModule],
  controllers: [AdminReservasController, PublicReservasController],
  providers: [ReservasService],
  exports: [ReservasService],
})
export class ReservasModule {}
