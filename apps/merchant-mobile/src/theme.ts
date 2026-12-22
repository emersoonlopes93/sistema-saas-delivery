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
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute("content", dark ? "#182330" : "#FFFFFF");
  }
  if (!browserTest) void Native.theme({ dark }).catch(() => undefined);
}
