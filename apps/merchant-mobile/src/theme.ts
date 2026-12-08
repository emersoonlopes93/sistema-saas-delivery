import { browserTest, Native } from "./native";
export function applyTheme(
  preference = localStorage.getItem("pedehub-theme") || "auto",
) {
  const dark =
    preference === "dark" ||
    (preference === "auto" &&
      matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  if (!browserTest) void Native.theme({ dark }).catch(() => undefined);
}
