"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";

/** Width used before the container is measured (server render, tests). */
export const DEFAULT_CHART_WIDTH = 640;
const MIN_CHART_WIDTH = 280;

/**
 * Width of the chart container in CSS pixels, so the SVG is drawn at its real
 * size and text stays readable from 360px upward.
 */
export function useChartWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(DEFAULT_CHART_WIDTH);

  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const measured = entries[0]?.contentRect.width;
      if (measured && measured > 0) setWidth(Math.max(MIN_CHART_WIDTH, Math.round(measured)));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return [ref, width];
}

export type MarkProps = {
  ref: (element: SVGGElement | null) => void;
  tabIndex: 0 | -1;
  onFocus: () => void;
  onBlur: () => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onKeyDown: (event: KeyboardEvent<SVGGElement>) => void;
};

export type ChartMarks = {
  /** The mark whose exact value is shown: the hovered one, else the focused one. */
  active: number | null;
  getMarkProps: (index: number) => MarkProps;
};

/**
 * Hover and keyboard handling for the data marks of a chart.
 *
 * The chart is ONE tab stop (roving tabindex); arrow keys, Home and End move
 * between marks. `navigate` overrides the default previous/next order, for
 * example for a two-dimensional grid.
 */
export function useChartMarks(
  count: number,
  navigate?: (index: number, key: string) => number | null,
): ChartMarks {
  const elements = useRef(new Map<number, SVGGElement>());
  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [lastFocused, setLastFocused] = useState(0);
  const tabStop = Math.min(lastFocused, Math.max(0, count - 1));

  const getMarkProps = useCallback(
    (index: number): MarkProps => ({
      ref: (element) => {
        if (element) elements.current.set(index, element);
        else elements.current.delete(index);
      },
      tabIndex: index === tabStop ? 0 : -1,
      onFocus: () => {
        setFocused(index);
        setLastFocused(index);
      },
      onBlur: () => setFocused((current) => (current === index ? null : current)),
      onMouseEnter: () => setHovered(index),
      onMouseLeave: () => setHovered((current) => (current === index ? null : current)),
      onKeyDown: (event) => {
        let next: number | null | undefined = navigate?.(index, event.key);
        if (next === undefined) {
          if (event.key === "ArrowRight" || event.key === "ArrowDown") next = index + 1;
          else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = index - 1;
          else if (event.key === "Home") next = 0;
          else if (event.key === "End") next = count - 1;
          else next = null;
        }
        if (next === null) return;
        event.preventDefault();
        elements.current.get(Math.min(count - 1, Math.max(0, next)))?.focus();
      },
    }),
    [count, navigate, tabStop],
  );

  const active = hovered ?? focused;
  return { active: active !== null && active < count ? active : null, getMarkProps };
}
