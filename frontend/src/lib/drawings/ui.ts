import { create } from "zustand";

/** Active drawing tool (null = select/edit mode). Shared by the toolbar, the canvas and keyboard shortcuts. */
export const useTool = create<{ tool: string | null; set: (t: string | null) => void }>((set) => ({ tool: null, set: (tool) => set({ tool }) }));
