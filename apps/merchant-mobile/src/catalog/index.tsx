import { Navigate, Route, Routes } from "react-router-dom";
import { AdvancedCatalogRoutes } from "../catalog-advanced";
import { OrganizationScreen } from "./organization-screen";
import { CategoriesScreen } from "./categories-screen";
import { MenuImportScreen } from "./menu-import-screen";
import {
  ConversionScreen,
  LabelsScreen,
  ShowcasesScreen,
} from "./commercial-screens";
import { EntitlementGate } from "./components";
import { ModifiersScreen } from "./modifiers-screen";
import { ProductEditorScreen } from "./product-editor-screen";
import { UnifiedCatalogScreen } from "./unified-screen";

export function CatalogRoutes() {
  return (
    <EntitlementGate>
      <Routes>
        <Route index element={<UnifiedCatalogScreen />} />
        <Route path="unified" element={<UnifiedCatalogScreen />} />
        <Route path="import" element={<MenuImportScreen />} />
        <Route path="categories" element={<CategoriesScreen />} />
        <Route path="organize" element={<OrganizationScreen />} />
        <Route path="products/new" element={<ProductEditorScreen />} />
        <Route path="products/:id" element={<ProductEditorScreen />} />
        <Route path="modifiers" element={<ModifiersScreen />} />
        <Route path="labels" element={<LabelsScreen />} />
        <Route path="showcases" element={<ShowcasesScreen />} />
        <Route path="conversion" element={<ConversionScreen />} />
        <Route path="combos/*" element={<AdvancedCatalogRoutes />} />
        <Route path="pizzas/*" element={<AdvancedCatalogRoutes />} />
        <Route path="*" element={<Navigate to="/catalog/unified" replace />} />
      </Routes>
    </EntitlementGate>
  );
}
