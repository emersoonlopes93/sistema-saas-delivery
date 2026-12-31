import { Module } from '@nestjs/common';
import { DeliveryAreasModule } from '../delivery-areas/delivery-areas.module.js';
import { IntegrationsModule } from '../integrations/integrations.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { TeamModule } from '../team/team.module.js';
import { DeliveriesController } from './deliveries.controller.js';
import { DriverAppController, FleetController } from './driver-app.controller.js';
import { DriverAppService } from './driver-app.service.js';
import { DriverManagementController } from './driver-management.controller.js';
import { DriverManagementService } from './driver-management.service.js';
import { FleetService } from './fleet.service.js';
import { DeliveryRoutingProvider } from './routing.provider.js';
import { DeliveriesService } from './deliveries.service.js';

@Module({
  imports: [IntegrationsModule, NotificationsModule, TeamModule, DeliveryAreasModule],
  controllers: [DeliveriesController, DriverAppController, FleetController, DriverManagementController],
  providers: [
    DeliveriesService,
    DriverAppService,
    FleetService,
    DriverManagementService,
    DeliveryRoutingProvider,
  ],
  exports: [DeliveriesService, DriverAppService, FleetService, DriverManagementService, DeliveryRoutingProvider],
})
export class DeliveriesModule {}

