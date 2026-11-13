import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module.js';
import { KdsController } from './kds.controller.js';
import { KdsService } from './kds.service.js';

@Module({
  imports: [OrdersModule],
  controllers: [KdsController],
  providers: [KdsService],
  exports: [KdsService],
})
export class KdsModule {}

