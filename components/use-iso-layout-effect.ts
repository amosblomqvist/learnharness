"use client";

import { useEffect, useLayoutEffect } from "react";

/** SSR-safe useLayoutEffect: runs useLayoutEffect in the browser, useEffect on the server. */
export const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
