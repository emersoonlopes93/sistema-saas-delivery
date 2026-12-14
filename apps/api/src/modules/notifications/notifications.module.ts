import { Module } from '@nestjs/common';
import { NativeDeviceIdentityGuard, NativePushController, NativePushRevocationController } from './native-push.controller.js';
import { NativePushService } from './native-push.service.js';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';
import { OperationalAlertsWorker } from './operational-alerts.worker.js';
import { WebPushService } from './web-push.service.js';

@Module({
  imports: [EntitlementsModule],
  controllers: [NotificationsController, NativePushController, NativePushRevocationController],
  providers: [
    NotificationsService,
    WebPushService,
    NativePushService,
    NativeDeviceIdentityGuard,
    OperationalAlertsWorker,
  ],
  exports: [NotificationsService, WebPushService],
})
export class NotificationsModule {}
