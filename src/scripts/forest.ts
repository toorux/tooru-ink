/**
 * WebGL 柔体风吹无限森林渲染器 + 惯性鼠标视差（无 Parallax.js 依赖）
 * - 自动从 tree1.svg / tree2.svg 提取单棵树剪影，按远/中/近三层无限滚动并随机生成新树
 * - 树干/灌木以底部为根（位移为 0），按高度幂次柔体弯曲，与 ForestWind 实时风场联动
 * - 鼠标视差带柔和惯性阻尼，鼠标离开窗口后保持当前视角不突兀归位
 */

interface RepeatingLayerConfig {
    src: string;
    mode: "shrub" | "light";
    beamIndices?: number[]; // mode="light" 时挑选的子光束索引，实现光柱分层穿插树林
    fogAmount?: number;     // mode="shrub" 时向背景暗蓝色压暗的程度 (0~1)，越深越暗
    opacity: number;
    depth: number;         // 景深权重（近大远小，统一控制视差与滚动速度）
    scrollSpeed: number;   // 无限滚动速度（屏幕宽度/秒）
    scaleY: number;        // 相对容器高度的比例
    anchorBottom?: number; // 距离底部的归一化偏移
    offsetX?: number;      // 初始水平偏移
    blur?: number;         // 预烘焙模糊像素
    bendAmp: number;
    bendPower?: number;
    swayFreq: number;
    waveFreq: number;
    flutter: number;
    phase: number;
}

interface TreeSourceSpec {
    src: string;
    weight: number;        // 抽选权重
    indices?: number[];    // 可选：仅选用该 SVG 中的部分子树索引
    alpha?: number;        // 可选：该素材在此层的透明度修正（平衡 tree1 的 0.3 与 tree2 的 1.0）
}

interface TyndallConfig {
    count: number;       // 该层维护的独立光束槽位数
    opacity: number;     // 峰值亮度（随深度递减）
    topWidthMin: number; // 光束在树隙处的最小半宽（相对画幅高度）
    topWidthMax: number; // 光束在树隙处的最大半宽
    spread: number;      // 向下锥形扩散倍数
    dofBlur: number;     // 景深虚化度 (0=清晰, 1=重虚化)
}

interface TyndallRay {
    x: number;          // 屏幕归一化 X（与所属层树木同速滚动）
    topY: number;       // 锚定在该层树梢下方（严格不高于树冠）
    topWidth: number;
    botWidth: number;
    phase: number;
    age: number;        // 当前周期已流逝时间（<0 表示静默冷却中）
    duration: number;   // 单次缓缓出现→停留→消散总时长
}

interface TreeBandConfig {
    sources: TreeSourceSpec[]; // 支持按权重混合偏绿(tree2.svg)与偏蓝(tree1.svg)素材
    tyndall?: TyndallConfig;   // 仅第 3~6 层配置，前两层绝不挂光束
    opacity: number;
    depth: number;         // 景深权重（近大远小）
    scrollSpeed: number;   // 无限滚动速度（屏幕宽度/秒）
    scaleYMin: number;     // 该层树高下限（相对容器高度）
    scaleYMax: number;     // 该层树高上限
    tallChance?: number;   // 可选：偶尔生成一棵顶天高树的概率 (0~1)
    tallScaleMin?: number; // 偶发顶天树高度下限
    tallScaleMax?: number; // 偶发顶天树高度上限
    gapMin: number;        // 相邻两棵树最小间距（相对屏幕宽度）
    gapMax: number;        // 相邻两棵树最大间距
    avoidOverlap?: number; // 与邻近树林层的水平中心最小避让距离（屏幕宽度比例）
    anchorBottom: number;  // 底部锚点偏移
    blur: number;          // 预烘焙模糊像素
    bendAmp: number;
    bendPower: number;
    swayFreq: number;
}

interface TreeSprite {
    texture: WebGLTexture;
    aspect: number; // width / height
    weight: number; // 加权随机抽选权重
    alpha: number;  // 素材透明度系数
}

interface TreeInstance {
    spriteIndex: number;
    x: number;          // 屏幕归一化 X（左边缘）
    scaleY: number;     // 树高（相对容器高度）
    scaleXMul: number;  // 宽度随机微调系数
    flipX: number;      // 1 或 -1（随机镜像）
    lean: number;       // 树干自然微倾（根部固定、树梢轻斜，进一步打破重复感）
    opacityMul: number; // 透明度微调
    bendMul: number;    // 柔韧度微调
    swayMul: number;    // 自身摇曳频率微调
    phase: number;      // 独立相位
    bottomJitter: number;
}

interface BakedRepeatingLayer {
    config: RepeatingLayerConfig;
    texture: WebGLTexture;
    aspect: number;
}

interface BakedTreeBand {
    config: TreeBandConfig;
    sprites: TreeSprite[];
    trees: TreeInstance[];
    rays: TyndallRay[];
}

interface DomParallaxTarget {
    el: HTMLElement;
    depthX: number;
    depthY: number;
    floatAmp: number;
    floatFreq: number;
    floatPhase: number;
}

class ForestParallax {
    private targetX: number = 0;
    private targetY: number = 0;
    public x: number = 0;
    public y: number = 0;
    private elapsed: number = 0;
    private domTargets: DomParallaxTarget[] = [];
    private onPointerMove: (e: PointerEvent) => void;

    constructor() {
        this.onPointerMove = (e: PointerEvent) => {
            const w = window.innerWidth || 1;
            const h = window.innerHeight || 1;
            this.targetX = (e.clientX / w - 0.5) * 2;
            this.targetY = (e.clientY / h - 0.5) * 2;
        };
        // 仅监听移动，不在 pointerleave 时归位，鼠标移出窗口后自然停留在当前视角
        window.addEventListener("pointermove", this.onPointerMove, { passive: true });
    }

    addDomTarget(
        el: HTMLElement | null,
        depthX: number,
        depthY: number,
        floatAmp: number = 0,
        floatFreq: number = 0.75,
        floatPhase: number = 0
    ) {
        if (!el) {
            return;
        }
        el.style.willChange = "transform";
        this.domTargets.push({ el, depthX, depthY, floatAmp, floatFreq, floatPhase });
    }

    update(dt: number) {
        this.elapsed += dt;
        // 柔和顺滑的镜头阻尼
        const k = 1 - Math.exp(-1.6 * dt);
        this.x += (this.targetX - this.x) * k;
        this.y += (this.targetY - this.y) * k;

        for (let i = 0; i < this.domTargets.length; i++) {
            const t = this.domTargets[i];
            const floatY = t.floatAmp > 0
                ? Math.sin(this.elapsed * t.floatFreq + t.floatPhase) * t.floatAmp
                  + Math.sin(this.elapsed * t.floatFreq * 0.53 + t.floatPhase * 1.7) * (t.floatAmp * 0.35)
                : 0;
            const tx = (-this.x * t.depthX).toFixed(3);
            const ty = (-this.y * t.depthY + floatY).toFixed(3);
            t.el.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
        }
    }

    destroy() {
        window.removeEventListener("pointermove", this.onPointerMove);
    }
}

/**
 * 将 SVG 拆分为单棵独立树木的 SVG 字符串列表（兼容多 <path> 与单 <path> 复合子路径）
 */
class SvgTreeExtractor {
    private static cache: Map<string, Promise<string[]>> = new Map();

    static extract(src: string): Promise<string[]> {
        const cached = SvgTreeExtractor.cache.get(src);
        if (cached) {
            return cached;
        }
        const promise = SvgTreeExtractor.fetchAndSplit(src);
        SvgTreeExtractor.cache.set(src, promise);
        return promise;
    }

    private static async fetchAndSplit(src: string): Promise<string[]> {
        const res = await fetch(src);
        const text = await res.text();
        const parser = new DOMParser();
        const doc = parser.parseFromString(text, "image/svg+xml");
        const svgEl = doc.documentElement;
        const viewBox = svgEl.getAttribute("viewBox") || "0 0 704 705";
        const defsEl = svgEl.querySelector("defs");
        const defsHtml = defsEl ? defsEl.outerHTML : "";

        // 保留顶层隔离与混合/透明度包装（例如 tree1.svg 的 .cls-2 opacity: 0.3）
        const hasMultiplyGroup = !!svgEl.querySelector("g.cls-2");
        const paths = Array.from(svgEl.querySelectorAll("path"));
        const results: string[] = [];

        for (const p of paths) {
            const d = p.getAttribute("d") || "";
            const cls = p.getAttribute("class") || "";
            const style = p.getAttribute("style") || "";
            const subpaths = SvgTreeExtractor.splitSubpaths(d);

            for (const subD of subpaths) {
                const pathTag = `<path${cls ? ` class="${cls}"` : ""}${style ? ` style="${style}"` : ""} d="${subD}"/>`;
                const inner = hasMultiplyGroup
                    ? `<g class="cls-1"><g class="cls-2">${pathTag}</g></g>`
                    : pathTag;
                const singleSvg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${viewBox}">${defsHtml}${inner}</svg>`;
                results.push(singleSvg);
            }
        }

        return results.length > 0 ? results : [text];
    }

