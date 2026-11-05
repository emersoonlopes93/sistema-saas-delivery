export interface ProfileRow {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface TenantRow {
  id: string;
  name: string;
  slug: string;
  document: string | null;
  status: 'active' | 'suspended' | 'canceled';
  created_at: string;
  updated_at: string;
}

export interface StoreRow {
  id: string;
  tenant_id: string;
  name: string;
  slug: string;
  phone: string | null;
  document: string | null;
  address: Record<string, any> | null;
  settings: Record<string, any>;
  status: 'active' | 'inactive';
  created_at: string;
  updated_at: string;
}

export interface TenantMembershipRow {
  id: string;
  tenant_id: string;
  user_id: string;
  role_id: string;
  status: 'active' | 'invited' | 'revoked';
  created_at: string;
}

export interface StoreMembershipRow {
  id: string;
  store_id: string;
  user_id: string;
  role_id: string;
  status: 'active' | 'revoked';
  created_at: string;
}

export interface RoleRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  is_system: boolean;
  created_at: string;
}

export interface PermissionRow {
  id: string;
  code: string;
  name: string;
  module_key: string;
}

export interface ModuleRow {
  id: string;
  key: string;
  name: string;
  description: string | null;
  is_active: boolean;
}

export interface PlanRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  price: number;
  billing_cycle: 'monthly' | 'yearly';
  is_active: boolean;
}

export interface SubscriptionRow {
  id: string;
  tenant_id: string;
  plan_id: string;
  status: 'trialing' | 'active' | 'past_due' | 'canceled';
  current_period_start: string;
  current_period_end: string;
  created_at: string;
  updated_at: string;
}

export interface AuditLogRow {
  id: string;
  tenant_id: string | null;
  user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  old_values: Record<string, any> | null;
  new_values: Record<string, any> | null;
  ip_address: string | null;
  created_at: string;
}
