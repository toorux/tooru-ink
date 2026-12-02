/**
 * 树叶、花瓣等物体飘落动画（Canvas 2D + requestAnimationFrame 物理模拟）
 * @author Tooru(x)
 * @description My website: https://tooru.ink
 */

/**
 * 全局共享风场：让 WebGL 森林摇曳与落叶飘落同步响应同一阵风
 */
class ForestWind {
    private static startTime: number = performance.now();
    private static seed: number = Math.random() * Math.PI * 2;

    static getElapsed(): number {
        return (performance.now() - ForestWind.startTime) / 1000;
    }

    /**
     * 返回当前全局阵风强度（大致在 [-0.4, 1.8] 范围缓慢波动）
     */
    static getGlobalGust(t: number = ForestWind.getElapsed()): number {
        const s = ForestWind.seed;
        const base = 0.55;
        const slowWave = Math.sin(t * 0.24 + s) * 0.45;
        const midWave = Math.sin(t * 0.57 + s * 1.7) * 0.28;
        // 偶尔出现的柔和阵风脉冲
        const gustPulse = Math.pow(Math.max(0, Math.sin(t * 0.16 + s * 0.6)), 3) * 0.55;
        return base + slowWave + midWave + gustPulse;
    }

    /**
     * 返回某空间位置的局部风场值（带水平风浪推进与空间湍流）
     */
    static sample(t: number, x: number, y: number): number {
        const s = ForestWind.seed;
        const global = ForestWind.getGlobalGust(t);
        const eddy1 = Math.sin(t * 0.43 - x * 0.0028 + y * 0.0018 + s) * 0.42;
        const eddy2 = Math.cos(t * 0.81 - x * 0.0017 + y * 0.0033 + s * 1.7) * 0.22;
        return global + eddy1 + eddy2;
    }
}

class FallItem {
    path: string
    width?: number
    height?: number
    isPx: boolean
    dir?: number

    constructor(path: string, width?: number | null, height?: number | null, isPx?: boolean, dir?: number) {
        this.path = path;
        this.width = width === null ? undefined : width;
        this.height = height === null ? undefined : height;
        this.isPx = isPx === true;
        this.dir = dir;

        if (!width && !height) {
            this.width = 1;
            this.isPx = false;
        }
    }
}

interface SpriteEntry {
    item: FallItem;
    canvas: HTMLCanvasElement;
    aspect: number; // height / width
}

interface FallOptions {
    /**
     * 可选：锚定生成区域的元素（如画幅卡片 #mori）。
     * 仅从该元素顶部内侧生成并裁剪顶边以上区域，左/右/底边允许自由飘出画幅之外。
     */
    spawnBoundsEl?: HTMLElement | null;
    /** 每次越界后进入静默冷却的随机时长区间（秒），用于极稀疏层 */
    respawnDelayRange?: [number, number];
    /** 初始加载时的随机延迟区间（秒） */
    initialDelayRange?: [number, number];
    /** 为 true 时不按屏幕宽度缩减粒子槽位数 */
    fixedDensity?: boolean;
}

interface LeafParticle {
    spriteIndex: number;
    x: number;
    y: number;
    scale: number;
    baseVy: number;
    swayPhase: number;
    swayFreq: number;
    swayAmp: number;
    swayPhase2: number;
    swayFreq2: number;
    swayAmp2: number;
    driftX: number;
    driftTargetX: number;
    driftTimer: number;
    rotZ: number;
    spinVel: number;
    spinTarget: number;
    flipAngle: number;
    flipVel: number;
    flipTargetVel: number;
    flipTimer: number;
    flipAxis: number;
    isGlider: boolean;
    windSensitivity: number;
    alpha: number;
    dir: number;
    cooldown: number;
}

class Fall {
    container: HTMLElement
    items: FallItem[]
    density: number
    speed: number
    private options: FallOptions

    private canvas: HTMLCanvasElement
    private ctx: CanvasRenderingContext2D | null
    private cw: number = 0
    private ch: number = 0
    private dpr: number = 1

    private sprites: SpriteEntry[] = []
    private particles: LeafParticle[] = []

    private rafId: number | null = null
    private lastTime: number = 0
    private elapsed: number = 0
    private windSeed: number
    private destroyed: boolean = false

