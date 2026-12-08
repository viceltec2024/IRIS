"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Toro de partículas en canvas 2D. Es un visual, no una métrica.
 * Se pausa solo si la pestaña está oculta o el usuario lo pide.
 */
export default function IrisConsoleEye({ label, pauseLabel, resumeLabel }: { label: string; pauseLabel: string; resumeLabel: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const count = 280;
    const particles = Array.from({ length: count }, (_, index) => ({
      u: (index / count) * Math.PI * 2,
      v: ((index * 17) % count) / count * Math.PI * 2,
      speed: 0.003 + (index % 5) * 0.00045,
    }));
    let raf = 0;
    let running = true;

    const frame = () => {
      if (!running) return;
      const width = Math.max(200, canvas.clientWidth || 320);
      const height = 220;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.floor(width * ratio) || canvas.height !== Math.floor(height * ratio)) {
        canvas.width = Math.floor(width * ratio);
        canvas.height = Math.floor(height * ratio);
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      const cx = width / 2;
      const cy = height / 2;
      const scale = Math.min(width, height) * 0.34;
      const spin = reduce || paused || document.hidden ? 0 : 0.008;
      for (const particle of particles) {
        if (spin) particle.u += particle.speed;
        const major = 1;
        const minor = 0.38;
        const x = (major + minor * Math.cos(particle.v)) * Math.cos(particle.u);
        const y = minor * Math.sin(particle.v) * 0.72;
        const z = (major + minor * Math.cos(particle.v)) * Math.sin(particle.u);
        const depth = (z + 1.6) / 3.2;
        const px = cx + x * scale;
        const py = cy + y * scale;
        context.beginPath();
        context.fillStyle = depth > 0.55 ? `rgba(80, 255, 196, ${0.25 + depth * 0.7})` : `rgba(80, 190, 255, ${0.15 + depth * 0.5})`;
        context.arc(px, py, 0.7 + depth * 1.5, 0, Math.PI * 2);
        context.fill();
      }
      context.beginPath();
      context.strokeStyle = "rgba(120, 255, 210, 0.35)";
      context.arc(cx, cy, Math.min(width, height) * 0.08, 0, Math.PI * 2);
      context.stroke();
      if (!reduce && !paused && !document.hidden) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    const onVisible = () => {
      if (!document.hidden && !paused && !reduce) raf = requestAnimationFrame(frame);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      running = false;
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [paused]);

  return <div className="iris-eye">
    <canvas ref={canvasRef} aria-hidden="true" />
    <p>{label}</p>
    <button type="button" onClick={() => setPaused(value => !value)}>{paused ? resumeLabel : pauseLabel}</button>
  </div>;
}
