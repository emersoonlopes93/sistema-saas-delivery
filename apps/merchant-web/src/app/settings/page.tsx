'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  MessageCircle,
  Building2,
  Clock,
  CreditCard,
  Palette,
  Printer,
  Settings2,
  Store,
  Truck,
  Users,
} from 'lucide-react';
import { Badge, Card, CardContent, EmptyState } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import { PageHeader } from '@/components/page-header';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';

export default function SettingsHubPage() {
  const { tenantName, storeId, stores, can, catalogEnabled } = useMerchantAdmin();

  const activeStore = stores.find((s) => s.id === storeId);
  const canAccessSettings =
    catalogEnabled &&
    (can(Permissions.STORE_SETTINGS_MANAGE) ||
      can(Permissions.STORE_UPDATE) ||
      can(Permissions.TENANT_UPDATE) ||
      can(Permissions.TENANT_VIEW) ||
      can(Permissions.STORE_VIEW) ||
      can(Permissions.TENANT_MEMBERS_MANAGE));

  if (!canAccessSettings) {
    return (
      <div className="space-y-7">
        <PageHeader
          eyebrow="Configurações"
          title="Central de configurações"
          description="Gerencie os dados cadastrais da empresa, informações da unidade ativa e regras de atendimento e entrega."
        />
        <EmptyState
          title="Acesso não autorizado"
          description="Você não possui permissões administrativas para gerenciar as configurações deste estabelecimento."
          icon={Settings2}
        />
      </div>
    );
  }

  return (
    <div className="space-y-7">
      <PageHeader
        eyebrow="Configurações"
        title="Configurações da loja"
        description="Gerencie os dados cadastrais da empresa, informações da unidade ativa e regras operacionais de atendimento e entrega."
      />

      <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
        {can(Permissions.STORE_SETTINGS_MANAGE) && !!storeId && <Link href="/settings/delivery-areas" className="rounded-2xl focus-visible:ring-2 focus-visible:ring-primary"><Card className="h-full"><CardContent className="space-y-3 p-6"><h2 className="text-lg font-semibold">Áreas de entrega</h2><Badge variant="outline">Rascunhos geográficos</Badge><p className="text-sm text-muted-foreground">Prepare polígonos, raios e exclusões. As zonas atuais continuam ativas.</p></CardContent></Card></Link>}
        {can(Permissions.PRINTING_VIEW) && !!storeId && (
          <Link href="/settings/printing" className="group rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
            <Card className="h-full border border-border/80 transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-md">
              <CardContent className="flex h-full flex-col justify-between p-6">
                <div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="grid h-12 w-12 place-items-center rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400">
                      <Printer className="h-6 w-6" />
                    </span>
                    <Badge variant="outline">ESC/POS</Badge>
                  </div>
                  <h2 className="mt-4 text-lg font-semibold">Impressoras e fila ESC/POS</h2>
                  <p className="mt-1.5 text-sm text-muted-foreground">Impressoras 58mm/80mm, destinos, fila persistente e agente local Windows.</p>
                </div>
                <div className="mt-6 flex items-center justify-between border-t border-border/60 pt-4 text-xs font-medium text-muted-foreground">
                  <span>Hardware local</span>
                  <span className="flex items-center gap-1 text-sky-600 group-hover:underline">Gerenciar<ArrowRight className="h-3.5 w-3.5" /></span>
                </div>
              </CardContent>
            </Card>
          </Link>
        )}
        {can(Permissions.STORE_SETTINGS_MANAGE) && <Link href="/settings/whatsapp" className="group rounded-2xl focus-visible:ring-2 focus-visible:ring-primary">
          <Card className="h-full border border-border/80 transition-all hover:border-primary/50 hover:shadow-md">
            <CardContent className="flex h-full flex-col justify-between p-6">
              <div><span className="grid h-12 w-12 place-items-center rounded-xl bg-emerald-500/10 text-emerald-600"><MessageCircle className="h-6 w-6" aria-hidden /></span>
                <h2 className="mt-4 text-lg font-semibold">WhatsApp</h2>
                <p className="mt-1.5 text-sm text-muted-foreground">Configure os avisos automáticos sobre pedidos para seus clientes.</p></div>
              <span className="mt-6 flex items-center gap-2 text-sm font-medium text-primary">Configurar <ArrowRight className="h-4 w-4" /></span>
            </CardContent>
          </Card>
        </Link>}
        {/* Card: Empresa (Tenant) */}
        <Link
          href="/settings/company"
          className="group rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
        >
          <Card className="h-full border border-border/80 transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-md">
            <CardContent className="flex flex-col justify-between p-6">
              <div>
                <div className="flex items-center justify-between gap-3">
                  <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                    <Building2 className="h-6 w-6" />
                  </span>
                  <Badge variant="outline" className="border-primary/30 text-xs font-semibold text-primary">
                    Escopo Empresa
                  </Badge>
                </div>
                <h2 className="mt-4 text-lg font-semibold tracking-tight text-foreground">
                  Dados da empresa
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                  Razão social, CNPJ matriz, fuso horário e dados globais da organização.
                </p>
              </div>

              <div className="mt-6 flex items-center justify-between border-t border-border/60 pt-4 text-xs font-medium text-muted-foreground">
                <span className="truncate max-w-[180px] font-semibold text-foreground">
                  {tenantName || 'Empresa ativa'}
                </span>
                <span className="flex items-center gap-1 text-primary group-hover:underline">
                  Gerenciar
                  <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
                </span>
              </div>
            </CardContent>
          </Card>
        </Link>

        {/* Card: Unidade (Store) */}
        <Link
          href="/settings/store"
          className="group rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
        >
          <Card className="h-full border border-border/80 transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-md">
            <CardContent className="flex flex-col justify-between p-6">
              <div>
                <div className="flex items-center justify-between gap-3">
                  <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                    <Store className="h-6 w-6" />
                  </span>
                  <Badge variant="outline" className="border-emerald-500/30 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                    Escopo Unidade
                  </Badge>
                </div>
                <h2 className="mt-4 text-lg font-semibold tracking-tight text-foreground">
                  Dados da unidade
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                  Nome fantasia, telefone/WhatsApp comercial, CNPJ filial e endereço completo.
                </p>
              </div>

              <div className="mt-6 flex items-center justify-between border-t border-border/60 pt-4 text-xs font-medium text-muted-foreground">
                <span className="truncate max-w-[180px] font-semibold text-foreground">
                  {activeStore?.name || 'Selecione uma loja'}
                </span>
                <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 group-hover:underline">
                  Gerenciar
                  <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
                </span>
              </div>
            </CardContent>
          </Card>
        </Link>

        {/* Card: Atendimento e Entrega */}
        <Link
          href="/settings/orders"
          className="group rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
        >
          <Card className="h-full border border-border/80 transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-md">
            <CardContent className="flex flex-col justify-between p-6">
              <div>
                <div className="flex items-center justify-between gap-3">
                  <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400">
                    <Truck className="h-6 w-6" />
                  </span>
                  <Badge variant="outline" className="border-blue-500/30 text-xs font-semibold text-blue-600 dark:text-blue-400">
                    Atendimento
                  </Badge>
                </div>
                <h2 className="mt-4 text-lg font-semibold tracking-tight text-foreground">
                  Atendimento e entrega
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                  Modalidades de pedido (delivery e retirada), formas de pagamento e taxas de entrega.
                </p>
              </div>

              <div className="mt-6 flex items-center justify-between border-t border-border/60 pt-4 text-xs font-medium text-muted-foreground">
                <span>Configurações ativas</span>
                <span className="flex items-center gap-1 text-blue-600 dark:text-blue-400 group-hover:underline">
                  Acessar
                  <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
                </span>
              </div>
            </CardContent>
          </Card>
        </Link>

        {can(Permissions.STORE_VIEW) && !!storeId && (
          <Link
            href="/settings/branding"
            className="group rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            <Card className="h-full border border-border/80 transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-md">
              <CardContent className="flex h-full flex-col justify-between p-6">
                <div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400">
                      <Palette className="h-6 w-6" />
                    </span>
                    <Badge variant="outline" className="border-rose-500/30 text-xs font-semibold text-rose-600 dark:text-rose-400">
                      White-label
                    </Badge>
                  </div>
                  <h2 className="mt-4 text-lg font-semibold tracking-tight text-foreground">
                    Identidade visual e QR Code
                  </h2>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                    Logo, capa, cores da vitrine, ícones PWA do aplicativo, prévia WhatsApp e QR Code do cardápio.
                  </p>
                </div>

                <div className="mt-6 flex items-center justify-between border-t border-border/60 pt-4 text-xs font-medium text-muted-foreground">
                  <span>Vitrine pública</span>
                  <span className="flex items-center gap-1 text-rose-600 dark:text-rose-400 group-hover:underline">
                    Personalizar
                    <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
                  </span>
                </div>
              </CardContent>
            </Card>
          </Link>
        )}

        {can(Permissions.STORE_SETTINGS_MANAGE) && !!storeId && (
          <Link href="/settings/hours" className="group rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
            <Card className="h-full border border-border/80 transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-md">
              <CardContent className="flex h-full flex-col justify-between p-6">
                <div><div className="flex items-center justify-between gap-3"><span className="grid h-12 w-12 place-items-center rounded-xl bg-violet-500/10 text-violet-600"><Clock className="h-6 w-6" /></span><Badge variant="outline">Operação</Badge></div><h2 className="mt-4 text-lg font-semibold">Horários de funcionamento</h2><p className="mt-1.5 text-sm text-muted-foreground">Turnos, pausas, feriados e abertura, fechamento ou pausa manual da unidade.</p></div>
                <div className="mt-6 flex items-center justify-between border-t border-border/60 pt-4 text-xs font-medium text-muted-foreground"><span>Autoridade no servidor</span><span className="flex items-center gap-1 text-violet-600 group-hover:underline">Gerenciar<ArrowRight className="h-3.5 w-3.5" /></span></div>
              </CardContent>
            </Card>
          </Link>
        )}

        {can(Permissions.TENANT_VIEW) && (
          <Link
            href="/settings/billing"
            className="group rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            <Card className="h-full border border-border/80 transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-md">
              <CardContent className="flex h-full flex-col justify-between p-6">
                <div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                      <CreditCard className="h-6 w-6" />
                    </span>
                    <Badge variant="outline">Assinatura SaaS</Badge>
                  </div>
                  <h2 className="mt-4 text-lg font-semibold tracking-tight text-foreground">
                    Plano e assinatura
                  </h2>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                    Recursos contratados, faturamento elegível apurado e histórico de faturas SaaS.
                  </p>
                </div>
                <div className="mt-6 flex items-center justify-between border-t border-border/60 pt-4 text-xs font-medium text-muted-foreground">
                  <span>Control Plane SaaS</span>
                  <span className="flex items-center gap-1 text-primary group-hover:underline">
                    Visualizar
                    <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
                  </span>
                </div>
              </CardContent>
            </Card>
          </Link>
        )}

        {can(Permissions.TENANT_MEMBERS_MANAGE) && (
          <Link
            href="/settings/team"
            className="group rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            <Card className="h-full border border-border/80 transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-md">
              <CardContent className="flex flex-col justify-between p-6">
                <div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400">
                      <Users className="h-6 w-6" />
                    </span>
                    <Badge variant="outline" className="border-amber-500/30 text-xs font-semibold text-amber-600 dark:text-amber-400">
                      RBAC e Lojas
                    </Badge>
                  </div>
                  <h2 className="mt-4 text-lg font-semibold tracking-tight text-foreground">
                    Equipe e acessos
                  </h2>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                    Convide funcionários por e-mail, defina funções e controle o acesso por unidade.
                  </p>
                </div>

                <div className="mt-6 flex items-center justify-between border-t border-border/60 pt-4 text-xs font-medium text-muted-foreground">
                  <span>Membros e convites</span>
                  <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400 group-hover:underline">
                    Gerenciar
                    <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
                  </span>
                </div>
              </CardContent>
            </Card>
          </Link>
        )}
      </div>
    </div>
  );
}
