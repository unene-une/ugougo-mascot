import { useEffect, useState, useRef } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow, PhysicalPosition } from '@tauri-apps/api/window';
import "../App.css";

export const ProjectileWindow = () => {
    const [impactPaths, setImpactPaths] = useState<string[]>([]);
    const [currentIndex, setCurrentIndex] = useState(0);
    const [currentPaths, setCurrentPaths] = useState<string[]>([]);
    const [isImpact, setIsImpact] = useState(false);
    const [fps, setFps] = useState(3);
    const [smoothing, setSmoothing] = useState(true);

    const posRef = useRef({ x: 0, y: 0 });
    const velocityRef = useRef({ vx: 0, vy: 0 });
    const landYRef = useRef(0);
    const scaleRef = useRef(1);
    const imgHeightRef = useRef(50);
    const isImpactRef = useRef(false); // stateのref影法（handleImageLoad内で参照用）

    const handleImageLoad = async (e: React.SyntheticEvent<HTMLImageElement>) => {
        try {
            const img = e.currentTarget;
            const w = img.naturalWidth * scaleRef.current;
            const h = img.naturalHeight * scaleRef.current;
            imgHeightRef.current = h;
            const win = getCurrentWindow();
            await win.setSize(
                new (await import('@tauri-apps/api/window')).PhysicalSize(Math.round(w), Math.round(h))
            );
            // 既に着地済みなら実際の画像高で下端をタスクバーに合わせる
            if (isImpactRef.current) {
                const snapY = landYRef.current - h;
                posRef.current.y = snapY;
                await win.setPosition(
                    new (await import('@tauri-apps/api/window')).PhysicalPosition(Math.round(posRef.current.x), Math.round(snapY))
                );
            }
        } catch (err) {
            console.error("Projectile resize error:", err);
        }
    };

    // 1. ウィンドウ初期化
    useEffect(() => {
        let unlisten: () => void;
        const setupWindow = async () => {
            try {
                const appWindow = getCurrentWindow();

                // 基本プロパティ
                await appWindow.setIgnoreCursorEvents(true);
                await appWindow.setSkipTaskbar(true);

                // Rust側から安全に表示 (SW_SHOWNOACTIVATE)
                await invoke("init_mascot_window");

                // 全画面変化のイベントリスナー
                unlisten = await listen<boolean>("fullscreen-changed", async (event) => {
                    const isFullscreen = event.payload;
                    await getCurrentWindow().setAlwaysOnTop(!isFullscreen);
                });
            } catch (e) {
                console.error("ProjectileWindow: Failed to setup window:", e);
            }
        };
        setupWindow();
        return () => {
            if (unlisten) unlisten();
        };
    }, []);

    // 2. URLパラメータからのデータ初期化
    useEffect(() => {
        const url = new URL(window.location.href);
        const pathsB = JSON.parse(decodeURIComponent(url.searchParams.get("flight") || "[]"));
        const pathsBB = JSON.parse(decodeURIComponent(url.searchParams.get("impact") || "[]"));
        const startX = parseFloat(url.searchParams.get("startX") || "0");
        const startY = parseFloat(url.searchParams.get("startY") || "0");
        const landY = parseFloat(url.searchParams.get("landY") || "0");
        const s = parseFloat(url.searchParams.get("scale") || "1");
        const d = (url.searchParams.get("dir") || "right") as "left" | "right";
        const parsedFps = parseInt(url.searchParams.get("fps") || "3");
        if (parsedFps) setFps(parsedFps);

        const parsedSmoothing = url.searchParams.get("smoothing") !== "false";
        setSmoothing(parsedSmoothing);

        setImpactPaths(pathsBB);
        setCurrentPaths(pathsB);

        posRef.current = { x: startX, y: startY };
        landYRef.current = landY;
        scaleRef.current = s;

        // 初速（放物線）: ベースの速度を上げ、小さすぎるスケールでも最低限の飛距離が出るように調整
        const minScale = Math.max(s, 0.4); // 小さすぎても最低限の初速を確保
        velocityRef.current = {
            vx: (d === "left" ? -8 : 8) * minScale,
            vy: -12 * minScale // 上方向に打ち上げ
        };

        // 安全装置（10秒で消滅）
        const timer = setTimeout(() => {
            getCurrentWindow().close();
        }, 10000);
        return () => clearTimeout(timer);
    }, []);

    // 3. アニメーション制御
    useEffect(() => {
        if (currentPaths.length === 0) return;
        const interval = setInterval(() => {
            setCurrentIndex((prev) => (prev + 1) % currentPaths.length);
        }, 1000 / fps);
        return () => clearInterval(interval);
    }, [currentPaths, fps]);

    // 4. 物理演算（移動）
    useEffect(() => {
        let isCancelled = false;
        let isPending = false;
        const PHYS_INTERVAL_MS = 16;
        let lastTime = performance.now();

        const safeClose = () => {
            try { getCurrentWindow().close(); } catch (_e) { /* 既に閉じていれば無視 */ }
        };

        const tick = async () => {
            if (isCancelled || isImpact || isPending) return;

            const now = performance.now();
            let dt = (now - lastTime) / 16.66;
            lastTime = now;
            if (dt <= 0) dt = 0.01;
            if (dt > 3.0) dt = 3.0;

            const minScale = Math.max(scaleRef.current, 0.4);
            velocityRef.current.vy += (0.6 * minScale) * dt;
            posRef.current.x += velocityRef.current.vx * dt;
            posRef.current.y += velocityRef.current.vy * dt;

            const currentHeight = imgHeightRef.current;
            if (velocityRef.current.vy > 0 && posRef.current.y > landYRef.current - currentHeight) {
                posRef.current.y = landYRef.current - currentHeight;
                isImpactRef.current = true;
                setIsImpact(true);

                try {
                    await getCurrentWindow().setPosition(new PhysicalPosition(Math.round(posRef.current.x), Math.round(posRef.current.y)));
                } catch (_e) { /* 無視 */ }

                if (impactPaths.length > 0) {
                    setTimeout(() => {
                        setCurrentPaths(impactPaths);
                        setCurrentIndex(0);
                        const animationDuration = (1000 / fps) * impactPaths.length;
                        setTimeout(safeClose, animationDuration + 200);
                    }, 300);
                } else {
                    setTimeout(safeClose, 500);
                }
                return;
            }

            isPending = true;
            try {
                if (isCancelled) return;
                await getCurrentWindow().setPosition(new PhysicalPosition(Math.round(posRef.current.x), Math.round(posRef.current.y)));
            } catch (_e) {
                isCancelled = true;
            } finally {
                isPending = false;
            }
        };

        const timerId = setInterval(tick, PHYS_INTERVAL_MS);
        return () => {
            isCancelled = true;
            clearInterval(timerId);
        };
    }, [isImpact, impactPaths, fps]);

    const currentImgPath = currentPaths[currentIndex];
    const imageStyle: React.CSSProperties = {
        imageRendering: smoothing ? 'auto' : 'pixelated'
    };

    return (
        <div className="projectile-window-container">
            {currentImgPath && (
                <img
                    src={convertFileSrc(currentImgPath)}
                    alt="projectile"
                    className="mascot-image"
                    style={imageStyle}
                    onLoad={handleImageLoad}
                />
            )}
        </div>
    );
};

export default ProjectileWindow;