    /**
     * 拆分以 Z 闭合的复合 path，并把紧跟 Z 的相对命令 m dx,dy 正确转换为绝对坐标 M x,y
     */
    private static splitSubpaths(d: string): string[] {
        const raw = d.match(/[Mm][^Zz]*[Zz]/g);
        if (!raw || raw.length <= 1) {
            return [d];
        }

        const out: string[] = [];
        let prevStartX = 0;
        let prevStartY = 0;

        for (const seg of raw) {
            const cmd = seg[0];
            const numMatch = seg.slice(1).match(/^\s*(-?\d*\.?\d+(?:e[-+]?\d+)?)[,\s]*(-?\d*\.?\d+(?:e[-+]?\d+)?)/i);
            if (!numMatch) {
                out.push(seg);
                continue;
            }
            const nx = parseFloat(numMatch[1]);
            const ny = parseFloat(numMatch[2]);

            if (cmd === "m") {
                const absX = prevStartX + nx;
                const absY = prevStartY + ny;
                const rest = seg.slice(1 + numMatch[0].length);
                out.push(`M${absX.toFixed(2)},${absY.toFixed(2)}${rest}`);
                prevStartX = absX;
                prevStartY = absY;
            } else {
                out.push(seg);
                prevStartX = nx;
                prevStartY = ny;
            }
        }

        return out;
    }
}

class WebGLForestCanvas {
    private container: HTMLElement;
    private canvas: HTMLCanvasElement;
    private gl: WebGLRenderingContext | null = null;
    private program: WebGLProgram | null = null;
    public ready: Promise<void> = Promise.resolve();

    // 按绘制先后顺序排列的渲染项（灌木 / 无限树林带 / 光束）
    private renderQueue: Array<{ type: "repeating"; layer: BakedRepeatingLayer } | { type: "trees"; band: BakedTreeBand }> = [];
    private cw: number = 0;
    private ch: number = 0;
    private dpr: number = 1;
    private lastPopulatedAspect: number = 0;
    private uniforms: { [key: string]: WebGLUniformLocation | null } = {};
    private resizeObserver: ResizeObserver | null = null;
    private onWindowResize: () => void;

    private static VERT_SRC = `
        attribute vec2 a_pos;
        varying vec2 v_uv;
        void main() {
            v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
            gl_Position = vec4(a_pos, 0.0, 1.0);
        }
    `;

    private static FRAG_SRC = `
        precision mediump float;

        varying vec2 v_uv;

        uniform sampler2D u_tex;
        uniform int u_mode;         // 0 = repeating shrub, 1 = light, 2 = single tree quad
        uniform float u_time;
        uniform float u_wind;
        uniform float u_opacity;
        uniform float u_parallaxX;
        uniform float u_offsetX;
        uniform float u_repeatX;
        uniform float u_scaleY;
        uniform float u_anchorBottom;
        uniform float u_bendAmp;
        uniform float u_bendPower;
        uniform float u_swayFreq;
        uniform float u_waveFreq;
        uniform float u_flutter;
        uniform float u_phase;
        uniform float u_lightAspect;
        uniform float u_viewAspect;
        // mode == 2 单棵树专用参数
        uniform vec4 u_treeRect;    // (x, topY, width, height) 归一化屏幕坐标
        uniform float u_flipX;      // 1.0 或 -1.0
        uniform float u_lean;       // 树干自然生长微倾
        // mode == 0 草丛大气压暗参数（越深越偏向背景暗蓝）
        uniform float u_fogAmount;
        // mode == 1 锚定树梢的体积丁达尔光束参数
        uniform vec2 u_rayOrigin;   // (ox, oy) 等比例屏幕坐标
        uniform vec2 u_rayWidths;   // (topHalfW, botHalfW)
        uniform float u_rayBottomY; // 该层对应的地面基线 Y（越远越高）
        uniform float u_dofBlur;    // 景深虚化度 (0~1)

        void main() {
            if (u_mode == 1) {
                // 锚定在所属树层枝桠缝隙的体积丁达尔光束：
                // 固定斜下角度（约 21°）、纤细高斯横截面 + 细腻枝叶分丝 + 景深虚化 + 零硬边
                vec2 p = vec2(v_uv.x * u_viewAspect, v_uv.y);
                vec2 rel = p - u_rayOrigin;

                // 固定斜下单位方向向量（全场景所有层次严格统一）
                vec2 rayDir = vec2(-0.36, 0.933);
                vec2 rayNorm = vec2(0.933, 0.36);

                float rayLen = max(0.12, (u_rayBottomY - u_rayOrigin.y) / rayDir.y);
                float along = dot(rel, rayDir);
                if (along < 0.0 || along > rayLen) {
                    discard;
                }

                float t = along / rayLen;
                float halfW = mix(u_rayWidths.x, u_rayWidths.y, t);
                float perp = dot(rel, rayNorm);
                float u = perp / max(0.001, halfW);
                if (abs(u) > 3.2) {
                    discard;
                }

                // 景深越深，高斯核心越散、枝叶微丝越柔化，与对应树层模糊度严格同步
                float sharpness = mix(3.6, 1.15, u_dofBlur);
                float core = exp(-u * u * sharpness);
                float halo = exp(-u * u * (sharpness * 0.28)) * (0.20 + 0.16 * u_dofBlur);
                float striation = 0.72 + 0.28 * (0.62 * cos(u * 5.0 + u_phase) + 0.38 * sin(u * 9.5 - u_phase * 1.3));
                float transverse = core * mix(striation, 1.0, u_dofBlur) + halo;

                // 从该层树梢枝桠缝隙柔和透出，绝不高出树冠，落入该层草坡基线前柔和消散
                float topSoft = smoothstep(0.0, 0.16 + 0.08 * u_dofBlur, t);
                float axialFade = pow(1.0 - t, 1.3);
                float grassFade = smoothstep(u_rayBottomY - 0.02, u_rayBottomY - 0.22, v_uv.y);

                float intensity = transverse * topSoft * axialFade * grassFade * u_opacity;
                // 暖黄绿日光色（经 .mori .filter 后呈通透暖翠金色，与暗蓝夜林形成柔和冷暖对比）
                vec3 rayColor = vec3(0.92, 1.0, 0.74);
                gl_FragColor = vec4(rayColor * intensity, intensity);
                return;
            }

            if (u_mode == 2) {
                // 单棵独立树：底部扎根严格不动，上半截按弹性曲线随风摇曳
                float ly = (v_uv.y - u_treeRect.y) / max(0.001, u_treeRect.w);
                if (ly < 0.0 || ly > 1.0) {
                    discard;
                }

                float h = clamp(1.0 - ly, 0.0, 1.0);
                float bendCurve = pow(h, u_bendPower);

                // 每棵树独立相位 + 局部风浪，避免相邻树同步弯曲
                float treeCenterX = u_treeRect.x + u_treeRect.z * 0.5;
                float swayWave = sin(u_time * u_swayFreq - treeCenterX * 1.8 + u_phase) * 0.58
                               + sin(u_time * u_swayFreq * 1.67 + u_phase * 1.9) * 0.27
                               + sin(u_time * u_swayFreq * 0.53 + u_phase * 0.7) * 0.15;
                float totalWind = u_wind * 0.72 + swayWave * 0.62;

                float dx = totalWind * u_bendAmp * bendCurve + u_lean * h;
                float dy = abs(dx) * 0.32 * h;

                float sampleY = ly - dy;
                if (sampleY < 0.0 || sampleY > 1.0) {
                    discard;
                }

                float lx = (v_uv.x - dx - u_treeRect.x) / max(0.001, u_treeRect.z);
                if (lx < 0.0 || lx > 1.0) {
                    discard;
                }

                float sampleX = u_flipX < 0.0 ? (1.0 - lx) : lx;
                vec4 texColor = texture2D(u_tex, vec2(sampleX, sampleY));
                if (texColor.a < 0.002) {
                    discard;
                }
                gl_FragColor = texColor * u_opacity;
                return;
            }

            // 灌木层（mode == 0）：水平无限滚动 + 底部固定 + 顶部柔和微颤
            float bottomY = 1.0 + u_anchorBottom;
            float topY = bottomY - u_scaleY;
            float ly = (v_uv.y - topY) / max(0.001, u_scaleY);

            if (ly < 0.0 || ly > 1.0) {
                discard;
            }

            float h = clamp(1.0 - ly, 0.0, 1.0);
            float bendCurve = pow(h, u_bendPower);

            float xPhase = v_uv.x * u_waveFreq - u_time * u_swayFreq + u_phase;
            float wave = sin(xPhase) * 0.54
                       + sin(xPhase * 1.73 + 1.15) * 0.28
                       + sin(xPhase * 0.51 - v_uv.x * 2.3 + 2.4) * 0.18;
            float totalWind = u_wind * 0.7 + wave * 0.6;

            float flutter = sin(v_uv.x * 20.0 - u_time * 2.1 + u_phase * 2.1)
                          * cos(ly * 12.0 + u_time * 1.5)
                          * u_flutter * h * h;

            float dx = totalWind * u_bendAmp * bendCurve + flutter;
            float sampleX = (v_uv.x - dx - u_parallaxX + u_offsetX) * u_repeatX;
            vec4 texColor = texture2D(u_tex, vec2(sampleX, ly));
            // 越深的草丛柔和压暗并偏向背景暗蓝色（预乘 Alpha 精确混色，无黑边）
            vec3 deepBgBlue = vec3(0.02, 0.16, 0.24);
            vec3 shadedRgb = mix(texColor.rgb, deepBgBlue * texColor.a, u_fogAmount);
            gl_FragColor = vec4(shadedRgb, texColor.a) * u_opacity;
        }
    `;

