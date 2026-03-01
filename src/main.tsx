import { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import App from "./App";
import MascotWindow from "./components/MascotWindow";
import ProjectileWindow from "./components/ProjectileWindow";

const Root = () => {
  const [label, setLabel] = useState<string | null>(null);

  useEffect(() => {
    // Tauriのウィンドウラベル取得 (v2)
    const init = async () => {
      try {
        const win = getCurrentWebviewWindow();
        if (win) {
          console.log("Root Window Label:", win.label);
          setLabel(win.label);
        } else {
          setLabel("unknown");
        }
      } catch (e) {
        console.error("Root: Failed to get window label:", e);
        setLabel("error");
      }
    };
    init();
  }, []);

  if (label === null) return null;

  const renderComponent = () => {
    if (label === "main") {
      return <App />;
    }

    if (label.startsWith("projectile")) {
      return <ProjectileWindow />;
    }

    // ラベルが main でない場合はマスコットとして扱う
    if (label !== "unknown" && label !== "error") {
      return <MascotWindow />;
    }

    // エラー時は何も表示しない（透過させる）
    return null;
  };

  return renderComponent();
};

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<Root />);
