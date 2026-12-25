import { useEffect, useState } from "react";

/** The nearest ancestor that scrolls vertically, or null for the viewport. */
function scrollParent(element: Element): Element | null {
  for (
    let parent = element.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === "auto" || overflowY === "scroll") return parent;
  }
  return null;
}

/**
 * Mounts children once the element comes within `rootMargin` of the
 * viewport, and keeps them mounted after that, so scrolling back does not
 * re-run the queries. Without IntersectionObserver it mounts at once.
 */
export function useSeenOnce(rootMargin: string) {
  // A callback ref in state, so the observer follows the element when an
  // empty report's frame is replaced by its layout.
  const [element, ref] = useState<HTMLDivElement | null>(null);
  const [seen, setSeen] = useState(
    () => typeof IntersectionObserver === "undefined",
  );

  useEffect(() => {
    if (seen || !element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      // The margin must extend the box that actually clips the tile: with the
      // viewport as root, tiles hidden by a scrolling panel never pre-load.
      { root: scrollParent(element), rootMargin },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, rootMargin, seen]);

  return { ref, seen };
}
