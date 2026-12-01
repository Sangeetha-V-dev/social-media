"use client";

import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { cn } from "@/lib/utils/cn";

import { IconButton } from "./icon-button";

export type ToastVariant = "success" | "error" | "info" | "warning";

export type ToastOptions = {
  title: string;
  description?: string;
  variant?: ToastVariant;
  /** Milliseconds before the toast is removed. 0 keeps it until dismissed. Default: 5000, errors 0. */
  duration?: number;
};

export type ToastApi = {
  /** Shows a toast and returns its id. */
  toast: (options: ToastOptions) => number;
  success: (title: string, description?: string) => number;
  error: (title: string, description?: string) => number;
  dismiss: (id: number) => void;
};

type ToastItem = {
  id: number;
  title: string;
  description?: string;
  variant: ToastVariant;
};

const DEFAULT_DURATION_MS = 5000;

const ICONS: Record<ToastVariant, ReactNode> = {
  success: <CircleCheck aria-hidden="true" className="size-5 shrink-0 text-success" />,
  error: <CircleAlert aria-hidden="true" className="size-5 shrink-0 text-danger" />,
  info: <Info aria-hidden="true" className="size-5 shrink-0 text-info" />,
  warning: <TriangleAlert aria-hidden="true" className="size-5 shrink-0 text-warning" />,
};

const ToastContext = createContext<ToastApi | null>(null);

/** Returns the toast functions. Must be used under `ToastProvider`. */
export function useToast(): ToastApi {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast must be used inside <ToastProvider>.");
  return context;
}

export type ToastProviderProps = {
  children: ReactNode;
  /** Class for the fixed region that holds the toasts. */
  className?: string;
};

/** Mount once near the root. Renders the live region and provides `useToast`. */
export function ToastProvider({ children, className }: ToastProviderProps) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextIdRef = useRef(1);
  const timersRef = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    clearTimeout(timersRef.current.get(id));
    timersRef.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const toast = useCallback(
    ({ title, description, variant = "info", duration }: ToastOptions) => {
      const id = nextIdRef.current;
      nextIdRef.current += 1;
      setToasts((current) => [...current, { id, title, description, variant }]);
      // Errors stay until dismissed so they are not missed.
      const ms = duration ?? (variant === "error" ? 0 : DEFAULT_DURATION_MS);
      if (ms > 0) {
        timersRef.current.set(
          id,
          setTimeout(() => dismiss(id), ms),
        );
      }
      return id;
    },
    [dismiss],
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      toast,
      dismiss,
      success: (title, description) => toast({ title, description, variant: "success" }),
      error: (title, description) => toast({ title, description, variant: "error" }),
    }),
    [toast, dismiss],
  );

  return (
    <ToastContext value={api}>
      {children}
      <div
        role="region"
        aria-label="Notifications"
        aria-live="polite"
        className={cn(
          "pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col items-end gap-2",
          className,
        )}
      >
        {toasts.map((item) => (
          <div
            key={item.id}
            role={item.variant === "error" ? "alert" : "status"}
            className="pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-card border border-border bg-surface p-3 text-sm text-text shadow-popover"
          >
            {ICONS[item.variant]}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
              <p className="font-medium">{item.title}</p>
              {item.description ? <p className="text-muted">{item.description}</p> : null}
            </div>
            <IconButton
              aria-label={`Dismiss notification: ${item.title}`}
              size="sm"
              className="-my-1 -mr-1"
              onClick={() => dismiss(item.id)}
            >
              <X aria-hidden="true" />
            </IconButton>
          </div>
        ))}
      </div>
    </ToastContext>
  );
}
