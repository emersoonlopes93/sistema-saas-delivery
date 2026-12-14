import { Route, Routes, useLocation } from "react-router-dom";
import { Permissions } from "@saas/permissions";
import { DataState, EmptyState, useCan, useResource } from "../ui/kit";
import { ComboEditorScreen, CombosListScreen } from "./combos-ui";
import {
  PizzaEditorScreen,
  PizzaFlavorsScreen,
  PizzasListScreen,
} from "./pizzas-ui";
import "./catalog-advanced.css";

export function AdvancedCatalogRoutes({
  mode,
}: {
  mode?: "combos" | "pizzas";
}) {
  const location = useLocation();
  const can = useCan();
  const resolvedMode =
    mode ?? (location.pathname.includes("/pizzas") ? "pizzas" : "combos");

  const entitlementsQ = useResource<{ activeModules: string[] }>(
    "entitlements",
    "/entitlements",
  );

  if (!can(Permissions.CATALOG_VIEW)) {
    return (
      <EmptyState
        title="Sem permissão para o catálogo"
        hint="Seu perfil não possui acesso de leitura ao catálogo."
      />
    );
  }

  if (entitlementsQ.isPending && !entitlementsQ.data) {
    return (
      <DataState query={entitlementsQ}>
        <div />
      </DataState>
    );
  }

  if (
    entitlementsQ.data &&
    !entitlementsQ.data.activeModules.includes("catalog")
  ) {
    return (
      <EmptyState
        title="Módulo de catálogo indisponível"
        hint="O módulo de catálogo não está habilitado no plano atual desta empresa."
      />
    );
  }

  if (resolvedMode === "pizzas") {
    return (
      <Routes>
        <Route index element={<PizzasListScreen />} />
        <Route path="flavors" element={<PizzaFlavorsScreen />} />
        <Route path="new" element={<PizzaEditorScreen />} />
        <Route path=":id" element={<PizzaEditorScreen />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route index element={<CombosListScreen />} />
      <Route path="new" element={<ComboEditorScreen />} />
      <Route path=":id" element={<ComboEditorScreen />} />
    </Routes>
  );
}
