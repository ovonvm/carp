/**
 * 一层很轻的环境动效：只画在 #skin-stage 里，位于界面内容之后。
 * 设计目标：看得见气氛，但永远抢不过文字与操作。
 */

const CONFIGS = {
  drawer: {
    type: "dust",
    count: 34,
    colors: ["#2f5a49", "#b58a4b"],
    alpha: 0.22,
    speed: 0.012,
    size: [0.8, 2.1],
  },
  harbor: {
    type: "stars",
    count: 92,
    colors: ["#e9dfc6", "#e7a34b"],
    alpha: 0.55,
    speed: 0.004,
    size: [0.5, 1.5],
  },
  expiry: {
    type: "dust",
    count: 26,
    colors: ["#a63a2b", "#2a251d"],
    alpha: 0.13,
    speed: 0.006,
    size: [0.7, 1.8],
  },
  blank: {
    type: "grid",
    count: 0,
    colors: ["#2547ff"],
    alpha: 0.10,
    speed: 0.002,
    size: [0.7, 1.1],
  },
  dry: {
    type: "motes",
    count: 30,
    colors: ["#dd5535", "#f0c96a"],
    alpha: 0.20,
    speed: 0.008,
    size: [1.2, 3.2],
  },
  radio: {
    type: "wave",
    count: 0,
    colors: ["#e7a34b"],
    alpha: 0.30,
    speed: 0.016,
    size: [1, 1],
  },
  grow: {
    type: "leaves",
    count: 18,
    colors: ["#3f6b46", "#b7c99b", "#d4a347"],
    alpha: 0.18,
    speed: 0.006,
    size: [3, 7],
  },
};

function rand(min, max) {
  return min + Math.random() * (max - min);
}

