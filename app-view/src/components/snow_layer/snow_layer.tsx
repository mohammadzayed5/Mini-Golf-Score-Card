"use client";

import { useEffect, useRef, useState } from "react";
import { SNOW_CONFIG, isInSnowWindow, snowUrlOverride } from "./snow_config";
import { startSnow } from "./snow_engine";
import styles from "./snow_layer.module.css";

/** Cursor and selection rules while a snowball is held (class set by the engine). */
const GRAB_CSS =
  "html.snow-grab,html.snow-grab *{cursor:grabbing!important;-webkit-user-select:none!important;user-select:none!important;-webkit-touch-callout:none!important}";

const RECHECK_MS = 60 * 60 * 1000; // re-check the date hourly, so it stops by itself after Dec 31

function readStored(): string | null {
  try {
    return window.localStorage.getItem(SNOW_CONFIG.storageKey);
  } catch {
    return null; // private window
  }
}

function writeStored(value: "on" | "off") {
  try {
    window.localStorage.setItem(SNOW_CONFIG.storageKey, value);
  } catch {
    // private window
  }
}

/**
 * Festive December snow for the landing page, matching Mohammad's other sites.
 * Flakes fall behind the content and pile on the element marked data-snow-pile.
 * Press and hold on empty page area (long-press on touch) to pack a snowball,
 * then release to throw it. Renders nothing outside the window or with
 * prefers-reduced-motion. Remove by deleting the single <SnowLayer /> mount.
 */
export function SnowLayer() {
  const skyRef = useRef<HTMLCanvasElement>(null);
  const fxRef = useRef<HTMLCanvasElement>(null);
  const [allowed, setAllowed] = useState(false);
  const [on, setOn] = useState(true);

  useEffect(() => {
    const override = snowUrlOverride();
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => {
      const inWindow = override === "on" || (SNOW_CONFIG.enabled && isInSnowWindow(new Date()));
      setAllowed(override !== "off" && inWindow && !reducedMotion.matches);
    };

    setOn(override === "on" || readStored() !== "off");
    update();
    reducedMotion.addEventListener("change", update);
    const timer = window.setInterval(update, RECHECK_MS);
    return () => {
      reducedMotion.removeEventListener("change", update);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const sky = skyRef.current;
    const fx = fxRef.current;
    if (!allowed || !on || !sky || !fx) return;
    return startSnow(sky, fx);
  }, [allowed, on]);

  if (!allowed) return null;

  const toggle = () => {
    const next = !on;
    setOn(next);
    writeStored(next ? "on" : "off");
  };
  const label = on ? "Turn snow off" : "Turn snow on";

  return (
    <>
      <style>{GRAB_CSS}</style>
      {on && (
        <>
          <canvas ref={skyRef} className={styles.sky} aria-hidden="true" />
          <canvas ref={fxRef} className={styles.fx} aria-hidden="true" />
        </>
      )}
      <button
        type="button"
        className={styles.toggle}
        onClick={toggle}
        aria-pressed={on}
        aria-label={label}
        title={label}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 2.5v19M3.8 7.25l16.4 9.5M20.2 7.25L3.8 16.75M9.5 4.2L12 6.4l2.5-2.2M9.5 19.8l2.5-2.2 2.5 2.2M3.9 10.6l3.2-.9-.8-3.2M20.1 13.4l-3.2.9.8 3.2M3.9 13.4l3.2.9-.8 3.2M20.1 10.6l-3.2-.9.8-3.2" />
        </svg>
      </button>
    </>
  );
}
