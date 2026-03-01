import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { WebviewWindow, getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { listen } from '@tauri-apps/api/event';
import { open } from "@tauri-apps/plugin-dialog";
import { Settings, RefreshCcw, Folder, Play, Power, HelpCircle } from 'lucide-react';
import "./App.css";

interface CharacterMetadata {
  name: string;
  animations: Record<string, string[]>;
  projectiles?: Record<string, string[]>;
  projectiles_impact?: Record<string, string[]>;
}

interface TaskbarArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function App() {
  const [characters, setCharacters] = useState<CharacterMetadata[]>([]);
  const [taskbarRect, setTaskbarRect] = useState<TaskbarArea | null>(null);
  const [activeCounts, setActiveCounts] = useState<Record<string, number>>({});
  const [fps, setFps] = useState<number | string>(() => Number(localStorage.getItem("mascot-fps")) || 3);
  const [scale, setScale] = useState<number | string>(() => Number(localStorage.getItem("mascot-scale")) || 1);
  const [throwProbability, setThrowProbability] = useState<number | string>(() => Number(localStorage.getItem("mascot-prob")) ?? 10);
  const [hideOnFs, setHideOnFs] = useState(() => localStorage.getItem("mascot-hide-fs") === "true");
  const [smoothing, setSmoothing] = useState(() => localStorage.getItem("mascot-smoothing") !== "false"); // デフォルトはtrue(スムージング有効)
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [basePath, setBasePath] = useState(() => localStorage.getItem("mascot-path") || "");

  // 初期パスが空の場合はRustからデフォルトアセットパスを取得
  useEffect(() => {
    if (!basePath) {
      invoke<string>("get_default_asset_path")
        .then((path) => {
          setBasePath(path);
          scanCharacters(path);
        })
        .catch(console.error);
    }
  }, []);

  const broadcastSettings = async (newHideOnFs: boolean) => {
    try {
      const { emit } = await import('@tauri-apps/api/event');
      await emit('settings-changed', { hideOnFs: newHideOnFs });
    } catch (e) {
      console.error(e);
    }
  };

  const handleHideOnFsChange = (checked: boolean) => {
    setHideOnFs(checked);
    localStorage.setItem("mascot-hide-fs", checked.toString());
    broadcastSettings(checked);
    // Rust側のグローバルフラグを更新（D3Dゲーム対応）
    invoke("set_hide_on_fs", { hide: checked }).catch(console.error);
  };

  // 起動時にRust側のフラグをlocalStorageの値で初期化
  useEffect(() => {
    invoke("set_hide_on_fs", { hide: hideOnFs }).catch(console.error);
  }, []);

  const showToast = (msg: string) => {
    setErrorMsg(msg);
    setTimeout(() => setErrorMsg(null), 5000);
  };

  const scanCharacters = async (overridePath?: string) => {
    const targetPath = overridePath || basePath;
    if (!targetPath) return; // まだパスが未確定ならスキップ

    setLoading(true);
    setErrorMsg(null);
    try {
      // 設定の保存
      localStorage.setItem("mascot-path", targetPath);
      localStorage.setItem("mascot-fps", (fps || 1).toString());
      localStorage.setItem("mascot-scale", (scale || 1).toString());
      localStorage.setItem("mascot-prob", (throwProbability || 0).toString());
      localStorage.setItem("mascot-hide-fs", hideOnFs.toString());

      const data: CharacterMetadata[] = await invoke("get_characters", { basePath });
      setCharacters(data);
      if (data.length === 0) {
        showToast("指定されたフォルダに有効なキャラクターが見つかりません。");
      }
    } catch (e: any) {
      console.error("Failed to scan characters:", e);
      showToast(e.toString() || "キャラクターの読み込みに失敗しました。パスが正しいか確認してください。");
    } finally {
      setLoading(false);
    }
  };

  const updateTaskbar = async () => {
    try {
      const rect: TaskbarArea = await invoke("get_taskbar_rect");
      setTaskbarRect(rect);
    } catch (e) {
      console.error("Failed to get taskbar rect:", e);
    }
  };

  const handleQuit = async () => {
    try {
      const appWindow = getCurrentWebviewWindow();
      await appWindow.close();
    } catch (e) {
      console.error("Failed to close window:", e);
    }
  };

  const launchMascot = async (charName: string) => {
    if (!taskbarRect) {
      alert("タスクバーの位置を検出中です。お待ちください。");
      return;
    }

    try {
      const windowLabel = `mascot-${charName}-${Date.now()}`;
      const safeFps = typeof fps === 'number' ? fps : (parseInt(fps) || 10);
      const safeScale = typeof scale === 'number' ? scale : (parseInt(scale) || 1);
      const safeProb = typeof throwProbability === 'number' ? throwProbability : (parseInt(throwProbability) || 0);

      const url = `/?name=${encodeURIComponent(charName)}&basePath=${encodeURIComponent(basePath)}&fps=${safeFps}&taskbarTop=${taskbarRect.top}&scale=${safeScale}&prob=${safeProb / 100}&hideOnFs=${hideOnFs}&smoothing=${smoothing}`;
      console.log(`[App] Launching Mascot: ${charName}, hideOnFs: ${hideOnFs}, smoothing: ${smoothing}`);
      console.log(`[App] Full URL: ${url}`);

      const webview = new WebviewWindow(windowLabel, {
        url,
        title: charName,
        width: 100 * safeScale,
        height: 100 * safeScale,
        x: 100,
        y: Math.floor(taskbarRect.top - (100 * safeScale)),
        transparent: true,
        decorations: false,
        shadow: false,
        alwaysOnTop: true,
        visible: false,
        skipTaskbar: true,
      });

      webview.once('tauri://created', () => {
        setActiveCounts(prev => ({
          ...prev,
          [charName]: (prev[charName] || 0) + 1
        }));
      });
    } catch (e) {
      console.error("Critical error in launchMascot:", e);
    }
  };

  const handleOpenHelp = async () => {
    try {
      await invoke("open_help_manual");
    } catch (e) {
      console.error("Failed to open help manual:", e);
      showToast("ヘルプマニュアルを開けませんでした: " + String(e));
    }
  };

  const handleSelectFolder = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        defaultPath: basePath,
      });
      if (selected && typeof selected === "string") {
        setBasePath(selected);
        // パスが変わったら自動的にスキャンを実行
        setTimeout(() => scanCharacters(), 0);
      }
    } catch (e) {
      console.error("Failed to open folder dialog:", e);
    }
  };

  useEffect(() => {
    scanCharacters();
    updateTaskbar();
    const interval = setInterval(updateTaskbar, 2000);

    // ウィンドウクローズイベントを待ち受けてカウントを下げる
    let unlisten: () => void;
    const setupListener = async () => {
      unlisten = await listen<{ charName: string }>('mascot-closed', (event) => {
        const charName = event.payload.charName;
        setActiveCounts(prev => ({
          ...prev,
          [charName]: Math.max(0, (prev[charName] || 0) - 1)
        }));
      });
    };
    setupListener();

    return () => {
      clearInterval(interval);
      if (unlisten) unlisten();
    };
  }, []);

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="title-area">
          <Settings className="icon" />
          <h1>ugougo-mascot 設定</h1>
        </div>
        <div className="header-actions">
          <button className="help-btn" onClick={handleOpenHelp} title="ヘルプマニュアルを開く">
            <HelpCircle size={16} />
          </button>
          <button className="refresh-btn" onClick={() => scanCharacters()} disabled={loading} title="情報を更新">
            <RefreshCcw className={loading ? "spin" : ""} size={16} />
          </button>
          <button className="quit-btn" onClick={handleQuit} title="プログラムを終了">
            <Power size={16} />
          </button>
        </div>
      </header>

      {errorMsg && (
        <div className="toast-error">
          {errorMsg}
        </div>
      )}

      <main className="settings-content compact-layout">
        <section className="character-section compact-card">
          <div className="section-header-row">
            <h2 className="section-title">キャラクター起動</h2>
            <div className="folder-input-wrapper compact-folder">
              <input
                type="text"
                value={basePath}
                onChange={(e) => setBasePath(e.target.value)}
                placeholder="フォルダパス"
                title="※この直下の各フォルダ名がキャラクター名となります"
              />
              <button onClick={handleSelectFolder} className="icon-btn" title="フォルダを選択">
                <Folder size={16} />
              </button>
            </div>
          </div>

          {loading ? (
            <div className="loading-state">読み込み中...</div>
          ) : characters.length === 0 ? (
            <div className="empty-state">キャラクターなし</div>
          ) : (
            <div className="char-compact-grid">
              {characters.map((char) => (
                <div key={char.name} className="char-compact-item">
                  <div className="char-name-group">
                    <span className="char-name" title={char.name}>{char.name}</span>
                    {activeCounts[char.name] > 0 && (
                      <span className="active-badge">✖ {activeCounts[char.name]}</span>
                    )}
                  </div>
                  <button onClick={() => launchMascot(char.name)} className="launch-btn-compact" title="起動">
                    <Play size={14} className="play-icon" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="config-section compact-card">
          <h2 className="section-title">詳細設定</h2>
          <div className="config-grid-layout">

            <div className="setting-item slider-item-compact">
              <div className="slider-header-compact">
                <label>速度 (FPS)</label>
                <span className="slider-val">{fps}</span>
              </div>
              <input
                type="range"
                min="1" max="60" step="1"
                value={fps}
                onChange={(e) => setFps(Number(e.target.value))}
                className="modern-slider compact"
              />
            </div>

            <div className="setting-item slider-item-compact">
              <div className="slider-header-compact">
                <label>サイズ倍率</label>
                <span className="slider-val">x{scale}</span>
              </div>
              <input
                type="range"
                min="1" max="10" step="1"
                value={scale}
                onChange={(e) => setScale(Number(e.target.value))}
                className="modern-slider compact"
              />
            </div>

            <div className="setting-item slider-item-compact">
              <div className="slider-header-compact">
                <label>投擲率 (%)</label>
                <span className="slider-val">{throwProbability}</span>
              </div>
              <input
                type="range"
                min="0" max="100" step="1"
                value={throwProbability}
                onChange={(e) => setThrowProbability(Number(e.target.value))}
                className="modern-slider compact"
              />
            </div>

            <div className="toggles-row-compact">
              <div className="setting-item toggle-item-compact">
                <label htmlFor="hideOnFsToggle">全画面時隠す</label>
                <label className="toggle-switch compact-toggle">
                  <input
                    id="hideOnFsToggle"
                    type="checkbox"
                    checked={hideOnFs}
                    onChange={(e) => handleHideOnFsChange(e.target.checked)}
                  />
                  <span className="toggle-slider"></span>
                </label>
              </div>

              <div className="setting-item toggle-item-compact">
                <label htmlFor="smoothingToggle" title="高画面イラストの輪郭を滑らかにします">スムージング</label>
                <label className="toggle-switch compact-toggle">
                  <input
                    id="smoothingToggle"
                    type="checkbox"
                    checked={smoothing}
                    onChange={(e) => {
                      setSmoothing(e.target.checked);
                      localStorage.setItem("mascot-smoothing", e.target.checked.toString());
                    }}
                  />
                  <span className="toggle-slider"></span>
                </label>
              </div>
            </div>

          </div>
        </section>
      </main>

      <section className="status-info">
        <p>検出: {characters.length}</p>
        <p>タスクバー: {taskbarRect?.top ?? "???"}px</p>
      </section>
    </div>
  );
}

export default App;
