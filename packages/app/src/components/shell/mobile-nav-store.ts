import { create } from "zustand";

/** The navigation drawer of a narrow window; the top bar opens it. */
export const useMobileNav = create<{
  open: boolean;
  setOpen: (open: boolean) => void;
}>((set) => ({ open: false, setOpen: (open) => set({ open }) }));
