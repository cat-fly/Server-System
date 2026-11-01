import { useEffect, useMemo, useRef, useState } from 'react';
import { PasswordInput } from '../components/PasswordInput';
import { api } from '../lib/api';

/** Deterministic star field so the layout stays stable across renders. */
function makeStars(count: number, seed: number) {
  let state = seed >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: count }, () => ({
    left: random() * 100,
    top: random() * 100,
    delay: random() * 6,
    duration: 2.8 + random() * 4.8,
    opacity: 0.35 + random() * 0.6,
  }));
}

export default function LoginPage({
  onLoggedIn,
  error,
}: {
  onLoggedIn: () => void;
  error?: string | null;
}) {
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const bgRef = useRef<HTMLDivElement>(null);
  const starLayers = useMemo(() => [
    makeStars(110, 20261031),
    makeStars(70, 7717),
    makeStars(34, 90210),
  ], []);

  // Cursor spotlight + drifting sparks over the animated background.
  useEffect(() => {
    const host = bgRef.current;
    if (!host) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (window.matchMedia('(pointer: coarse)').matches) return;

    let raf = 0;
    let targetX = 0;
    let targetY = 0;
    let glowX = 0;
    let glowY = 0;
    let lastSpark = 0;

    const SPARK_COLORS = [
      { dot: 'rgba(186, 230, 253, 0.9)', glow: 'rgba(56, 189, 248, 0.7)' },
      { dot: 'rgba(196, 181, 253, 0.85)', glow: 'rgba(129, 140, 248, 0.65)' },
      { dot: 'rgba(153, 246, 228, 0.85)', glow: 'rgba(45, 212, 191, 0.55)' },
    ];

    const spawnSpark = (x: number, y: number, burst: number) => {
      for (let index = 0; index < burst; index += 1) {
        const spark = document.createElement('span');
        const angle = Math.random() * Math.PI * 2;
        const distance = 6 + Math.random() * 22;
        const size = 1.5 + Math.random() * 2.2;
        const color = SPARK_COLORS[Math.floor(Math.random() * SPARK_COLORS.length)];
        spark.className = 'cursor-spark';
        spark.style.left = `${x + (Math.random() - 0.5) * 8}px`;
        spark.style.top = `${y + (Math.random() - 0.5) * 8}px`;
        spark.style.width = `${size}px`;
        spark.style.height = `${size}px`;
        spark.style.margin = `${-size / 2}px 0 0 ${-size / 2}px`;
        spark.style.animationDuration = `${0.5 + Math.random() * 0.4}s`;
        spark.style.background = color.dot;
        spark.style.boxShadow = `0 0 6px ${color.glow}`;
        spark.style.setProperty('--sx', `${Math.cos(angle) * distance}px`);
        spark.style.setProperty('--sy', `${Math.sin(angle) * distance}px`);
        host.appendChild(spark);
        spark.addEventListener('animationend', () => spark.remove(), { once: true });
      }
      while (host.querySelectorAll('.cursor-spark').length > 64) {
        host.querySelector('.cursor-spark')?.remove();
      }
    };

    const onMove = (event: PointerEvent) => {
      const rect = host.getBoundingClientRect();
      targetX = event.clientX - rect.left;
      targetY = event.clientY - rect.top;
      host.classList.add('cursor-active');
      const now = performance.now();
      if (now - lastSpark > 32) {
        lastSpark = now;
        spawnSpark(targetX, targetY, 2);
      }
    };

    const tick = () => {
      glowX += (targetX - glowX) * 0.16;
      glowY += (targetY - glowY) * 0.16;
      host.style.setProperty('--mx', `${glowX}px`);
      host.style.setProperty('--my', `${glowY}px`);
      raf = requestAnimationFrame(tick);
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    raf = requestAnimationFrame(tick);
    return () => {
      window.removeEventListener('pointermove', onMove);
      cancelAnimationFrame(raf);
      host.querySelectorAll('.cursor-spark').forEach((spark) => spark.remove());
    };
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await api.login(account.trim(), password);
      setPassword('');
      onLoggedIn();
    } catch (err) {
      setFailed((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <div className="login-bg" ref={bgRef} aria-hidden="true">
        {starLayers.map((stars, layer) => (
          <div key={layer} className={`star-layer layer-${layer + 1}`}>
            {stars.map((star, index) => (
              <span
                key={index}
                className="star"
                style={{
                  left: `${star.left}%`,
                  top: `${star.top}%`,
                  opacity: star.opacity,
                  animationDelay: `${star.delay.toFixed(2)}s`,
                  animationDuration: `${star.duration.toFixed(2)}s`,
                  '--so': star.opacity.toFixed(2),
                } as React.CSSProperties}
              />
            ))}
          </div>
        ))}
        <div className="cursor-dot" />
      </div>

      <header className="login-brand">
        <div className="brand-mark">SS</div>
        <div>
          <b>Server System</b>
          <small>服务器状态监控与管理</small>
        </div>
      </header>

      <form className="login-card" onSubmit={submit}>
        <h1>登录</h1>
        <p>请使用账号密码登录管理平台。</p>

        <label className="field">
          <span>账号</span>
          <input
            className="text"
            value={account}
            autoFocus
            autoComplete="username"
            placeholder="请输入账号"
            onChange={(e) => setAccount(e.target.value)}
          />
        </label>

        <label className="field">
          <span>密码</span>
          <PasswordInput
            value={password}
            autoComplete="current-password"
            placeholder="请输入密码"
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>

        {(failed || error) && <div className="alert crit" style={{ marginTop: 12 }}>{failed || error}</div>}

        <button className="btn primary" type="submit" disabled={busy || !account || !password}>
          {busy ? '登录中…' : '登录'}
        </button>
      </form>
    </div>
  );
}