    constructor(
        container: HTMLElement,
        items: Array<{ type: "repeating"; config: RepeatingLayerConfig } | { type: "trees"; config: TreeBandConfig }>
    ) {
        this.container = container;
        this.canvas = document.createElement("canvas");
        this.canvas.style.position = "absolute";
        this.canvas.style.top = "0";
        this.canvas.style.left = "0";
        this.canvas.style.width = "100%";
        this.canvas.style.height = "100%";
        this.canvas.style.display = "block";
        this.canvas.style.pointerEvents = "none";
        this.container.appendChild(this.canvas);

        this.initGL();
        this.updateSize();

        this.onWindowResize = () => this.updateSize();
        if (typeof ResizeObserver !== "undefined") {
            this.resizeObserver = new ResizeObserver(() => this.updateSize());
            this.resizeObserver.observe(this.container);
        } else {
            window.addEventListener("resize", this.onWindowResize, { passive: true });
        }

        if (this.gl) {
            this.ready = this.loadAll(items);
        }
    }

    private initGL() {
        const gl = this.canvas.getContext("webgl", {
            alpha: true,
            antialias: true,
            premultipliedAlpha: true,
            preserveDrawingBuffer: false,
        });
        if (!gl) {
            return;
        }
        this.gl = gl;

        const vs = this.compileShader(gl, gl.VERTEX_SHADER, WebGLForestCanvas.VERT_SRC);
        const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, WebGLForestCanvas.FRAG_SRC);
        if (!vs || !fs) {
            this.gl = null;
            return;
        }

