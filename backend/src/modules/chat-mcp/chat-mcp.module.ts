import { Module } from '@nestjs/common'
import { ExchangeModule } from '../exchange/exchange.module'
import { PromotionsModule } from '../promotions/promotions.module'
import { SchedulingModule } from '../scheduling/scheduling.module'
import { ChatMcpController } from './chat-mcp.controller'
import { ChatMcpTools } from './chat-mcp.tools'

@Module({
  imports: [ExchangeModule, PromotionsModule, SchedulingModule],
  controllers: [ChatMcpController],
  providers: [ChatMcpTools],
})
export class ChatMcpModule {}
