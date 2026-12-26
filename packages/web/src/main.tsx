import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles/style.css";
import "./styles/settings.css";
import "./styles/transfer.css";
import "./styles/usage.css";
import "./styles/avatar.css";
import "./styles/selection.css";
import "./styles/docNotes.css";
import "./styles/notesReader.css";
import "./styles/desktop.css";
import "./styles/auth.css";
import { installViewportFit } from "./lib/viewport";
import { installZoomLock } from "./lib/zoomLock";
import { installDesktopUpdateBridge } from "./lib/desktopUpdateBridge";

installViewportFit();
installZoomLock();
installDesktopUpdateBridge();

if (window.sbotDesktop?.customTitlebar) {
  document.documentElement.classList.add("desktopTitlebar");
}

createRoot(document.body).render(<App />);