        const prog = gl.createProgram();
        if (!prog) {
            this.gl = null;
            return;
        }
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
            console.error("WebGLForest link error:", gl.getProgramInfoLog(prog));
            this.gl = null;
            return;
        }

        this.program = prog;
        gl.useProgram(prog);

        const quad = new Float32Array([
            -1, -1,
             1, -1,
            -1,  1,
            -1,  1,
             1, -1,
             1,  1,
        ]);
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

        const posLoc = gl.getAttribLocation(prog, "a_pos");
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

        const uniformNames = [
            "u_tex", "u_mode", "u_time", "u_wind", "u_opacity",
            "u_parallaxX", "u_offsetX", "u_repeatX", "u_scaleY",
            "u_anchorBottom", "u_bendAmp", "u_bendPower", "u_swayFreq",
            "u_waveFreq", "u_flutter", "u_phase", "u_lightAspect",
            "u_viewAspect", "u_treeRect", "u_flipX", "u_lean", "u_fogAmount",
            "u_rayOrigin", "u_rayWidths", "u_rayBottomY", "u_dofBlur",
        ];
        for (const name of uniformNames) {
            this.uniforms[name] = gl.getUniformLocation(prog, name);
        }

        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

    private compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
        const shader = gl.createShader(type);
        if (!shader) {
            return null;
        }
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            console.error("WebGLForest shader error:", gl.getShaderInfoLog(shader));
            gl.deleteShader(shader);
            return null;
        }
        return shader;
    }

    private updateSize() {
        const rect = this.container.getBoundingClientRect();
        const w = Math.max(1, Math.round(rect.width || this.container.offsetWidth || window.innerWidth));
        const h = Math.max(1, Math.round(rect.height || this.container.offsetHeight || window.innerHeight));
        const dpr = Math.min(window.devicePixelRatio || 1, 2);

        if (w === this.cw && h === this.ch && dpr === this.dpr) {
            return;
        }
        this.cw = w;
        this.ch = h;
        this.dpr = dpr;

        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
        if (this.gl) {
            this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        }
    }

    private loadImage(src: string): Promise<HTMLImageElement> {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.decoding = "async";
            img.onload = () => resolve(img);
            img.onerror = (err) => reject(err);
            img.src = src;
        });
    }

    private loadSvgString(svgText: string): Promise<HTMLImageElement> {
        return new Promise((resolve, reject) => {
            const blob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const img = new Image();
            img.decoding = "async";
            img.onload = () => {
                URL.revokeObjectURL(url);
                resolve(img);
            };
            img.onerror = (err) => {
                URL.revokeObjectURL(url);
                reject(err);
            };
            img.src = url;
        });
    }

    private async loadAll(
        items: Array<{ type: "repeating"; config: RepeatingLayerConfig } | { type: "trees"; config: TreeBandConfig }>
    ) {
        const built = await Promise.all(
            items.map(async (item) => {
                if (item.type === "repeating") {
                    try {
                        let baked: BakedRepeatingLayer | null = null;
                        if (item.config.mode === "light" && item.config.beamIndices && item.config.beamIndices.length > 0) {
                            baked = await this.bakeSplitLightTexture(item.config);
                        } else {
                            const img = await this.loadImage(item.config.src);
                            baked = this.bakeRepeatingTexture(item.config, img);
                        }
                        return baked ? ({ type: "repeating" as const, layer: baked }) : null;
                    } catch {
                        return null;
                    }
                } else {
                    try {
                        const band = await this.bakeTreeBand(item.config);
                        return band ? ({ type: "trees" as const, band }) : null;
                    } catch {
                        return null;
                    }
                }
            })
        );

        this.renderQueue = built.filter((x): x is NonNullable<typeof x> => x !== null);
    }

    /**
     * 获取当前画布内所有树林带（供跨画布相邻层错开避让使用）
     */
    getTreeBands(): BakedTreeBand[] {
        const out: BakedTreeBand[] = [];
        for (const entry of this.renderQueue) {
            if (entry.type === "trees") {
                out.push(entry.band);
            }
        }
        return out;
    }

    /**
     * 针对竖屏/移动端窄视口平滑修正构图比例（桌面端 viewAspect >= 1.15 时全为 1.0，零改动）
     */
    private getViewportMetrics(viewAspect: number) {
        if (viewAspect >= 1.15) {
            return {
                treeHeightMul: 1,
                treeWidthMul: 1,
                gapMul: 1,
                speedMul: 1,
                shrubHeightMul: 1,
                rayWidthMul: 1,
                rayMinX: 0.16,
                rayMaxX: 0.96,
                parallaxMul: 1,
            };
        }
        const t = Math.max(0, Math.min(1, (1.15 - viewAspect) / (1.15 - 0.45)));
        const narrowRatio = 1.15 / Math.max(0.42, viewAspect);
        return {
            treeHeightMul: 1 - 0.12 * t,
            treeWidthMul: 1 - 0.15 * t,
            gapMul: 1 + (narrowRatio - 1) * 0.82,
            speedMul: 1 + (narrowRatio - 1) * 0.62,
            shrubHeightMul: 1 - 0.18 * t,
            rayWidthMul: 1 - 0.16 * t,
            rayMinX: 0.16 + 0.14 * t,
            rayMaxX: 0.96 + 0.12 * t,
            parallaxMul: 1 - 0.35 * t,
        };
    }

    /**
     * 按需延迟初始化首屏树林（允许传入更深一层画布的树林队列，实现跨画布前 4 层错开）
     * 当横竖屏切换导致画幅比例大幅变化时，自动按新视口密度重排树木与光束
     */
    private ensureTreesPopulated(externalNeighbor: BakedTreeBand | null, viewAspect: number) {
        const aspectChanged =
            this.lastPopulatedAspect > 0 &&
            Math.abs(viewAspect - this.lastPopulatedAspect) / this.lastPopulatedAspect > 0.22;

        let prevTreeBand: BakedTreeBand | null = externalNeighbor;
        let populatedAny = false;
        for (const entry of this.renderQueue) {
            if (entry.type === "trees") {
                if (aspectChanged) {
                    entry.band.trees = [];
                    entry.band.rays = [];
                }
                if (entry.band.trees.length === 0) {
                    this.populateInitialTrees(entry.band, prevTreeBand, viewAspect);
                    populatedAny = true;
                }
                prevTreeBand = entry.band;
            }
        }
        if (populatedAny || aspectChanged) {
            this.lastPopulatedAspect = viewAspect;
        }
    }

    /**
     * 将 light.svg 中的指定几束光单独合成为一张分层光柱纹理，穿插进不同深度的树林之间
     */
    private async bakeSplitLightTexture(config: RepeatingLayerConfig): Promise<BakedRepeatingLayer | null> {
        const gl = this.gl;
        if (!gl) {
            return null;
        }
        const allBeams = await SvgTreeExtractor.extract(config.src);
        const indices = config.beamIndices || [];
        const imgs: HTMLImageElement[] = [];

        for (const idx of indices) {
            if (idx >= 0 && idx < allBeams.length) {
                try {
                    imgs.push(await this.loadSvgString(allBeams[idx]));
                } catch {
                    // 跳过异常子路径
                }
            }
        }
        if (imgs.length === 0) {
            return null;
        }

        const natW = imgs[0].naturalWidth || 839;
        const natH = imgs[0].naturalHeight || 730;
        const aspect = natW / natH;

        const texW = 1024;
        const texH = 1024;
        const off = document.createElement("canvas");
        off.width = texW;
        off.height = texH;
        const ctx = off.getContext("2d");
        if (ctx) {
            if (config.blur && config.blur > 0 && "filter" in ctx) {
                ctx.filter = `blur(${config.blur}px)`;
            }
            for (const img of imgs) {
                ctx.drawImage(img, 0, 0, texW, texH);
            }
        }

        const tex = this.uploadTexture(gl, off, false);
        if (!tex) {
            return null;
        }
        return { config, texture: tex, aspect };
    }

    private bakeRepeatingTexture(config: RepeatingLayerConfig, img: HTMLImageElement): BakedRepeatingLayer | null {
        const gl = this.gl;
        if (!gl) {
            return null;
        }

        const natW = img.naturalWidth || 512;
        const natH = img.naturalHeight || 512;
        const aspect = natW / natH;

        const isLight = config.mode === "light";
        const texW = 1024;
        const texH = config.mode === "shrub" ? 512 : 1024;

        const off = document.createElement("canvas");
        off.width = texW;
        off.height = texH;
        const ctx = off.getContext("2d");
        if (ctx) {
            if (config.blur && config.blur > 0 && "filter" in ctx) {
                ctx.filter = `blur(${config.blur}px)`;
            }
            if (isLight) {
                ctx.drawImage(img, 0, 0, texW, texH);
            } else {
                // 三联绘制消除水平 REPEAT 时的模糊接缝
                ctx.drawImage(img, -texW, 0, texW, texH);
                ctx.drawImage(img, 0, 0, texW, texH);
                ctx.drawImage(img, texW, 0, texW, texH);
            }
        }

        const tex = this.uploadTexture(gl, off, !isLight);
        if (!tex) {
            return null;
        }
        return { config, texture: tex, aspect };
    }

    /**
     * 按权重提取多个 SVG 素材中的独立树木，自动裁剪紧致边界并预烘焙模糊，生成无限滚动树林队列
     */
    private async bakeTreeBand(config: TreeBandConfig): Promise<BakedTreeBand | null> {
        const gl = this.gl;
        if (!gl) {
            return null;
        }

        const sprites: TreeSprite[] = [];

        for (const spec of config.sources) {
            if (spec.weight <= 0) {
                continue;
            }
            const svgStrings = await SvgTreeExtractor.extract(spec.src);
            const selected = spec.indices
                ? spec.indices.filter((idx) => idx >= 0 && idx < svgStrings.length).map((idx) => svgStrings[idx])
                : svgStrings;
            if (selected.length === 0) {
                continue;
            }
            const perTreeWeight = spec.weight / selected.length;
            const spriteAlpha = spec.alpha !== undefined ? spec.alpha : 1.0;

            for (const svgStr of selected) {
                try {
                    const img = await this.loadSvgString(svgStr);
                    const sprite = this.cropAndBakeSingleTree(gl, img, config.blur, perTreeWeight, spriteAlpha);
                    if (sprite) {
                        sprites.push(sprite);
                    }
                } catch {
                    // 忽略单棵异常，继续加载其余树形
                }
            }
        }

        if (sprites.length === 0) {
            return null;
        }

        return {
            config,
            sprites,
            trees: [],
            rays: [],
        };
    }

    private populateInitialTrees(band: BakedTreeBand, neighborBand: BakedTreeBand | null, viewAspect: number) {
        const c = band.config;
        const metrics = this.getViewportMetrics(viewAspect);
        let cursorX = -0.35;
        while (cursorX < 1.45) {
            const tree = this.spawnNonOverlappingTree(band, cursorX, neighborBand, viewAspect);
            band.trees.push(tree);
            const treeW = this.getTreeScreenWidth(band, tree, viewAspect);
            cursorX = tree.x + Math.max(0.03, treeW * 0.28 + this.randRange(c.gapMin, c.gapMax) * metrics.gapMul);
        }

        // 若该层配置了丁达尔光束，直接锚定在该层真实树梢缝隙处初始化
        if (c.tyndall && c.tyndall.count > 0) {
            band.rays = [];
            for (let i = 0; i < c.tyndall.count; i++) {
                band.rays.push(this.spawnTyndallRay(band, viewAspect, true, i));
            }
        }
    }

    /**
     * 在当前层可见树林中挑选一棵树，从其树梢上方柔和生成一道丁达尔光束
     */
    private spawnTyndallRay(
        band: BakedTreeBand,
        viewAspect: number,
        isInit: boolean,
        slotIndex: number
    ): TyndallRay {
        const tc = band.config.tyndall!;
        const c = band.config;
        const metrics = this.getViewportMetrics(viewAspect);

        // 筛选位于画面内且与该层其他光束保持水平距离的候选树
        const candidates: Array<{ x: number; topY: number }> = [];
        for (let i = 0; i < band.trees.length; i++) {
            const tree = band.trees[i];
            const w = this.getTreeScreenWidth(band, tree, viewAspect);
            const h = tree.scaleY * metrics.treeHeightMul;
            const anchorX = tree.x + w * this.randRange(0.32, 0.68);
            if (anchorX < metrics.rayMinX || anchorX > metrics.rayMaxX) {
                continue;
            }
            const treeBottomY = 1.0 + c.anchorBottom + tree.bottomJitter;
            const treeTopY = treeBottomY - h;
            // 整体上移至该层树顶上方 10%~22% 处（按树高成比例，保留严格远低近高透视）
            const rayTopY = treeTopY - h * this.randRange(0.10, 0.22);
            candidates.push({ x: anchorX, topY: rayTopY });
        }

        let chosenX = this.randRange(metrics.rayMinX + 0.08, Math.min(1.02, metrics.rayMaxX));
        let chosenTopY = 1.0 + c.anchorBottom - c.scaleYMax * metrics.treeHeightMul * 1.14;

        if (candidates.length > 0) {
            // 尽量挑选远离同层其他光束的树隙，避免扎堆重叠
            let best = candidates[Math.floor(Math.random() * candidates.length)];
            let bestScore = -1;
            for (let k = 0; k < Math.min(8, candidates.length); k++) {
                const cand = candidates[Math.floor(Math.random() * candidates.length)];
                let minDist = 1.0;
                for (let j = 0; j < band.rays.length; j++) {
                    if (j === slotIndex) continue;
                    const dist = Math.abs(cand.x - band.rays[j].x);
                    if (dist < minDist) minDist = dist;
                }
                if (minDist > bestScore) {
                    bestScore = minDist;
                    best = cand;
                }
            }
            chosenX = best.x;
            chosenTopY = best.topY;
        }

        const topWidth = this.randRange(tc.topWidthMin, tc.topWidthMax);
        const botWidth = topWidth * tc.spread;
        const duration = this.randRange(14, 24);
        // 初始状态保持克制清透：仅少数槽位从头缓缓淡入，其余错峰在 1.5~12s 内陆续自然浮现
        const age = isInit
            ? (slotIndex === 0 && Math.random() < 0.55
                ? this.randRange(0.5, duration * 0.22)
                : -this.randRange(1.5, 12.0))
            : -this.randRange(1.8, 5.2);

        return {
            x: chosenX,
            topY: chosenTopY,
            topWidth,
            botWidth,
            phase: this.randRange(0, Math.PI * 2),
            age,
            duration,
        };
    }

    /**
     * 将单棵树渲染到临时画布并裁剪到紧致非透明包围盒（保留足够模糊留白与底部树根对齐）
     */
    private cropAndBakeSingleTree(
        gl: WebGLRenderingContext,
        img: HTMLImageElement,
        blur: number,
        weight: number,
        alpha: number
    ): TreeSprite | null {
        const probeW = 512;
        const probeH = 512;
        const probe = document.createElement("canvas");
        probe.width = probeW;
        probe.height = probeH;
        const pCtx = probe.getContext("2d");
        if (!pCtx) {
            return null;
        }
        pCtx.drawImage(img, 0, 0, probeW, probeH);

        const data = pCtx.getImageData(0, 0, probeW, probeH).data;
        let minX = probeW;
        let maxX = 0;
        let minY = probeH;
        let maxY = 0;
        let found = false;

        for (let y = 0; y < probeH; y += 2) {
            for (let x = 0; x < probeW; x += 2) {
                const alpha = data[(y * probeW + x) * 4 + 3];
                if (alpha > 6) {
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                    found = true;
                }
            }
        }

        if (!found || maxX - minX < 6 || maxY - minY < 10) {
            return null;
        }

        const padX = Math.ceil(16 + blur * 2.5);
        const padTop = Math.ceil(10 + blur * 2);
        const cropX = Math.max(0, minX - padX);
        const cropW = Math.min(probeW - cropX, maxX - minX + padX * 2);
        const cropY = Math.max(0, minY - padTop);
        // 底部紧贴树根，确保 h=0 精确落在画布最底边
        const cropH = Math.min(probeH - cropY, maxY - cropY + 2);

        const outW = 512;
        const outH = 1024;
        const out = document.createElement("canvas");
        out.width = outW;
        out.height = outH;
        const oCtx = out.getContext("2d");
        if (!oCtx) {
            return null;
        }

        if (blur > 0 && "filter" in oCtx) {
            oCtx.filter = `blur(${blur}px)`;
        }

        // 从原始 SVG 矢量高精度重绘裁剪区域到纹理，保持清晰边缘
        const scaleX = outW / cropW;
        const scaleY = outH / cropH;
        oCtx.drawImage(
            img,
            -cropX * scaleX,
            -cropY * scaleY,
            probeW * scaleX,
            probeH * scaleY
        );

        const texture = this.uploadTexture(gl, out, false);
        if (!texture) {
            return null;
        }

        return {
            texture,
            aspect: cropW / cropH,
            weight,
            alpha,
        };
    }

    private uploadTexture(gl: WebGLRenderingContext, source: HTMLCanvasElement, repeatX: boolean): WebGLTexture | null {
        const tex = gl.createTexture();
        if (!tex) {
            return null;
        }
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeatX ? gl.REPEAT : gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return tex;
    }

    private randRange(min: number, max: number): number {
        return Math.random() * (max - min) + min;
    }

    private pickWeightedSpriteIndex(sprites: TreeSprite[]): number {
        let total = 0;
        for (let i = 0; i < sprites.length; i++) {
            total += sprites[i].weight;
        }
        let r = Math.random() * total;
        for (let i = 0; i < sprites.length; i++) {
            r -= sprites[i].weight;
            if (r <= 0) {
                return i;
            }
        }
        return sprites.length - 1;
    }

    /**
     * 反重复抽选（结合随机镜像翻转）：
     * - 绝不连续生成同一树形（sprites.length > 1 时）
     * - 若该树形近期已出现过，强制取反方向 flipX，真正发挥 2x 镜像素材量
     */
    private pickNonRepeatingVariant(band: BakedTreeBand): { spriteIndex: number; flipX: number } {
        const sprites = band.sprites;
        const recent = band.trees.slice(-3);
        const lastTree = recent.length > 0 ? recent[recent.length - 1] : null;
        const prevTree = recent.length > 1 ? recent[recent.length - 2] : null;

        let chosenIndex = this.pickWeightedSpriteIndex(sprites);
        if (sprites.length > 1) {
            for (let attempt = 0; attempt < 8; attempt++) {
                const cand = this.pickWeightedSpriteIndex(sprites);
                if (lastTree && cand === lastTree.spriteIndex) {
                    continue;
                }
                // 有 3 种及以上素材时，也尽量避开倒数第二棵的同款树形
                if (sprites.length >= 3 && prevTree && cand === prevTree.spriteIndex && attempt < 5) {
                    continue;
                }
                chosenIndex = cand;
                break;
            }
            if (lastTree && chosenIndex === lastTree.spriteIndex) {
                chosenIndex = (chosenIndex + 1) % sprites.length;
            }
        }

        // 若近期出现过同款树形，自动翻转到相反朝向，避免肉眼看出重复轮廓
        let flipX = Math.random() < 0.5 ? 1 : -1;
        for (let i = recent.length - 1; i >= 0; i--) {
            if (recent[i].spriteIndex === chosenIndex) {
                flipX = -recent[i].flipX;
                break;
            }
        }
        return { spriteIndex: chosenIndex, flipX };
    }

    private spawnRandomTree(band: BakedTreeBand, x: number): TreeInstance {
        const c = band.config;
        const isTall = c.tallChance !== undefined && Math.random() < c.tallChance;
        const scaleY = isTall
            ? this.randRange(c.tallScaleMin || 1.04, c.tallScaleMax || 1.12)
            : this.randRange(c.scaleYMin, c.scaleYMax);
        const { spriteIndex, flipX } = this.pickNonRepeatingVariant(band);
        return {
            spriteIndex,
            x,
            scaleY,
            scaleXMul: this.randRange(0.80, 1.24),
            flipX,
            lean: this.randRange(-0.02, 0.02),
            opacityMul: this.randRange(0.86, 1.08),
            bendMul: this.randRange(0.76, 1.28),
            swayMul: this.randRange(0.82, 1.22),
            phase: this.randRange(0, Math.PI * 2),
            bottomJitter: this.randRange(-0.01, 0.015),
        };
    }

    /**
     * 生成新树时检查邻近层树木中心位置，优先落在空隙处避免两层树干重叠
     */
    private spawnNonOverlappingTree(
        band: BakedTreeBand,
        baseX: number,
        neighborBand: BakedTreeBand | null,
        viewAspect: number
    ): TreeInstance {
        const tree = this.spawnRandomTree(band, baseX);
        const metrics = this.getViewportMetrics(viewAspect);
        const minSep = (band.config.avoidOverlap || 0) * metrics.gapMul;
        if (!neighborBand || minSep <= 0 || neighborBand.trees.length === 0) {
            return tree;
        }

        const treeW = this.getTreeScreenWidth(band, tree, viewAspect);
        let bestX = baseX;
        let bestMinDist = -1;

        // 在 baseX 附近尝试若干候选偏移，优先选距离邻近层树干最远的空隙
        const step = minSep * 0.55;
        for (let attempt = 0; attempt < 6; attempt++) {
            const candX = baseX + attempt * step;
            const candCenter = candX + treeW * 0.5;
            let minDist = 999;

            for (let j = 0; j < neighborBand.trees.length; j++) {
                const nt = neighborBand.trees[j];
                const nw = this.getTreeScreenWidth(neighborBand, nt, viewAspect);
                const nCenter = nt.x + nw * 0.5;
                const dist = Math.abs(candCenter - nCenter);
                if (dist < minDist) {
                    minDist = dist;
                }
            }

            if (minDist >= minSep) {
                tree.x = candX;
                return tree;
            }
            if (minDist > bestMinDist) {
                bestMinDist = minDist;
                bestX = candX;
            }
        }

        tree.x = bestX;
        return tree;
    }

    private getTreeScreenWidth(band: BakedTreeBand, tree: TreeInstance, viewAspect: number): number {
        const sprite = band.sprites[tree.spriteIndex];
        const metrics = this.getViewportMetrics(viewAspect);
        return (tree.scaleY * metrics.treeHeightMul * sprite.aspect * metrics.treeWidthMul * tree.scaleXMul) / Math.max(0.25, viewAspect);
    }

    render(
        time: number,
        dt: number,
        scrollClock: number,
        scrollDt: number,
        wind: number,
        parallaxX: number,
        externalNeighbor: BakedTreeBand | null = null
    ) {
        const gl = this.gl;
        if (!gl || !this.program || this.renderQueue.length === 0 || this.cw <= 0 || this.ch <= 0) {
            return;
        }

        const viewAspect = this.cw / this.ch;
        this.ensureTreesPopulated(externalNeighbor, viewAspect);

        gl.useProgram(this.program);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        let prevTreeBand: BakedTreeBand | null = externalNeighbor;

        for (let i = 0; i < this.renderQueue.length; i++) {
            const entry = this.renderQueue[i];
            if (entry.type === "repeating") {
                this.renderRepeatingLayer(gl, entry.layer, time, scrollClock, wind, parallaxX, viewAspect);
            } else {
                this.renderTreeBand(gl, entry.band, prevTreeBand, time, dt, scrollDt, wind, parallaxX, viewAspect);
                prevTreeBand = entry.band;
            }
        }
    }

    private renderRepeatingLayer(
        gl: WebGLRenderingContext,
        layer: BakedRepeatingLayer,
        time: number,
        scrollClock: number,
        wind: number,
        parallaxX: number,
        viewAspect: number
    ) {
        const { config, texture, aspect } = layer;
        const metrics = this.getViewportMetrics(viewAspect);
        const isLight = config.mode === "light";
        const effectiveScaleY = isLight ? config.scaleY : config.scaleY * metrics.shrubHeightMul;
        const tileWidthInScreen = effectiveScaleY * (aspect / viewAspect);
        const repeatX = isLight ? 1.0 : 1.0 / Math.max(0.15, tileWidthInScreen);
        // 使用平滑阻尼积分后的 scrollClock，确保缓停与缓启时绝对连续无跳变
        const scrollOffset = scrollClock * config.scrollSpeed * metrics.speedMul;

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniform1i(this.uniforms["u_tex"], 0);
        gl.uniform1i(this.uniforms["u_mode"], isLight ? 1 : 0);
        gl.uniform1f(this.uniforms["u_time"], time);
        gl.uniform1f(this.uniforms["u_wind"], wind);
        gl.uniform1f(this.uniforms["u_opacity"], config.opacity);
        gl.uniform1f(this.uniforms["u_parallaxX"], parallaxX * config.depth * 0.022 * metrics.parallaxMul);
        gl.uniform1f(this.uniforms["u_offsetX"], (config.offsetX || 0) + scrollOffset);
        gl.uniform1f(this.uniforms["u_repeatX"], repeatX);
        gl.uniform1f(this.uniforms["u_scaleY"], effectiveScaleY);
        gl.uniform1f(this.uniforms["u_anchorBottom"], config.anchorBottom || 0);
        gl.uniform1f(this.uniforms["u_bendAmp"], config.bendAmp);
        gl.uniform1f(this.uniforms["u_bendPower"], config.bendPower || 1.45);
        gl.uniform1f(this.uniforms["u_swayFreq"], config.swayFreq);
        gl.uniform1f(this.uniforms["u_waveFreq"], config.waveFreq);
        gl.uniform1f(this.uniforms["u_flutter"], config.flutter);
        gl.uniform1f(this.uniforms["u_phase"], config.phase);
        gl.uniform1f(this.uniforms["u_lightAspect"], aspect);
        gl.uniform1f(this.uniforms["u_viewAspect"], viewAspect);
        gl.uniform1f(this.uniforms["u_fogAmount"], config.fogAmount || 0);

        gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    private renderTreeBand(
        gl: WebGLRenderingContext,
        band: BakedTreeBand,
        neighborBand: BakedTreeBand | null,
        time: number,
        dt: number,
        scrollDt: number,
        wind: number,
        parallaxX: number,
        viewAspect: number
    ) {
        const c = band.config;
        const metrics = this.getViewportMetrics(viewAspect);
        const shift = c.scrollSpeed * metrics.speedMul * scrollDt;
        const pOffset = parallaxX * c.depth * 0.022 * metrics.parallaxMul;

        // 1. 持续向左无限滚动并回收移出左边界的树
        let rightmost = -1;
        for (let i = band.trees.length - 1; i >= 0; i--) {
            const tree = band.trees[i];
            tree.x -= shift;
            const w = this.getTreeScreenWidth(band, tree, viewAspect);
            if (tree.x + w < -0.45) {
                band.trees.splice(i, 1);
                continue;
            }
            const rightEdge = tree.x + w * 0.28;
            if (rightEdge > rightmost) {
                rightmost = rightEdge;
            }
        }

        // 2. 在右边界外持续随机生成新树，并避开邻近层树干位置
        while (rightmost < 1.45) {
            const step = Math.max(0.03, this.randRange(c.gapMin, c.gapMax) * metrics.gapMul);
            const nextX = Math.max(1.02, rightmost + step);
            const newTree = this.spawnNonOverlappingTree(band, nextX, neighborBand, viewAspect);
            band.trees.push(newTree);
            const w = this.getTreeScreenWidth(band, newTree, viewAspect);
            rightmost = newTree.x + w * 0.28;
        }

        // 3. 逐棵绘制（每棵树拥有独立相位、摇曳柔韧度、高度与镜像）
        gl.uniform1i(this.uniforms["u_mode"], 2);
        gl.uniform1f(this.uniforms["u_time"], time);
        gl.uniform1f(this.uniforms["u_wind"], wind);
        gl.uniform1f(this.uniforms["u_bendPower"], c.bendPower);

        for (let i = 0; i < band.trees.length; i++) {
            const tree = band.trees[i];
            const sprite = band.sprites[tree.spriteIndex];
            const drawW = this.getTreeScreenWidth(band, tree, viewAspect);
            const drawH = tree.scaleY * metrics.treeHeightMul;
            const drawX = tree.x + pOffset;

            // 视锥裁剪：完全在屏幕外的树跳过绘制
            if (drawX + drawW < -0.1 || drawX > 1.1) {
                continue;
            }

            const bottomY = 1.0 + c.anchorBottom + tree.bottomJitter;
            const topY = bottomY - drawH;

            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, sprite.texture);
            gl.uniform1i(this.uniforms["u_tex"], 0);
            gl.uniform4f(this.uniforms["u_treeRect"], drawX, topY, drawW, drawH);
            gl.uniform1f(this.uniforms["u_flipX"], tree.flipX);
            gl.uniform1f(this.uniforms["u_lean"], tree.lean);
            gl.uniform1f(this.uniforms["u_opacity"], Math.min(1.0, c.opacity * sprite.alpha * tree.opacityMul));
            gl.uniform1f(this.uniforms["u_bendAmp"], c.bendAmp * tree.bendMul);
            gl.uniform1f(this.uniforms["u_swayFreq"], c.swayFreq * tree.swayMul);
            gl.uniform1f(this.uniforms["u_phase"], tree.phase);

            gl.drawArrays(gl.TRIANGLES, 0, 6);
        }

        // 4. 绘制该层锚定在树梢缝隙处的体积丁达尔光束（仅第 3~6 层有配置，前两层绝不出现）
        if (c.tyndall && band.rays.length > 0) {
            this.renderBandTyndallRays(gl, band, time, dt, shift, pOffset, viewAspect);
        }
    }

    private renderBandTyndallRays(
        gl: WebGLRenderingContext,
        band: BakedTreeBand,
        time: number,
        dt: number,
        shift: number,
        pOffset: number,
        viewAspect: number
    ) {
        const tc = band.config.tyndall!;
        const rayBottomY = 1.0 + band.config.anchorBottom;
        gl.uniform1i(this.uniforms["u_mode"], 1);
        gl.uniform1f(this.uniforms["u_viewAspect"], viewAspect);
        gl.uniform1f(this.uniforms["u_rayBottomY"], rayBottomY);
        gl.uniform1f(this.uniforms["u_dofBlur"], tc.dofBlur);
        gl.blendFunc(gl.ONE, gl.ONE);

        for (let i = 0; i < band.rays.length; i++) {
            const ray = band.rays[i];
            ray.age += dt;
            if (ray.age < 0) {
                continue;
            }
            // 与所属树林同速缓慢向左移动，保持严密的空间绑定
            ray.x -= shift;

            const progress = ray.age / ray.duration;
            if (progress >= 1.0 || ray.x < 0.04) {
                band.rays[i] = this.spawnTyndallRay(band, viewAspect, false, i);
                continue;
            }

            // 缓慢淡入 -> 柔和停留 -> 缓慢消散（smoothstep）
            const inT = Math.max(0, Math.min(1, progress / 0.26));
            const outT = Math.max(0, Math.min(1, (1.0 - progress) / 0.28));
            const lifeFade = (inT * inT * (3 - 2 * inT)) * (outT * outT * (3 - 2 * outT));

            const drawX = ray.x + pOffset;
            const leftT = Math.max(0, Math.min(1, (drawX - 0.05) / 0.12));
            const rightT = Math.max(0, Math.min(1, (1.0 - drawX) / 0.1));
            const edgeFade = (leftT * leftT * (3 - 2 * leftT)) * (rightT * rightT * (3 - 2 * rightT));

            const breath = 0.88 + 0.12 * Math.sin(time * 0.42 + ray.phase);
            const alpha = tc.opacity * lifeFade * edgeFade * breath;
            if (alpha < 0.002) {
                continue;
            }

            const metrics = this.getViewportMetrics(viewAspect);
            gl.uniform2f(this.uniforms["u_rayOrigin"], drawX * viewAspect, ray.topY);
            gl.uniform2f(this.uniforms["u_rayWidths"], ray.topWidth * metrics.rayWidthMul, ray.botWidth * metrics.rayWidthMul);
            gl.uniform1f(this.uniforms["u_phase"], ray.phase);
            gl.uniform1f(this.uniforms["u_opacity"], alpha);

            gl.drawArrays(gl.TRIANGLES, 0, 6);
        }

        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

    destroy() {
        if (this.resizeObserver) {
            this.resizeObserver.disconnect();
            this.resizeObserver = null;
        } else {
            window.removeEventListener("resize", this.onWindowResize);
        }
        if (this.canvas.parentNode === this.container) {
            this.container.removeChild(this.canvas);
        }
    }
}

