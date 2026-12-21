import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { HashRouter } from "react-router-dom";
import { queries } from "./client";
import { SessionProvider } from "./session";
import { ToastProvider } from "./ui/toast";
import { MobileApp } from "./screens";
import "./ui/tokens.css";
import "./style.css";
import "./ui/kit.css";
import { applyTheme } from "./theme";

applyTheme();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () =>
  applyTheme(),
);

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queries}>
      <HashRouter>
        <ToastProvider>
          <SessionProvider>
            <MobileApp />
          </SessionProvider>
        </ToastProvider>
      </HashRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
