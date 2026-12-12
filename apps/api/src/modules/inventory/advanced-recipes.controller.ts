import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Put,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  QuoteRecipeSchema,
  SaveAdvancedSheetSchema,
  SavePreparationSchema,
} from "@saas/contracts";
import { Permissions } from "@saas/permissions";
import { AuthGuard } from "../../core/guards/auth.guard.js";
import { TenantGuard } from "../../core/guards/tenant.guard.js";
import { StoreGuard } from "../../core/guards/store.guard.js";
import {
  PermissionsGuard,
  RequirePermissions,
} from "../../core/guards/permissions.guard.js";
import {
  EntitlementsGuard,
  RequireModule,
} from "../../core/guards/entitlements.guard.js";
import { AdvancedRecipesService } from "./advanced-recipes.service.js";

@Controller("inventory")
@UseGuards(
  AuthGuard,
  TenantGuard,
  StoreGuard,
  PermissionsGuard,
  EntitlementsGuard,
)
@RequireModule("inventory")
export class AdvancedRecipesController {
  constructor(private readonly recipes: AdvancedRecipesService) {}
  @Get("preparations")
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  library(@Req() req: any) {
    return this.recipes.library(req.tenant.id, req.store.id);
  }
  @Post("preparations/quote")
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  quote(@Req() req: any, @Body() body: unknown) {
    const parsed = QuoteRecipeSchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? "Composição inválida.",
      );
    return this.recipes.quote(
      req.tenant.id,
      req.store.id,
      parsed.data.components,
    );
  }
  @Put("preparations")
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  save(@Req() req: any, @Body() body: unknown) {
    const parsed = SavePreparationSchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? "Receita inválida.",
      );
    return this.recipes.save(req.tenant.id, parsed.data);
  }
  @Get("advanced-sheets")
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  sheets(@Req() req: any) {
    return this.recipes.sheetComponents(req.tenant.id);
  }
  @Put("advanced-sheets")
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  saveSheet(@Req() req: any, @Body() body: unknown) {
    const parsed = SaveAdvancedSheetSchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? "Ficha inválida.",
      );
    return this.recipes.saveSheet(req.tenant.id, parsed.data);
  }
}