class ForestScene {
    private deepCanvas: WebGLForestCanvas | null = null;
    private farCanvas: WebGLForestCanvas | null = null;
    private midCanvas: WebGLForestCanvas | null = null;
    private frontCanvas: WebGLForestCanvas | null = null;
    private parallax: ForestParallax;
    private rafId: number | null = null;
    private lastTime: number = performance.now();
    private destroyed: boolean = false;

    // 滚动惯性缓停/缓启状态：仅鼠标移入时平滑减速至静止，触摸屏保持自然漫步不卡死
    private scrollTarget: number = 1;
    private scrollFactor: number = 1;
    private scrollClock: number = 0;
    private onHoverEnter: (e: PointerEvent) => void;
    private onHoverLeave: (e: PointerEvent) => void;
    private progressListeners: Array<(ratio: number) => void> = [];
    private loadRatio: number = 0;
    public ready: Promise<void> = Promise.resolve();

    constructor(
        deepContainer: HTMLElement | null,
        farContainer: HTMLElement | null,
        midContainer: HTMLElement | null,
        frontContainer: HTMLElement | null
    ) {
        this.parallax = new ForestParallax();

        this.onHoverEnter = (e: PointerEvent) => {
            if (e.pointerType === "mouse") {
                this.scrollTarget = 0;
            }
        };
        this.onHoverLeave = (e: PointerEvent) => {
            if (e.pointerType === "mouse") {
                this.scrollTarget = 1;
            }
        };
        window.addEventListener("pointermove", this.onHoverEnter, { passive: true });
        document.addEventListener("pointerleave", this.onHoverLeave, { passive: true });

        // 6 层透视景深森林 + 5 层草坡，拆分为 4 组 WebGL 画布以穿插 5 层落叶与 2 层 overlay 丁达尔光：
        // - 素材分布：第 1 层 100% 偏绿(tree2.svg)，第 6 层 100% 偏蓝(tree1.svg)，中间逐层过渡
        // - 模糊：第 1、2 层完全清晰 (blur=0)，第 3 层开始模糊并逐层加深 (1.8 -> 4.0 -> 6.8 -> 10.5)
        // - 透视：树木近大远小、草坡近低远高且越深越偏背景暗蓝、滚动近快远慢
        if (deepContainer) {
            this.deepCanvas = new WebGLForestCanvas(deepContainer, [
                // 第 6 层（最深远雾林）：100% 偏蓝素材(tree1.svg)，挂极远重虚化微光（起点最低、最细最淡）
                {
                    type: "trees",
                    config: {
                        sources: [
                            { src: "./statics/imgs/tree1.svg", weight: 1.0, alpha: 1.0 },
                        ],
                        tyndall: {
                            count: 3,
                            opacity: 0.13,
                            topWidthMin: 0.0094,
                            topWidthMax: 0.0144,
                            spread: 2.15,
                            dofBlur: 0.91,
                        },
                        opacity: 0.42,
                        depth: 0.1,
                        scrollSpeed: 0.001,
                        scaleYMin: 0.44,
                        scaleYMax: 0.54,
                        gapMin: -0.02,
                        gapMax: 0.04,
                        anchorBottom: -0.1,
                        blur: 10.5,
                        bendAmp: 0.01,
                        bendPower: 1.75,
                        swayFreq: 0.2,
                    },
                },
                // 极远草坡（基线最高，柔和暗蓝融入远林）
                {
                    type: "repeating",
                    config: {
                        src: "./statics/imgs/shrub.svg",
                        mode: "shrub",
                        fogAmount: 0.64,
                        opacity: 0.24,
                        depth: 0.15,
                        scrollSpeed: 0.0013,
                        scaleY: 0.13,
                        anchorBottom: -0.1,
                        offsetX: 0.18,
                        blur: 6.0,
                        bendAmp: 0.004,
                        bendPower: 1.5,
                        swayFreq: 0.21,
                        waveFreq: 2.2,
                        flutter: 0.0007,
                        phase: 0.2,
                    },
                },
            ]);
        }

        if (farContainer) {
            this.farCanvas = new WebGLForestCanvas(farContainer, [
                // 第 5 层（远景密林）：85% 偏蓝 + 15% 偏绿，挂远景虚化纤细光束
                {
                    type: "trees",
                    config: {
                        sources: [
                            { src: "./statics/imgs/tree1.svg", weight: 0.85, alpha: 1.0 },
                            { src: "./statics/imgs/tree2.svg", weight: 0.15, indices: [1, 2, 3], alpha: 0.26 },
                        ],
                        tyndall: {
                            count: 4,
                            opacity: 0.18,
                            topWidthMin: 0.0113,
                            topWidthMax: 0.0173,
                            spread: 2.15,
                            dofBlur: 0.6,
                        },
                        opacity: 0.55,
                        depth: 0.22,
                        scrollSpeed: 0.0019,
                        scaleYMin: 0.54,
                        scaleYMax: 0.63,
                        gapMin: 0.01,
                        gapMax: 0.08,
                        anchorBottom: -0.08,
                        blur: 6.8,
                        bendAmp: 0.013,
                        bendPower: 1.72,
                        swayFreq: 0.24,
                    },
                },
                // 远景草坡（基线 -0.073，偏向暗蓝）
                {
                    type: "repeating",
                    config: {
                        src: "./statics/imgs/shrub.svg",
                        mode: "shrub",
                        fogAmount: 0.52,
                        opacity: 0.34,
                        depth: 0.29,
                        scrollSpeed: 0.0023,
                        scaleY: 0.138,
                        anchorBottom: -0.073,
                        offsetX: 0.48,
                        blur: 3.5,
                        bendAmp: 0.006,
                        bendPower: 1.48,
                        swayFreq: 0.25,
                        waveFreq: 2.5,
                        flutter: 0.0009,
                        phase: 1.4,
                    },
                },
                // 第 4 层（中远景）：70% 偏蓝 + 30% 偏绿，挂中远景柔和纤细光束
                {
                    type: "trees",
                    config: {
                        sources: [
                            { src: "./statics/imgs/tree1.svg", weight: 0.7, alpha: 1.0 },
                            { src: "./statics/imgs/tree2.svg", weight: 0.3, indices: [1, 2, 3], alpha: 0.32 },
                        ],
                        tyndall: {
                            count: 4,
                            opacity: 0.23,
                            topWidthMin: 0.0132,
                            topWidthMax: 0.0202,
                            spread: 2.15,
                            dofBlur: 0.35,
                        },
                        opacity: 0.72,
                        depth: 0.36,
                        scrollSpeed: 0.0029,
                        scaleYMin: 0.64,
                        scaleYMax: 0.73,
                        gapMin: 0.04,
                        gapMax: 0.13,
                        avoidOverlap: 0.055,
                        anchorBottom: -0.06,
                        blur: 4.0,
                        bendAmp: 0.016,
                        bendPower: 1.68,
                        swayFreq: 0.28,
                    },
                },
                // 中景草坡（基线 -0.046，中度暗蓝压暗）
                {
                    type: "repeating",
                    config: {
                        src: "./statics/imgs/shrub.svg",
                        mode: "shrub",
                        fogAmount: 0.4,
                        opacity: 0.46,
                        depth: 0.44,
                        scrollSpeed: 0.0034,
                        scaleY: 0.146,
                        anchorBottom: -0.046,
                        offsetX: 0.76,
                        blur: 1.6,
                        bendAmp: 0.008,
                        bendPower: 1.44,
                        swayFreq: 0.3,
                        waveFreq: 2.8,
                        flutter: 0.0012,
                        phase: 2.6,
                    },
                },
            ]);
        }

        if (midContainer) {
            this.midCanvas = new WebGLForestCanvas(midContainer, [
                // 第 3 层（中近景）：55% 偏绿 + 45% 偏蓝，挂中近景较清晰的纤细光束（位于前两层清晰树干之后）
                {
                    type: "trees",
                    config: {
                        sources: [
                            { src: "./statics/imgs/tree2.svg", weight: 0.55, indices: [1, 2, 3], alpha: 0.36 },
                            { src: "./statics/imgs/tree1.svg", weight: 0.45, alpha: 1.0 },
                        ],
                        tyndall: {
                            count: 3,
                            opacity: 0.28,
                            topWidthMin: 0.015,
                            topWidthMax: 0.023,
                            spread: 2.15,
                            dofBlur: 0.16,
                        },
                        opacity: 0.92,
                        depth: 0.52,
                        scrollSpeed: 0.0042,
                        scaleYMin: 0.74,
                        scaleYMax: 0.82,
                        gapMin: 0.08,
                        gapMax: 0.19,
                        avoidOverlap: 0.08,
                        anchorBottom: -0.04,
                        blur: 1.8,
                        bendAmp: 0.02,
                        bendPower: 1.65,
                        swayFreq: 0.32,
                    },
                },
                // 中近景草丛（基线 -0.019，轻微暗蓝）
                {
                    type: "repeating",
                    config: {
                        src: "./statics/imgs/shrub.svg",
                        mode: "shrub",
                        fogAmount: 0.27,
                        opacity: 0.62,
                        depth: 0.62,
                        scrollSpeed: 0.0048,
                        scaleY: 0.154,
                        anchorBottom: -0.019,
                        offsetX: -0.2,
                        blur: 0,
                        bendAmp: 0.009,
                        bendPower: 1.4,
                        swayFreq: 0.32,
                        waveFreq: 3.0,
                        flutter: 0.0014,
                        phase: 4.1,
                    },
                },
                // 第 2 层（近景）：80% 偏绿 + 20% 偏蓝，挂稀疏清晰的近景丁达尔光束
                {
                    type: "trees",
                    config: {
                        sources: [
                            { src: "./statics/imgs/tree2.svg", weight: 0.8, indices: [1, 2, 3], alpha: 0.58 },
                            { src: "./statics/imgs/tree1.svg", weight: 0.2, alpha: 1.0 },
                        ],
                        tyndall: {
                            count: 2,
                            opacity: 0.26,
                            topWidthMin: 0.0169,
                            topWidthMax: 0.0259,
                            spread: 2.15,
                            dofBlur: 0.06,
                        },
                        opacity: 0.95,
                        depth: 0.72,
                        scrollSpeed: 0.0057,
                        scaleYMin: 0.84,
                        scaleYMax: 0.92,
                        gapMin: 0.1,
                        gapMax: 0.22,
                        avoidOverlap: 0.105,
                        anchorBottom: -0.02,
                        blur: 0,
                        bendAmp: 0.024,
                        bendPower: 1.65,
                        swayFreq: 0.36,
                    },
                },
            ]);
        }

        if (frontContainer) {
            this.frontCanvas = new WebGLForestCanvas(frontContainer, [
                // 近景草丛（夹在第 2 层与第 1 层树之间，基线 0.008）
                {
                    type: "repeating",
                    config: {
                        src: "./statics/imgs/shrub.svg",
                        mode: "shrub",
                        fogAmount: 0.13,
                        opacity: 0.82,
                        depth: 0.82,
                        scrollSpeed: 0.0064,
                        scaleY: 0.16,
                        anchorBottom: 0.008,
                        offsetX: 0.35,
                        blur: 0,
                        bendAmp: 0.011,
                        bendPower: 1.39,
                        swayFreq: 0.36,
                        waveFreq: 3.2,
                        flutter: 0.0016,
                        phase: 3.1,
                    },
                },
                // 第 1 层（最近前景树）：保持大小不变（0.96~1.00），偶尔一道轻柔前景丁达尔光掠过
                {
                    type: "trees",
                    config: {
                        sources: [
                            { src: "./statics/imgs/tree2.svg", weight: 1.0, indices: [1, 2, 3], alpha: 0.88 },
                        ],
                        tyndall: {
                            count: 1,
                            opacity: 0.22,
                            topWidthMin: 0.0188,
                            topWidthMax: 0.0289,
                            spread: 2.15,
                            dofBlur: 0.02,
                        },
                        opacity: 1.0,
                        depth: 0.92,
                        scrollSpeed: 0.0074,
                        scaleYMin: 0.96,
                        scaleYMax: 0.99,
                        tallChance: 0.3,
                        tallScaleMin: 0.995,
                        tallScaleMax: 1.0,
                        gapMin: 0.14,
                        gapMax: 0.3,
                        avoidOverlap: 0.13,
                        anchorBottom: 0.0,
                        blur: 0,
                        bendAmp: 0.028,
                        bendPower: 1.6,
                        swayFreq: 0.4,
                    },
                },
                // 最前景草丛（近低远高透视：压低贴近底边，保持原色最鲜亮）
                {
                    type: "repeating",
                    config: {
                        src: "./statics/imgs/shrub.svg",
                        mode: "shrub",
                        fogAmount: 0,
                        opacity: 1.0,
                        depth: 1.04,
                        scrollSpeed: 0.0084,
                        scaleY: 0.155,
                        anchorBottom: 0.035,
                        offsetX: -0.04,
                        blur: 0,
                        bendAmp: 0.012,
                        bendPower: 1.38,
                        swayFreq: 0.4,
                        waveFreq: 3.4,
                        flutter: 0.0018,
                        phase: 1.7,
                    },
                },
            ]);
        }

        const canvases = [this.deepCanvas, this.farCanvas, this.midCanvas, this.frontCanvas].filter(
            (c): c is WebGLForestCanvas => c !== null
        );
        if (canvases.length > 0) {
            let done = 0;
            this.ready = Promise.all(
                canvases.map((c) =>
                    c.ready.then(() => {
                        done++;
                        this.loadRatio = done / canvases.length;
                        for (let i = 0; i < this.progressListeners.length; i++) {
                            this.progressListeners[i](this.loadRatio);
                        }
                    })
                )
            ).then(() => {
                this.loadRatio = 1;
            });
        } else {
            this.loadRatio = 1;
            this.ready = Promise.resolve();
        }

        this.lastTime = performance.now();
        this.tick(this.lastTime);
    }

