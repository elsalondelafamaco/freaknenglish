import { Module } from '@nestjs/common'
import { WompiController } from './wompi.controller'
import { WompiService } from './wompi.service'
import { MetaCapiService } from '../meta/meta-capi.service'
import { WompiApi } from './wompi-api'
import { SubscriptionsModule } from '../subscriptions/subscriptions.module'
import { NotificationsModule } from '../notifications/notifications.module'
import { SchedulingModule } from '../scheduling/scheduling.module'
import { ExchangeModule } from '../exchange/exchange.module'
import { DebitoAutomaticoService } from './debito-automatico.service'
import { CobroAutomaticoService } from './cobro-automatico.service'
import { AbonoCupoService } from './abono-cupo.service'
import { DebitoAutomaticoController } from './debito-automatico.controller'

@Module({
  imports: [SubscriptionsModule, NotificationsModule, SchedulingModule, ExchangeModule],
  controllers: [WompiController, DebitoAutomaticoController],
  providers: [WompiService, MetaCapiService, WompiApi, DebitoAutomaticoService, CobroAutomaticoService, AbonoCupoService],
  exports: [AbonoCupoService, WompiService, WompiApi, DebitoAutomaticoService, CobroAutomaticoService],
})
export class WompiModule {}