function hexA(hex, alpha) {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
  const n = Number.parseInt(full, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function mountAmbient(ctx, kind) {
  const cfg = CONFIGS[kind];
  if (!cfg) return undefined;

  const canvas = document.createElement("canvas");
  canvas.className = "weekly-ambient";
  canvas.setAttribute("aria-hidden", "true");
  ctx.stage.appendChild(canvas);
  const g = canvas.getContext("2d");
  if (!g) {
    canvas.remove();
    return undefined;
  }

  let width = 0;
  let height = 0;
  let dpr = 1;
  let raf = 0;
  let last = 0;
  let stopped = false;
  let items = [];

  const alpha = cfg.alpha * (ctx.mode === "dark" ? 1.25 : 1);

  function build() {
    items = [];
    if (cfg.type === "grid") {
      const step = 46;
      for (let y = step; y < height; y += step) {
        for (let x = step; x < width; x += step) {
          items.push({ x, y, r: rand(cfg.size[0], cfg.size[1]), phase: Math.random() * 6.28 });
        }
      }
      return;
    }
    if (cfg.type === "wave") return;
    for (let i = 0; i < cfg.count; i += 1) {
      const color = cfg.colors[i % cfg.colors.length];
      items.push({
        x: rand(0, width),
        y: rand(0, height),
        r: rand(cfg.size[0], cfg.size[1]),
        color,
        phase: Math.random() * 6.28,
        drift: rand(0.35, 1),
        vx: rand(-1, 1) * cfg.speed,
        vy: cfg.type === "motes" ? -Math.abs(rand(0.2, 1)) * cfg.speed : rand(-0.4, 0.4) * cfg.speed,
        angle: rand(0, 6.28),
        spin: rand(-0.0005, 0.0005),
      });
    }
  }

  function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    build();
    if (ctx.reducedMotion) render(performance.now());
  }

  function drawDust(now) {
    for (const p of items) {
      p.x += p.vx * 16;
      p.y += p.vy * 16;
      if (p.x < -20) p.x = width + 20;
      if (p.x > width + 20) p.x = -20;
      if (p.y < -20) p.y = height + 20;
      if (p.y > height + 20) p.y = -20;
      const shimmer = 0.55 + 0.45 * Math.sin(now * 0.0006 + p.phase);
      g.fillStyle = hexA(p.color, alpha * shimmer);
      g.beginPath();
      g.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      g.fill();
    }
  }

  function drawStars(now) {
    for (const p of items) {
      const twinkle = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(now * 0.0012 + p.phase));
      g.fillStyle = hexA(p.color, alpha * twinkle);
      g.beginPath();
      g.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      g.fill();
      if (p.r > 1.15) {
        g.strokeStyle = hexA(p.color, alpha * twinkle * 0.35);
        g.lineWidth = 0.5;
        g.beginPath();
        g.moveTo(p.x - p.r * 3, p.y);
        g.lineTo(p.x + p.r * 3, p.y);
        g.moveTo(p.x, p.y - p.r * 3);
        g.lineTo(p.x, p.y + p.r * 3);
        g.stroke();
      }
    }
  }

  function drawMotes(now) {
    for (const p of items) {
      p.x += Math.sin(now * 0.0004 + p.phase) * 0.18;
      p.y += p.vy * 16;
      if (p.y < -20) {
        p.y = height + 20;
        p.x = rand(0, width);
      }
      const glow = 0.45 + 0.55 * Math.sin(now * 0.0008 + p.phase);
      g.fillStyle = hexA(p.color, alpha * glow);
      g.beginPath();
      g.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = hexA(p.color, alpha * glow * 0.18);
      g.beginPath();
      g.arc(p.x, p.y, p.r * 4, 0, Math.PI * 2);
      g.fill();
    }
  }

  function drawGrid(now) {
    for (const p of items) {
      const pulse = 0.45 + 0.55 * Math.sin(now * 0.0005 + p.phase);
      g.fillStyle = hexA(p.color, alpha * pulse);
      g.beginPath();
      g.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      g.fill();
    }
  }

  function drawLeaves(now) {
    for (const p of items) {
      p.x += Math.sin(now * 0.00035 + p.phase) * 0.25;
      p.y += Math.cos(now * 0.00028 + p.phase) * 0.18;
      p.angle += p.spin * 16;
      g.save();
      g.translate(p.x, p.y);
      g.rotate(p.angle);
      g.fillStyle = hexA(p.color, alpha * (0.5 + 0.5 * Math.sin(now * 0.0005 + p.phase)));
      g.beginPath();
      g.ellipse(0, 0, p.r, p.r * 0.38, 0, 0, Math.PI * 2);
      g.fill();
      g.restore();
    }
  }

  function drawWave(now) {
    const base = height * 0.78;
    const amplitude = Math.min(34, height * 0.04);
    g.lineWidth = 1;
    for (let line = 0; line < 3; line += 1) {
      g.strokeStyle = hexA(cfg.colors[0], alpha * (0.55 - line * 0.13));
      g.beginPath();
      for (let x = 0; x <= width; x += 8) {
        const y =
          base +
          line * 9 +
          Math.sin(x * 0.012 + now * 0.0012 + line * 1.7) * amplitude * (0.5 + line * 0.2) +
          Math.sin(x * 0.031 - now * 0.0008) * amplitude * 0.25;
        if (x === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.stroke();
    }
  }

  function render(now) {
    g.clearRect(0, 0, width, height);
    if (cfg.type === "dust") drawDust(now);
    else if (cfg.type === "stars") drawStars(now);
    else if (cfg.type === "motes") drawMotes(now);
    else if (cfg.type === "grid") drawGrid(now);
    else if (cfg.type === "leaves") drawLeaves(now);
    else if (cfg.type === "wave") drawWave(now);
  }

  function loop(now) {
    if (stopped) return;
    if (!document.hidden) render(now);
    last = now;
    raf = requestAnimationFrame(loop);
  }

  function onVisibility() {
    if (!document.hidden) {
      last = performance.now();
      if (ctx.reducedMotion) render(performance.now());
    }
  }

  function cleanup() {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(raf);
    window.removeEventListener("resize", resize);
    document.removeEventListener("visibilitychange", onVisibility);
    canvas.remove();
  }

  resize();
  window.addEventListener("resize", resize);
  document.addEventListener("visibilitychange", onVisibility);
  ctx.signal.addEventListener("abort", cleanup, { once: true });

  if (ctx.reducedMotion) render(0);
  else raf = requestAnimationFrame(loop);

  return cleanup;
}