    onLoadProgress(cb: (ratio: number) => void) {
        this.progressListeners.push(cb);
        if (this.loadRatio > 0) {
            cb(this.loadRatio);
        }
    }

    bindParallaxElement(
        el: HTMLElement | null,
        depthX: number,
        depthY: number,
        floatAmp: number = 0,
        floatFreq: number = 0.75,
        floatPhase: number = 0
    ) {
        this.parallax.addDomTarget(el, depthX, depthY, floatAmp, floatFreq, floatPhase);
    }

    private tick = (now: number) => {
        if (this.destroyed) {
            return;
        }
        this.rafId = requestAnimationFrame(this.tick);

        if (document.hidden) {
            this.lastTime = now;
            return;
        }

        const dt = Math.min(Math.max((now - this.lastTime) / 1000, 0), 0.05);
        this.lastTime = now;

        this.parallax.update(dt);

        // 平滑指数惯性：鼠标放上去时缓缓停下，离开时缓缓起步
        const easeRate = this.scrollTarget < this.scrollFactor ? 1.15 : 0.85;
        this.scrollFactor += (this.scrollTarget - this.scrollFactor) * (1 - Math.exp(-easeRate * dt));
        if (this.scrollTarget === 0 && this.scrollFactor < 0.002) {
            this.scrollFactor = 0;
        }
        const scrollDt = dt * this.scrollFactor;
        this.scrollClock += scrollDt;

        const elapsed = typeof ForestWind !== "undefined" ? ForestWind.getElapsed() : now / 1000;
        const wind = typeof ForestWind !== "undefined" ? ForestWind.getGlobalGust(elapsed) : 0.6;

        let carryNeighbor: BakedTreeBand | null = null;
        if (this.deepCanvas) {
            this.deepCanvas.render(elapsed, dt, this.scrollClock, scrollDt, wind, this.parallax.x, null);
            const bands = this.deepCanvas.getTreeBands();
            if (bands.length > 0) carryNeighbor = bands[bands.length - 1];
        }
        if (this.farCanvas) {
            this.farCanvas.render(elapsed, dt, this.scrollClock, scrollDt, wind, this.parallax.x, carryNeighbor);
            const bands = this.farCanvas.getTreeBands();
            if (bands.length > 0) carryNeighbor = bands[bands.length - 1];
        }
        if (this.midCanvas) {
            this.midCanvas.render(elapsed, dt, this.scrollClock, scrollDt, wind, this.parallax.x, carryNeighbor);
            const bands = this.midCanvas.getTreeBands();
            if (bands.length > 0) carryNeighbor = bands[bands.length - 1];
        }
        if (this.frontCanvas) {
            this.frontCanvas.render(elapsed, dt, this.scrollClock, scrollDt, wind, this.parallax.x, carryNeighbor);
        }
    }

    destroy() {
        this.destroyed = true;
        if (this.rafId !== null) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
        window.removeEventListener("pointermove", this.onHoverEnter);
        document.removeEventListener("pointerleave", this.onHoverLeave);
        this.parallax.destroy();
        if (this.deepCanvas) this.deepCanvas.destroy();
        if (this.farCanvas) this.farCanvas.destroy();
        if (this.midCanvas) this.midCanvas.destroy();
        if (this.frontCanvas) this.frontCanvas.destroy();
    }
}
