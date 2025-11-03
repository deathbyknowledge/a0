import type { Action } from "./types";
import { env } from "cloudflare:workers";

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

export function actionHash(a: Action): string {
  return `sha256:${stableStringify(a)}`;
}

export function stableStringify(o: any): string {
  const seen = new WeakSet();
  const s = (x: any): any => {
    if (x && typeof x === "object") {
      if (seen.has(x)) return null;
      seen.add(x);
      if (Array.isArray(x)) return x.map(s);
      return Object.keys(x)
        .sort()
        .reduce((acc, k) => {
          acc[k] = s(x[k]);
          return acc;
        }, {} as any);
    }
    return x;
  };
  return JSON.stringify(s(o));
}

function stripT(x: any): any {
  if (!x || typeof x !== "object") return x;
  if (Array.isArray(x)) return x.map(stripT);
  const out: any = {};
  for (const k of Object.keys(x).sort()) {
    if (k === "t") continue; // ignore time for cancellation semantics
    out[k] = stripT(x[k]);
  }
  return out;
}

export function actionCancelHash(a: Action): string {
  return `sha256:${stableStringify(stripT(a))}`;
}