    private resizeObserver: ResizeObserver | null = null
    private onWindowResize: () => void
    private onVisibilityChange: () => void

    private static imageCache: Map<string, Promise<HTMLImageElement>> = new Map()

    static random(min: number, max: number) {
        return Math.floor(Math.random() * (max - min + 1) + min);
    }

    static randomFloat(min: number, max: number) {
        return Math.random() * (max - min) + min;
    }

    private static loadImage(path: string): Promise<HTMLImageElement> {
        const cached = Fall.imageCache.get(path);
        if (cached) {
            return cached;
        }
        const promise = new Promise<HTMLImageElement>((resolve, reject) => {
            const img = new Image();
            img.decoding = "async";
            img.onload = () => resolve(img);
            img.onerror = (err) => reject(err);
            img.src = path;
        });
        Fall.imageCache.set(path, promise);
        return promise;
    }

    constructor(container: HTMLElement, items: FallItem[], density?: number, speed?: number, options?: FallOptions) {
        this.container = container;
        this.items = items;
        this.density = density || 20;
        this.speed = speed || 5;
        this.options = options || {};
        this.windSeed = Fall.randomFloat(0, Math.PI * 2);

        this.canvas = document.createElement("canvas");
        this.canvas.style.position = "absolute";
        this.canvas.style.top = "0";
        this.canvas.style.left = "0";
        this.canvas.style.width = "100%";
        this.canvas.style.height = "100%";
        this.canvas.style.display = "block";
        this.canvas.style.pointerEvents = "none";
        this.container.appendChild(this.canvas);
        this.ctx = this.canvas.getContext("2d");

        this.updateCanvasSize();

        this.onWindowResize = () => this.updateCanvasSize();
        this.onVisibilityChange = () => {
            if (!document.hidden) {
                this.lastTime = performance.now();
            }
        };

        if (typeof ResizeObserver !== "undefined") {
            this.resizeObserver = new ResizeObserver(() => this.updateCanvasSize());
            this.resizeObserver.observe(this.container);
        } else {
            window.addEventListener("resize", this.onWindowResize, { passive: true });
        }
        document.addEventListener("visibilitychange", this.onVisibilityChange);

        this.initSpritesAndStart();
    }

    private updateCanvasSize() {
        const rect = this.container.getBoundingClientRect();
        const w = Math.max(1, Math.round(rect.width || this.container.offsetWidth || window.innerWidth));
        const h = Math.max(1, Math.round(rect.height || this.container.offsetHeight || window.innerHeight));
        const dpr = Math.min(window.devicePixelRatio || 1, 2);

        if (w === this.cw && h === this.ch && dpr === this.dpr) {
            return;
        }

        const prevW = this.cw;
        const prevH = this.ch;
        this.cw = w;
        this.ch = h;
        this.dpr = dpr;

        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);

        if (this.ctx) {
            this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }

