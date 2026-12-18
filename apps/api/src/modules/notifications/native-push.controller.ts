import {
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Injectable,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import { Permissions } from "@saas/permissions";
import { AuthGuard } from "../../core/guards/auth.guard.js";
import { TenantGuard } from "../../core/guards/tenant.guard.js";
import { StoreGuard } from "../../core/guards/store.guard.js";
import {
  PermissionsGuard,
  RequireAnyPermission,
} from "../../core/guards/permissions.guard.js";
import {
  EntitlementsGuard,
  RequireModule,
} from "../../core/guards/entitlements.guard.js";
import { SupabaseService } from "../../core/supabase/supabase.service.js";
import { NativePushService } from "./native-push.service.js";

@Controller("notifications/native")
@UseGuards(
  AuthGuard,
  TenantGuard,
  StoreGuard,
  PermissionsGuard,
  EntitlementsGuard,
)
@RequireAnyPermission(Permissions.ORDERS_VIEW, Permissions.DELIVERIES_DRIVER_APP)
@RequireModule("catalog", "orders")
export class NativePushController {
  constructor(private readonly native: NativePushService) {}
  @Get("config") config() {
    return this.native.config();
  }
  @Get("devices") list(@Req() req: any) {
    return this.native.list(req.user.id, req.tenant.id, req.store.id);
  }
  @Post("devices") register(@Req() req: any, @Body() body: unknown) {
    return this.native.register(req, body);
  }
  @Post("devices/reconcile") reconcile(@Body() body: unknown) {
    return this.native.reconcile(body);
  }
}

// Deliberately no tenant/store/eligibility guard: losing operational access must not prevent
// revoking one's own installation. getUser validates identity; RPC limits user + secret + generation.
@Injectable()
export class NativeDeviceIdentityGuard implements CanActivate {
  constructor(private readonly supabase: SupabaseService) {}
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const token = /^Bearer ([^\s]+)$/.exec(
      String(req.headers.authorization ?? ""),
    )?.[1];
    const user = token ? await this.supabase.validateUserToken(token) : null;
    if (!user) throw new UnauthorizedException("Sessão inválida.");
    req.nativeUserId = user.id;
    return true;
  }
}
@Controller("notifications/native/devices")
export class NativePushRevocationController {
  constructor(private readonly native: NativePushService) {}
  @UseGuards(NativeDeviceIdentityGuard)
  @Post("revoke-current") async revoke(@Req() req: any, @Body() body: unknown) {
    if (!req.nativeUserId) throw new UnauthorizedException("Sessão inválida.");
    return this.native.revoke(req.nativeUserId, body);
  }
  @Post("revoke-capability") revokeCapability(@Body() body: unknown) {
    return this.native.revokeCapability(body);
  }
}
