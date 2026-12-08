import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { HashRouter } from "react-router-dom";
import { queries } from "./client";
import { SessionProvider } from "./session";
import { MobileApp } from "./screens";
import "./style.css";
const applyTheme = () => {
  const preference = localStorage.getItem("pedehub-theme") || "auto";
  document.documentElement.classList.toggle(
    "dark",
    preference === "dark" ||
      (preference === "auto" &&
        matchMedia("(prefers-color-scheme: dark)").matches),
  );
};
applyTheme();
matchMedia("(prefers-color-scheme: dark)").addEventListener(
  "change",
  applyTheme,
);
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queries}>
      <HashRouter>
        <SessionProvider>
          <MobileApp />
        </SessionProvider>
      </HashRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
