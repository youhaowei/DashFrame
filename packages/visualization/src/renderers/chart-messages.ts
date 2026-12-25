import type { ChartEncoding } from "@dashframe/types";

/** The x/y channels a chart still needs; every chart type draws both. */
export function missingChannels(encoding: ChartEncoding): string[] {
  return (["x", "y"] as const).filter((channel) => !encoding[channel]);
}

/**
 * Render an "incomplete encoding" message in the container using safe DOM methods.
 */
export function renderIncompleteEncoding(
  container: HTMLElement,
  missingChannels: string[],
): void {
  // Clear container safely
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }

  const channelList = missingChannels.map((c) => c.toUpperCase()).join(" and ");

  // Create wrapper div
  const wrapper = document.createElement("div");
  wrapper.style.cssText = `
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 100%;
    padding: 24px;
    text-align: center;
    color: var(--neutral-fg-subtle);
  `;

  // Create SVG icon
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.style.cssText =
    "width: 48px; height: 48px; margin-bottom: 12px; opacity: 0.5;";

  const path1 = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path1.setAttribute("d", "M3 3v18h18");
  path1.setAttribute("stroke-linecap", "round");
  path1.setAttribute("stroke-linejoin", "round");

  const path2 = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path2.setAttribute("d", "M18.7 8l-5.1 5.2-2.8-2.7L7 14.3");
  path2.setAttribute("stroke-linecap", "round");
  path2.setAttribute("stroke-linejoin", "round");

  svg.appendChild(path1);
  svg.appendChild(path2);

  // Create title text
  const title = document.createElement("p");
  title.style.cssText = "font-size: 14px; font-weight: 500; margin: 0 0 4px 0;";
  title.textContent = `Select ${channelList} axis`;

  // Create description text
  const desc = document.createElement("p");
  desc.style.cssText = "font-size: 12px; opacity: 0.7; margin: 0;";
  desc.textContent = "Configure the encoding to render this chart";

  wrapper.appendChild(svg);
  wrapper.appendChild(title);
  wrapper.appendChild(desc);
  container.appendChild(wrapper);
}

export function renderChartError(container: HTMLElement, error: unknown): void {
  console.error("[Chart] Error rendering chart:", error);
  const message = document.createElement("div");
  message.style.cssText =
    "color: red; padding: 16px; text-align: center; font-size: 12px;";
  message.textContent = `Failed to render chart: ${error instanceof Error ? error.message : "Unknown error"}`;
  container.replaceChildren(message);
}
