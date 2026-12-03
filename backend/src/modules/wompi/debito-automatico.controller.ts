import { Controller, Post, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { CurrentUser, AuthUser } from '../../common/decorators/current-user.decorator'
import { DebitoAutomaticoService } from './debito-automatico.service'

/**
 * Vive en el módulo de Wompi y no en el de suscripciones porque anular la fuente
 * pide el cliente de Wompi, y ese módulo ya depende de suscripciones.
 */
@ApiTags('subscriptions')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('subscriptions')
export class DebitoAutomaticoController {
  constructor(private svc: DebitoAutomaticoService) {}

  /** @endpoint POST /api/v1/subscriptions/debito-automatico/desactivar */
  @Post('debito-automatico/desactivar')
  desactivar(@CurrentUser() user: AuthUser) {
    return this.svc.desactivar(user.id)
  }
}
