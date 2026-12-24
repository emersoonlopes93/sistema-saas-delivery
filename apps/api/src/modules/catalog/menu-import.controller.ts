import {
  Body,
  Controller,
  Get,
  Header,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  MENU_IMPORT_MAX_MEDIA_BYTES,
  MENU_IMPORT_MAX_XLSX_BYTES,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { MenuImportService, type UploadedCsvFile } from './menu-import.service.js';
import type { UploadedMediaFile } from './menu-media-extractor.service.js';

@Controller('catalog/import')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog')
export class MenuImportController {
  constructor(private readonly menuImport: MenuImportService) {}

  @Get('capabilities')
  @RequirePermissions(Permissions.CATALOG_VIEW)
  capabilities() {
    return this.menuImport.getCapabilities();
  }

  @Get('template')
  @RequirePermissions(Permissions.CATALOG_VIEW)
  @Header('Cache-Control', 'no-store')
  downloadTemplate(
    @Query('format') format: string | undefined,
    @Query('kind') kind: string | undefined,
    @Res({ passthrough: true }) res: any,
  ) {
    if (format === 'xlsx') {
      const template = this.menuImport.getTemplateXlsx();
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${template.filename}"`);
      return new StreamableFile(template.buffer);
    }
    const csvKind =
      kind === 'pizzas' || kind === 'combos' ? kind : 'products';
    const template = this.menuImport.getTemplateCsv(csvKind);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${template.filename}"`);
    return template.content;
  }

  @Post('preview')
  @RequirePermissions(Permissions.CATALOG_CREATE, Permissions.CATALOG_UPDATE)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MENU_IMPORT_MAX_XLSX_BYTES, files: 1 },
    }),
  )
  preview(
    @Req() req: any,
    @UploadedFile() file: UploadedCsvFile | undefined,
    @Body('columnMapping') columnMapping?: string,
    @Body('sheetName') sheetName?: string,
  ) {
    return this.menuImport.previewCsv(req.tenant.id, file, columnMapping, sheetName, {
      tenantId: req.tenant.id,
      storeId: req.store.id,
      userId: req.user.id,
      role: req.tenant.role,
    });
  }

  @Post('preview-media')
  @RequirePermissions(Permissions.CATALOG_CREATE, Permissions.CATALOG_UPDATE)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MENU_IMPORT_MAX_MEDIA_BYTES, files: 1 },
    }),
  )
  previewMedia(
    @Req() req: any,
    @UploadedFile() file: UploadedMediaFile | undefined,
    @Body('externalProcessingConsent') externalProcessingConsent?: string | boolean,
  ) {
    const consented =
      externalProcessingConsent === true || externalProcessingConsent === 'true';
    return this.menuImport.previewMedia(req.tenant.id, file, consented, {
      tenantId: req.tenant.id,
      storeId: req.store.id,
      userId: req.user.id,
      role: req.tenant.role,
    });
  }

  @Post('commit')
  @RequirePermissions(Permissions.CATALOG_CREATE, Permissions.CATALOG_UPDATE)
  commit(@Req() req: any, @Body() body: unknown) {
    return this.menuImport.commitImport(
      req.tenant.id,
      req.store.id,
      req.user.id,
      body,
      req.tenant.role,
    );
  }

  @Get('history')
  @RequirePermissions(Permissions.CATALOG_VIEW)
  history(@Req() req: any) {
    return this.menuImport.listHistory(req.tenant.id, req.store.id);
  }
}
