import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { OrdersController, PublicOrderTrackingController, PublicOrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';
@Module({ imports: [CatalogModule], controllers: [OrdersController, PublicOrdersController, PublicOrderTrackingController], providers: [OrdersService] })
export class OrdersModule {}
