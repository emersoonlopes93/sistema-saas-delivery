import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Req, UseGuards, Delete, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import { pizzaCreateSchema, pizzaDefinitionSchema, pizzaFlavorInputSchema, pizzaSelectionSchema, pizzaStoreSchema } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import type { CommercialActor } from './commercial-scope.js';
import { PizzasService } from './pizzas.service.js';

function formatPizzaIssue(issue?: z.ZodIssue): string {
  if (!issue) return 'Verifique os campos da pizza e tente novamente.';
  const path = issue.path;
  if (path[0] === 'name') return 'Informe o nome da pizza (entre 2 e 120 caracteres).';
  if (path[0] === 'categoryId') return 'Selecione uma categoria válida para a pizza.';
  if (path[0] === 'sizes' && path.length === 1) {
    return issue.code === 'too_small'
      ? 'Cadastre ao menos 1 tamanho para a pizza.'
      : issue.message || 'Verifique os tamanhos configurados.';
  }
  if (path[0] === 'sizes' && typeof path[1] === 'number') {
    const sizeNum = path[1] + 1;
    const field = path[2];
    if (field === 'name') return `Informe o nome do tamanho #${sizeNum} (1 a 80 caracteres).`;
    if (field === 'divisions') return `Selecione ao menos uma divisão comercial (Inteira até 4 partes) no tamanho #${sizeNum}.`;
    if (field === 'flavors') return `Habilite ao menos 1 sabor com preço válido no tamanho #${sizeNum}.`;
    if (field === 'diameterCm') return `O diâmetro do tamanho #${sizeNum} deve ser um número inteiro entre 1 e 200 cm.`;
    if (field === 'slices') return `A quantidade de fatias físicas do tamanho #${sizeNum} deve estar entre 1 e 100.`;
    if (field === 'modifierGroupIds') return `Tamanho #${sizeNum}: ${issue.message}`;
    return `Tamanho #${sizeNum}: ${issue.message}`;
  }
  return issue.message || 'Verifique os dados informados para a pizza.';
}

function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.output<S> {
  const res = schema.safeParse(body);
  if (!res.success) throw new BadRequestException(formatPizzaIssue(res.error.issues[0]));
  return res.data;
}

const actor = (req: any): CommercialActor => ({ tenantId: req.tenant.id, storeId: req.store.id, userId: req.user.id, role: req.tenant.role });

@Controller('catalog/pizzas')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog')
export class PizzasController {
  constructor(private readonly pizzas: PizzasService) {}

  @Get() @RequirePermissions(Permissions.CATALOG_VIEW)
  list(@Req() req: any) { return this.pizzas.list(req.tenant.id, req.store.id); }

  @Get('flavors') @RequirePermissions(Permissions.CATALOG_VIEW)
  flavors(@Req() req: any) { return this.pizzas.flavors(req.tenant.id); }

  @Get(':id') @RequirePermissions(Permissions.CATALOG_VIEW)
  one(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.pizzas.getOne(req.tenant.id, req.store.id, id); }

  @Put('flavors/:id') @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  flavor(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.pizzas.saveFlavor(actor(req), id, parse(pizzaFlavorInputSchema, body)); }

  @Post() @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  create(@Req() req: any, @Body() body: unknown) { return this.pizzas.create(actor(req), parse(pizzaCreateSchema, body)); }

  @Put(':id/definition') @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  save(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.pizzas.save(actor(req), id, parse(pizzaDefinitionSchema, body), false); }

  @Post(':id/publish') @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  publish(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.pizzas.save(actor(req), id, parse(pizzaDefinitionSchema, body), true); }

  @Put(':id/store') @RequirePermissions(Permissions.CATALOG_STORE_COMMERCIAL_MANAGE)
  store(@Req() req: any, @Param('id', ParseUUIDPipe) id:string, @Body() body: unknown) { return this.pizzas.store(actor(req), id, parse(pizzaStoreSchema, body)); }

  @Put(':id/status') @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  status(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(z.object({ expectedRevision: z.number().int().min(0), status: z.enum(['published', 'paused', 'archived']) }).strict(), body);
    return this.pizzas.setStatus(actor(req), id, input.expectedRevision, input.status);
  }

  @Post(':id/quote') @RequirePermissions(Permissions.CATALOG_VIEW)
  quote(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.pizzas.quote(req.tenant.id, req.store.id, id, parse(pizzaSelectionSchema, body)); }

  @Post(':id/image') @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  image(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file?: { buffer: Buffer; originalname: string; mimetype: string }) { return this.pizzas.uploadImage(actor(req), id, file); }

  @Delete(':id/image') @RequirePermissions(Permissions.CATALOG_COMMERCIAL_MANAGE)
  removeImage(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.pizzas.removeImage(actor(req), id); }
}
