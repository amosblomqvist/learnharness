"use client";

import { createContext } from "react";
import type { JobRecord } from "@/src/core";

// Chat does the one central fetch of the job list; job surfaces only render it.
export const JobsContext = createContext<JobRecord[]>([]);