        // Keep existing particles proportionally distributed on resize
        if (prevW > 0 && prevH > 0 && this.particles.length > 0) {
            const sx = w / prevW;
            const sy = h / prevH;
            for (const p of this.particles) {
                p.x *= sx;
                p.y *= sy;
            }
            this.syncParticleDensity();
        }
    }

    /**
     * 按容器宽度按比例调节落叶数量（桌面端 >=1000px 保持 100%，移动端窄屏自动按面积缩减，既防拥挤又省电）
     */
    private getEffectiveDensity(): number {
        if (this.options.fixedDensity) {
            return Math.max(1, this.density);
        }
        const factor = Math.max(0.38, Math.min(1.0, this.cw / 1000));
        return Math.max(3, Math.round(this.density * factor));
    }

    private getSpawnRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } | null {
        const el = this.options.spawnBoundsEl;
        if (!el) {
            return null;
        }
        const containerRect = this.container.getBoundingClientRect();
        const boundsRect = el.getBoundingClientRect();
        return {
            left: boundsRect.left - containerRect.left,
            top: boundsRect.top - containerRect.top,
            right: boundsRect.right - containerRect.left,
            bottom: boundsRect.bottom - containerRect.top,
            width: boundsRect.width,
            height: boundsRect.height,
        };
    }

    private placeParticleAtSpawnTop(p: LeafParticle) {
        const rect = this.getSpawnRect();
        if (!rect || rect.width <= 0) {
            return;
        }
        const sprite = this.sprites[p.spriteIndex];
        const baseSize = this.computeBaseDrawSize(sprite.item, sprite.aspect);
        const maxDim = Math.max(baseSize.w, baseSize.h) * p.scale;
        const cornerPad = Math.min(34, rect.width * 0.12);
        p.x = Fall.randomFloat(rect.left + cornerPad, rect.right - cornerPad);
        // 严格位于卡片顶边上方一点点（顶边以上被 clip 裁剪不可见），确保向下自然从卡片顶部内侧飘出
        p.y = rect.top - maxDim * 0.62;
    }

    private syncParticleDensity() {
        if (this.sprites.length === 0) {
            return;
        }
        const target = this.getEffectiveDensity();
        while (this.particles.length > target) {
            this.particles.pop();
        }
        while (this.particles.length < target) {
            this.particles.push(this.createParticle(true));
        }
    }

    private async initSpritesAndStart() {
        const entries = await Promise.all(
            this.items.map(async (item): Promise<SpriteEntry | null> => {
                try {
                    const img = await Fall.loadImage(item.path);
                    return this.rasterizeSprite(item, img);
                } catch {
                    return null;
                }
            })
        );

        if (this.destroyed) {
            return;
        }

        this.sprites = entries.filter((e): e is SpriteEntry => e !== null);
        if (this.sprites.length === 0) {
            return;
        }

        this.particles = [];
        const initialCount = this.getEffectiveDensity();
        for (let i = 0; i < initialCount; i++) {
            this.particles.push(this.createParticle(true));
        }

        this.lastTime = performance.now();
        this.tick(this.lastTime);
    }

    /**
     * 将大体积 SVG 或高清 PNG 预先光栅化为离屏位图，避免每帧重复解析矢量路径
     */
    private rasterizeSprite(item: FallItem, img: HTMLImageElement): SpriteEntry {
        const natW = img.naturalWidth || 64;
        const natH = img.naturalHeight || 64;
        const aspect = natH / natW;

        const targetSize = this.computeBaseDrawSize(item, aspect);
        const renderScale = Math.max(2, this.dpr * 1.5);
        const maxDim = 160;
        let offW = Math.max(32, Math.min(maxDim, Math.ceil(targetSize.w * renderScale)));
        let offH = Math.max(32, Math.min(maxDim, Math.ceil(offW * aspect)));
        if (offH > maxDim) {
            offH = maxDim;
            offW = Math.max(32, Math.ceil(offH / aspect));
        }

        const offCanvas = document.createElement("canvas");
        offCanvas.width = offW;
        offCanvas.height = offH;
        const offCtx = offCanvas.getContext("2d");
        if (offCtx) {
            offCtx.imageSmoothingEnabled = true;
            offCtx.drawImage(img, 0, 0, offW, offH);
        }

        return {
            item,
            canvas: offCanvas,
            aspect,
        };
    }

    private computeBaseDrawSize(item: FallItem, aspect: number): { w: number; h: number } {
        let w: number | undefined;
        let h: number | undefined;

        if (item.width !== undefined) {
            w = item.isPx ? item.width : (item.width / 100) * this.cw;
        }
        if (item.height !== undefined) {
            h = item.isPx ? item.height : (item.height / 100) * this.ch;
        }

        if (w !== undefined && h === undefined) {
            h = w * aspect;
        } else if (h !== undefined && w === undefined) {
            w = h / aspect;
        } else if (w === undefined && h === undefined) {
            w = 16;
            h = 16 * aspect;
        }

        return { w: w as number, h: h as number };
    }

    private getWind(t: number, dir: number, x: number = 0, y: number = 0): number {
        const speedFactor = 5 / Math.max(0.5, this.speed);
        const sharedT = ForestWind.getElapsed();
        const field = ForestWind.sample(sharedT, x, y);
        return dir * field * 19 * speedFactor;
    }

    private createParticle(isInit: boolean): LeafParticle {
        const spriteIndex = Fall.random(0, this.sprites.length - 1);
        const sprite = this.sprites[spriteIndex];
        const size = this.computeBaseDrawSize(sprite.item, sprite.aspect);
        const scale = Fall.randomFloat(0.65, 1.25);
        const drawW = size.w * scale;
        const drawH = size.h * scale;

        // 兼容原 speed 语义：speed 越小越快，默认 5 对应舒缓自然的下落速度
        const speedFactor = 5 / Math.max(0.5, this.speed);
        const heightNorm = Math.max(0.75, Math.min(1.4, this.ch / 900));
        const baseVy = Fall.randomFloat(18, 33) * speedFactor * heightNorm * (0.85 + 0.3 * scale);

        const dir = sprite.item.dir !== undefined ? sprite.item.dir : 0.65;
        const currentWind = this.getWind(this.elapsed, dir, this.cw * 0.5, this.ch * 0.5);
        const spawnRect = this.getSpawnRect();

        let x: number;
        let y: number;
        let cooldown = 0;
        if (spawnRect && spawnRect.width > 0) {
            const maxDim = Math.max(drawW, drawH);
            const cornerPad = Math.min(34, spawnRect.width * 0.12);
            x = Fall.randomFloat(spawnRect.left + cornerPad, spawnRect.right - cornerPad);
            y = spawnRect.top - maxDim * 0.62;
            if (isInit && this.options.initialDelayRange) {
                cooldown = Fall.randomFloat(this.options.initialDelayRange[0], this.options.initialDelayRange[1]);
            } else if (!isInit && this.options.respawnDelayRange) {
                cooldown = Fall.randomFloat(this.options.respawnDelayRange[0], this.options.respawnDelayRange[1]);
            }
        } else if (isInit) {
            // 初始将部分树叶分布在屏幕上方视野外，随时间自然飘入，避免首屏过于密集
            x = Fall.randomFloat(-drawW, this.cw + drawW);
            y = Fall.randomFloat(-this.ch * 0.85, this.ch * 0.95);
        } else {
            // 有风时部分树叶从上风侧边缘飘入，避免迎风角落留白
            const spawnFromSide = Math.abs(currentWind) > 5 && Math.random() < 0.28;
            if (spawnFromSide) {
                x = currentWind > 0 ? -drawW - Fall.randomFloat(5, 40) : this.cw + drawW + Fall.randomFloat(5, 40);
                y = Fall.randomFloat(-drawH, this.ch * 0.72);
            } else {
                const windOffset = -currentWind * 2.5;
                const minX = Math.min(-drawW, windOffset - this.cw * 0.15);
                const maxX = Math.max(this.cw + drawW, this.cw + windOffset + this.cw * 0.15);
                x = Fall.randomFloat(minX, maxX);
                y = -drawH - Fall.randomFloat(10, 90);
            }
        }

        // 约 55% 的树叶偏滑翔/轻摇，45% 偏不规则翻滚，打破统一节奏
        const isGlider = Math.random() < 0.55;
        const initFlipVel = isGlider
            ? Fall.randomFloat(-0.35, 0.35)
            : Fall.randomFloat(-1.1, 1.1);

        return {
            spriteIndex,
            x,
            y,
            scale,
            baseVy,
            swayPhase: Fall.randomFloat(0, Math.PI * 2),
            swayFreq: Fall.randomFloat(0.35, 0.95),
            swayAmp: Fall.randomFloat(8, 22) * speedFactor,
            swayPhase2: Fall.randomFloat(0, Math.PI * 2),
            swayFreq2: Fall.randomFloat(0.75, 1.65),
            swayAmp2: Fall.randomFloat(3, 10) * speedFactor,
            driftX: Fall.randomFloat(-6, 6) * speedFactor,
            driftTargetX: Fall.randomFloat(-10, 10) * speedFactor,
            driftTimer: Fall.randomFloat(0.8, 3.2),
            rotZ: Fall.randomFloat(0, Math.PI * 2),
            spinVel: Fall.randomFloat(-0.35, 0.35) * speedFactor,
            spinTarget: Fall.randomFloat(-0.4, 0.4) * speedFactor,
            flipAngle: Fall.randomFloat(0, Math.PI * 2),
            flipVel: initFlipVel,
            flipTargetVel: initFlipVel,
            flipTimer: Fall.randomFloat(0.6, 3.5),
            flipAxis: Fall.randomFloat(0, Math.PI),
            isGlider,
            windSensitivity: Fall.randomFloat(0.65, 1.4),
            alpha: Fall.randomFloat(0.78, 1.0),
            dir,
            cooldown,
        };
    }

    private resetParticle(p: LeafParticle) {
        const next = this.createParticle(false);
        p.spriteIndex = next.spriteIndex;
        p.x = next.x;
        p.y = next.y;
        p.scale = next.scale;
        p.baseVy = next.baseVy;
        p.swayPhase = next.swayPhase;
        p.swayFreq = next.swayFreq;
        p.swayAmp = next.swayAmp;
        p.swayPhase2 = next.swayPhase2;
        p.swayFreq2 = next.swayFreq2;
        p.swayAmp2 = next.swayAmp2;
        p.driftX = next.driftX;
        p.driftTargetX = next.driftTargetX;
        p.driftTimer = next.driftTimer;
        p.rotZ = next.rotZ;
        p.spinVel = next.spinVel;
        p.spinTarget = next.spinTarget;
        p.flipAngle = next.flipAngle;
        p.flipVel = next.flipVel;
        p.flipTargetVel = next.flipTargetVel;
        p.flipTimer = next.flipTimer;
        p.flipAxis = next.flipAxis;
        p.isGlider = next.isGlider;
        p.windSensitivity = next.windSensitivity;
        p.alpha = next.alpha;
        p.dir = next.dir;
        p.cooldown = next.cooldown;
    }

    private tick = (now: number) => {
        if (this.destroyed) {
            return;
        }
        this.rafId = requestAnimationFrame(this.tick);

        if (document.hidden || !this.ctx || this.cw <= 0 || this.ch <= 0) {
            this.lastTime = now;
            return;
        }

        // 限制单帧最大 dt（50ms），避免切后台回来或瞬时卡顿导致树叶瞬移
        const dt = Math.min(Math.max((now - this.lastTime) / 1000, 0), 0.05);
        this.lastTime = now;
        this.elapsed += dt;

        const ctx = this.ctx;
        ctx.clearRect(0, 0, this.cw, this.ch);

        // 若配置了 spawnBoundsEl，则只裁剪其顶边以上区域：确保树叶从画幅顶部出现，但左/右/底边可自由飘出卡片外
        const spawnBounds = this.getSpawnRect();
        if (spawnBounds) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, spawnBounds.top, this.cw, Math.max(0, this.ch - spawnBounds.top));
            ctx.clip();
        }

        const marginX = Math.max(80, this.cw * 0.18);
        const marginBottom = Math.max(60, this.ch * 0.12);
        const speedFactor = 5 / Math.max(0.5, this.speed);

        for (let i = 0; i < this.particles.length; i++) {
            const p = this.particles[i];
            if (p.cooldown > 0) {
                p.cooldown -= dt;
                if (p.cooldown <= 0) {
                    p.cooldown = 0;
                    this.placeParticleAtSpawnTop(p);
                }
                continue;
            }
            const sprite = this.sprites[p.spriteIndex];
            const baseSize = this.computeBaseDrawSize(sprite.item, sprite.aspect);
            const drawW = baseSize.w * p.scale;
            const drawH = baseSize.h * p.scale;

            // 1. 不规则横向漂移与自转目标（每隔随机时间平滑切换一次气流状态）
            p.driftTimer -= dt;
            if (p.driftTimer <= 0) {
                p.driftTimer = Fall.randomFloat(1.4, 4.2);
                p.driftTargetX = Fall.randomFloat(-14, 14) * speedFactor;
                p.spinTarget = Fall.randomFloat(-0.45, 0.45) * speedFactor;
            }
            const smoothK = 1 - Math.exp(-1.4 * dt);
            p.driftX += (p.driftTargetX - p.driftX) * smoothK;
            p.spinVel += (p.spinTarget - p.spinVel) * smoothK;

            // 2. 非周期 3D 翻转动力学：随机间隔触发停顿滑翔、轻摇或遇风翻面
            p.flipTimer -= dt;
            if (p.flipTimer <= 0) {
                p.flipTimer = Fall.randomFloat(1.0, 3.8);
                const r = Math.random();
                if (p.isGlider) {
                    if (r < 0.55) {
                        // 舒缓停顿/微倾滑翔
                        p.flipTargetVel = Fall.randomFloat(-0.22, 0.22);
                    } else if (r < 0.85) {
                        // 轻轻摇摆
                        p.flipTargetVel = Fall.randomFloat(-0.65, 0.65);
                    } else {
                        // 偶尔被气流掀翻一次
                        p.flipTargetVel = (Math.random() < 0.5 ? -1 : 1) * Fall.randomFloat(0.9, 1.5);
                    }
                } else {
                    if (r < 0.3) {
                        // 短暂停顿展平
                        p.flipTargetVel = Fall.randomFloat(-0.18, 0.18);
                    } else {
                        // 不规则翻滚（速度与方向随机变化）
                        p.flipTargetVel = (Math.random() < 0.5 ? -1 : 1) * Fall.randomFloat(0.45, 1.55);
                    }
                }
            }
            const flipSmoothK = 1 - Math.exp(-1.8 * dt);
            p.flipVel += (p.flipTargetVel - p.flipVel) * flipSmoothK;
            // 叶片展开迎风面大时空气阻尼略大，侧身时略快，避免匀速感
            const flatResistance = 0.65 + 0.55 * Math.abs(Math.sin(p.flipAngle));
            p.flipAngle += p.flipVel * flatResistance * dt;

            // 3. 双谐波摆动 + 空间湍流风场
            p.swayPhase += p.swayFreq * dt;
            p.swayPhase2 += p.swayFreq2 * dt;

            const wind = this.getWind(this.elapsed, p.dir, p.x, p.y) * p.windSensitivity;
            const swayCos = Math.cos(p.swayPhase);
            const swaySin = Math.sin(p.swayPhase);
            const sway2 = Math.cos(p.swayPhase2) * p.swayAmp2;
            const vx = wind + swayCos * p.swayAmp + sway2 + p.driftX;

            // 空气阻力与叶片姿态耦合：叶片展平或摆到折返点时下落更慢，侧切空气时略快
            const rawFlip = Math.cos(p.flipAngle);
            const postureFactor = 1.12 - 0.26 * Math.abs(rawFlip);
            const liftFactor = 0.76 + 0.24 * swayCos * swayCos;
            const vy = p.baseVy * liftFactor * postureFactor;

            p.x += vx * dt;
            p.y += vy * dt;

            // 平面旋转随摆动与气流自然偏转
            p.rotZ += p.spinVel * dt;
            const displayRot = p.rotZ + swaySin * 0.28;

            // 越界后原地复用粒子对象（零 DOM 增删、零 GC 抖动）
            if (p.y > this.ch + marginBottom || p.x < -marginX || p.x > this.cw + marginX) {
                this.resetParticle(p);
                continue;
            }

            // 沿叶片独立倾斜轴做 3D 翻面投影缩放，避免所有树叶都只沿水平轴压扁
            const scaleY = Math.abs(rawFlip) < 0.08 ? (rawFlip >= 0 ? 0.08 : -0.08) : rawFlip;
            const edgeAlpha = p.alpha * (0.76 + 0.24 * Math.abs(rawFlip));

            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.rotate(displayRot);
            ctx.rotate(p.flipAxis);
            ctx.scale(1, scaleY);
            ctx.rotate(-p.flipAxis);
            ctx.globalAlpha = edgeAlpha;
            ctx.drawImage(sprite.canvas, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
            ctx.restore();
        }

        if (spawnBounds) {
            ctx.restore();
        }
    }

    destroy() {
        this.destroyed = true;
        if (this.rafId !== null) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
        if (this.resizeObserver) {
            this.resizeObserver.disconnect();
            this.resizeObserver = null;
        } else {
            window.removeEventListener("resize", this.onWindowResize);
        }
        document.removeEventListener("visibilitychange", this.onVisibilityChange);
        if (this.canvas.parentNode === this.container) {
            this.container.removeChild(this.canvas);
        }
    }
}
