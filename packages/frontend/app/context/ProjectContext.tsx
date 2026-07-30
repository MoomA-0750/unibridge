"use client";

import { createContext, useContext } from "react";
import type { Project } from "@/lib/types";

type ProjectContextValue = {
  current: Project | null;
  setCurrent: (project: Project | null) => void;
};

export const ProjectContext = createContext<ProjectContextValue | null>(null);

/**
 * dockviewのパネルはReact Portal経由でマウントされるが、Reactのcontextは
 * portal境界を越えて伝播するため、パネル側は素直にuseContextで読める。
 */
export function useProjectContext(): ProjectContextValue {
  const ctx = useContext(ProjectContext);
  if (!ctx) {
    throw new Error("useProjectContext must be used within ProjectContext.Provider");
  }
  return ctx;
}
