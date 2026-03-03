import { useEffect, useState, useRef } from 'react';
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow, PhysicalPosition, PhysicalSize, currentMonitor } from '@tauri-apps/api/window';
import "../App.css";

interface CharacterMetadata {
    name: string;
    animations: Record<string, string[]>;
    projectiles?: Record<string, string[]>;
    projectiles_impact?: Record<string, string[]>;
}

export const MascotWindow = () => {
    const [character, setCharacter] = useState<CharacterMetadata | null>(null);
    const [currentPrefix, setCurrentPrefix] = useState<string>('');
    const [currentIndex, setCurrentIndex] = useState(0);
    const [fps, setFps] = useState(3);
    const [taskbarTop, setTaskbarTop] = useState<number>(0);
    const [scale, setScale] = useState(1);
    const [throwProb, setThrowProb] = useState(0.1);
    const [smoothing, setSmoothing] = useState(true);
    const intervalRef = useRef<any>(null);
    const posRef = useRef<{ x: number, y: number } | null>(null);
    const monitorWidthRef = useRef<number>(1920);
    const scaledWidthRef = useRef<number>(100);
    const scaledHeightRef = useRef<number>(100);
    const hideOnFsRef = useRef<boolean>(false);

    // 1. URLパラメータからの初期化とデータ取得
    useEffect(() => {
        const initData = async () => {
            const url = new URL(window.location.href);
            const charName = url.searchParams.get("name");
            const basePath = url.searchParams.get("basePath");

            const parsedFps = parseInt(url.searchParams.get("fps") || "3");
            if (!isNaN(parsedFps)) setFps(parsedFps);

            const initialTaskbarTop = parseInt(url.searchParams.get("taskbarTop") || "0");
            if (!isNaN(initialTaskbarTop)) setTaskbarTop(initialTaskbarTop);

            const parsedScale = parseFloat(url.searchParams.get("scale") || "1");
            if (!isNaN(parsedScale)) setScale(parsedScale);

            const parsedProb = parseFloat(url.searchParams.get("prob") || "0.1");
            if (!isNaN(parsedProb) && parsedProb >= 0) setThrowProb(parsedProb);

            const parsedSmoothing = url.searchParams.get("smoothing") !== "false";
            setSmoothing(parsedSmoothing);

            if (charName && basePath) {
                try {
                    const characters: CharacterMetadata[] = await invoke("get_characters", { basePath });
                    const char = characters.find(c => c.name === charName);
                    if (char) {
                        setCharacter(char);
                        const prefixes = Object.keys(char.animations);
                        if (prefixes.length > 0) {
                            setCurrentPrefix(prefixes[Math.floor(Math.random() * prefixes.length)]);
                        }
                    }
                } catch (e) {
                    console.error("MascotWindow: Failed to load mascot data:", e);
                }
            }
        };
        initData();
    }, []);

    // 2. ウィンドウ初期化と全画面同期の統合
    useEffect(() => {
        let unlistenSettings: () => void;

        const setupWindow = async () => {
            try {
                const urlParams = new URLSearchParams(window.location.search);
                hideOnFsRef.current = urlParams.get("hideOnFs") === "true";
                const appWindow = getCurrentWindow();

                // 設定変更のリスナー
                unlistenSettings = await listen("settings-changed", async (event: any) => {
                    if (event.payload && typeof event.payload.hideOnFs === "boolean") {
                        hideOnFsRef.current = event.payload.hideOnFs;
                        // Visibility is now controlled entirely by Rust backend
                    }
                });

                // WinAPIスタイル設定 (独立性向上、フォーカス奪取防止)
                await invoke("setup_mascot_window");

                // 基本プロパティ
                await appWindow.setIgnoreCursorEvents(false);
                await appWindow.setSkipTaskbar(true);

                // 初期表示処理: Rust側から安全にSW_SHOWNOACTIVATEで表示する
                // (全画面中ならのまま隠す、そうでなければ表示する)
                await invoke("init_mascot_window");

            } catch (e) {
                console.error("MascotWindow: Failed to setup window:", e);
            }
        };
        setupWindow();
        return () => {
            if (unlistenSettings) unlistenSettings();
        };
    }, []);

    // 3. 初期座標とモニター情報の同期
    useEffect(() => {
        const syncPos = async () => {
            try {
                const appWindow = getCurrentWindow();
                const pos = await appWindow.outerPosition();
                posRef.current = { x: pos.x, y: pos.y };

                const monitor = await currentMonitor();
                if (monitor) {
                    monitorWidthRef.current = monitor.size.width;
                }
            } catch (e) {
                console.error("Failed to sync window/monitor info:", e);
            }
        };
        syncPos();
    }, []);

    // 4. アニメーション制御
    useEffect(() => {
        if (!character || !currentPrefix || !character.animations[currentPrefix]) return;

        const frames = character.animations[currentPrefix];
        const msPerFrame = 1000 / fps;
        const isWalk = currentPrefix.toLowerCase().startsWith('wl') || currentPrefix.toLowerCase().startsWith('wr');
        const maxLoops = isWalk ? 5 : 1;
        let loopCount = 0;

        intervalRef.current = setInterval(() => {
            setCurrentIndex((prev) => {
                const nextIndex = prev + 1;
                if (nextIndex >= frames.length) {
                    loopCount++;
                    if (loopCount >= maxLoops) {
                        const prefixes = Object.keys(character.animations);
                        setCurrentPrefix(prefixes[Math.floor(Math.random() * prefixes.length)]);
                        return 0;
                    }
                    return 0;
                }
                return nextIndex;
            });
        }, msPerFrame);

        return () => {
            if (intervalRef.current) clearInterval(intervalRef.current);
        };
    }, [currentPrefix, character, fps]);

    // 5. 移動制御（IPC過負荷防止のためsetIntervalベースで制御）
    useEffect(() => {
        const isWalk = currentPrefix?.toLowerCase().startsWith('wl') || currentPrefix?.toLowerCase().startsWith('wr');
        if (!isWalk || !character) return;

        let isCancelled = false;
        let isPending = false; // 前のsetPositionがawait中なら新規送信をスキップ
        const MOVE_INTERVAL_MS = 30; // ~33fps固定（rAF=60fpsより半減してIPC削減）

        const tick = async () => {
            if (isCancelled || !posRef.current || isPending) return;

            const dt = MOVE_INTERVAL_MS / 33.33;
            const baseDelta = currentPrefix.toLowerCase().startsWith('wl') ? -1 : 1;
            const delta = baseDelta * (fps / 3) * dt;
            let nextX = posRef.current.x + delta;

            const windowWidth = scaledWidthRef.current;
            let hitEdge = false;
            if (nextX < 0) {
                nextX = 0;
                hitEdge = true;
            } else if (nextX > monitorWidthRef.current - windowWidth) {
                nextX = monitorWidthRef.current - windowWidth;
                hitEdge = true;
            }
            posRef.current.x = nextX;

            isPending = true;
            try {
                if (isCancelled) return;
                const appWindow = getCurrentWindow();
                await appWindow.setPosition(new PhysicalPosition(Math.round(posRef.current.x), Math.round(posRef.current.y)));
            } catch (_e) {
                // WebView破棄時など、エラーは静かに無視してループを終了
                isCancelled = true;
                return;
            } finally {
                isPending = false;
            }

            if (isCancelled) return;
            if (hitEdge) {
                const prefixes = Object.keys(character.animations);
                setCurrentPrefix(prefixes[Math.floor(Math.random() * prefixes.length)]);
                setCurrentIndex(0);
            }
        };

        const timerId = setInterval(tick, MOVE_INTERVAL_MS);
        return () => {
            isCancelled = true;
            clearInterval(timerId);
        };
    }, [currentPrefix, character, fps]);

    // 6. 投擲トリガー
    useEffect(() => {
        if (!character || !currentPrefix || !posRef.current) return;
        const flightPaths = character.projectiles?.[currentPrefix];
        const impactPaths = character.projectiles_impact?.[currentPrefix];

        if (flightPaths && flightPaths.length > 0 && Math.random() < throwProb) {
            const launchProjectile = async () => {
                try {
                    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
                    // マスコットの中央座標を計算して投擲開始点にする
                    const mascotCenterX = posRef.current!.x + scaledWidthRef.current / 2;
                    const mascotCenterY = posRef.current!.y + scaledHeightRef.current / 2;
                    // WebviewWindowはtop-left座標なので、投擲ウィンドウの中央がマスコット中央に重なるよう調整
                    const projHalf = 25 * scale;
                    const startX = mascotCenterX - projHalf;
                    const startY = mascotCenterY - projHalf;
                    const windowLabel = `projectile-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
                    const throwDir = currentPrefix.toLowerCase().startsWith('wl') ? 'left' : 'right';
                    const projectileUrl = `/?projectile=true&flight=${encodeURIComponent(JSON.stringify(flightPaths))}&impact=${encodeURIComponent(JSON.stringify(impactPaths || []))}&startX=${startX}&startY=${startY}&landY=${taskbarTop}&scale=${scale}&fps=${fps}&smoothing=${smoothing}&dir=${throwDir}`;

                    new WebviewWindow(windowLabel, {
                        url: projectileUrl,
                        width: Math.round(50 * scale),
                        height: Math.round(50 * scale),
                        x: Math.round(startX),
                        y: Math.round(startY),
                        transparent: true,
                        decorations: false,
                        shadow: false,
                        alwaysOnTop: true,
                        skipTaskbar: true,
                        visible: false,
                    });
                } catch (e) {
                    console.error("Failed to launch projectile:", e);
                }
            };
            launchProjectile();
        }
    }, [currentPrefix, character, scale, taskbarTop, throwProb]);

    const handleImageLoad = async (e: React.SyntheticEvent<HTMLImageElement>) => {
        try {
            const img = e.currentTarget;
            const appWindow = getCurrentWindow();
            const scaledWidth = img.naturalWidth * scale;
            const scaledHeight = img.naturalHeight * scale;
            scaledWidthRef.current = scaledWidth;
            scaledHeightRef.current = scaledHeight;

            await appWindow.setSize(new PhysicalSize(Math.round(scaledWidth), Math.round(scaledHeight)));
            if (taskbarTop > 0 && posRef.current) {
                const newY = taskbarTop - scaledHeight;
                posRef.current.y = newY;
                await appWindow.setPosition(new PhysicalPosition(Math.round(posRef.current.x), Math.round(newY)));
            }
        } catch (err) {
            console.error("Failed to resize/reposition window:", err);
        }
    };

    const handleContextMenu = async (e: React.MouseEvent) => {
        e.preventDefault();
        const url = new URL(window.location.href);
        const cn = url.searchParams.get("name");
        if (cn) {
            try {
                const { emit } = await import('@tauri-apps/api/event');
                await emit('mascot-closed', { charName: cn });
            } catch (err) {
                console.error("Failed to emit close event", err);
            }
        }
        await getCurrentWindow().close();
    };

    const currentFramePath = character?.animations[currentPrefix]?.[currentIndex];

    const imageStyle: React.CSSProperties = {
        imageRendering: smoothing ? 'auto' : 'pixelated'
    };

    return (
        <div className="mascot-window-container" onContextMenu={handleContextMenu}>
            {currentFramePath && (
                (() => {
                    const src = convertFileSrc(currentFramePath);
                    console.log("MascotWindow: Converted Path:", {
                        original: currentFramePath,
                        converted: src
                    });
                    return (
                        <img
                            src={src}
                            alt={`${character?.name} frame`}
                            className="mascot-image"
                            style={imageStyle}
                            onLoad={handleImageLoad}
                        />
                    );
                })()
            )}
        </div>
    );
};

export default MascotWindow;
