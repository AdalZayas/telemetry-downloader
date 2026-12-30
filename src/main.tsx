import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "@fontsource/barlow-condensed/latin-700.css"
import "@fontsource-variable/inter"
import "./index.css"
import App from "./App.tsx"
import { recordInteraction } from "./lib/diagnostics"

window.addEventListener("error", () => void recordInteraction("ui_error"))
window.addEventListener("unhandledrejection", () => void recordInteraction("ui_unhandled_rejection"))

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>)
