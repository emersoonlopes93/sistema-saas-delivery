import { Module } from '@nestjs/common';
import { IntegrationsModule } from '../integrations/integrations.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { DeliveriesController } from './deliveries.controller.js';
import { DriverAppController, FleetController } from './driver-app.controller.js';
import { DriverAppService } from './driver-app.service.js';
import { FleetService } from './fleet.service.js';
import { DeliveriesService } from './deliveries.service.js';

@Module({
  imports: [IntegrationsModule, NotificationsModule],
  controllers: [DeliveriesController, DriverAppController, FleetController],
  providers: [DeliveriesService, DriverAppService, FleetService],
  exports: [DeliveriesService, DriverAppService, FleetService],
})
export class DeliveriesModule {}

