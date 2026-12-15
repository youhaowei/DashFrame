const tagText = {
  fill: "var(--access-art-tag-fg)",
  fontSize: 15,
  fontWeight: 600,
  letterSpacing: -0.25,
  textAnchor: "middle",
} as const;

/**
 * The illustration beside the hosted sign-in form: two pointers, "You" and
 * "Agent", working on one dashboard. Decorative; the caption carries the idea.
 */
export function AccessShowcase() {
  return (
    // Below md the figure leads the stacked card as a short header, so the
    // form's action lands in the lower half of a phone screen. The SVG is
    // scaled and shifted so its drawing (y 64–253 of the viewBox) fills the
    // top 160px; the caption follows in flow, so a wrap grows the header
    // instead of overlapping the drawing.
    <figure className="relative m-0 overflow-hidden rounded-inner bg-access-art-canvas text-access-art-ink max-md:order-first max-md:pt-40 max-md:pb-5">
      <svg
        viewBox="0 0 454 407"
        aria-hidden="true"
        className="absolute inset-0 size-full max-md:inset-auto max-md:top-[-32px] max-md:left-1/2 max-md:h-[293px] max-md:w-[327px] max-md:-translate-x-1/2"
      >
        <rect
          x="96"
          y="98"
          width="262"
          height="148"
          rx="14"
          fill="var(--access-art-tile)"
          stroke="var(--access-art-line)"
          className="drop-shadow-[0_5px_7px_var(--access-art-shadow)]"
        />
        <g fill="var(--access-art-rock)">
          <rect x="122" y="177" width="16" height="34" rx="3" />
          <rect x="145" y="149" width="16" height="62" rx="3" />
          <rect x="168" y="162" width="16" height="49" rx="3" />
          <rect
            x="191"
            y="133"
            width="16"
            height="78"
            rx="3"
            fill="var(--access-art-graphite)"
          />
          <rect x="214" y="146" width="16" height="65" rx="3" />
        </g>
        <rect
          x="247"
          y="125"
          width="94"
          height="94"
          rx="8"
          fill="none"
          stroke="var(--access-art-agent)"
          strokeWidth="1.5"
          opacity=".63"
        />
        <g fill="none" strokeWidth="14">
          <circle
            cx="294"
            cy="172"
            r="27"
            stroke="var(--access-art-agent-wash)"
          />
          <circle
            cx="294"
            cy="172"
            r="27"
            stroke="var(--access-art-agent)"
            strokeDasharray="108 170"
            transform="rotate(-90 294 172)"
          />
        </g>
        <g fill="var(--access-art-you)">
          <rect x="58" y="64" width="51" height="27" rx="7" />
          <text x="83.5" y="83" {...tagText}>
            You
          </text>
          <path
            d="M109 91 L135 100 L124 103 L132 111 L128 115 L120 107 L118 117 Z"
            stroke="var(--access-art-tile)"
            strokeWidth="2"
            strokeLinejoin="round"
            transform="rotate(180 122 104)"
          />
        </g>
        <g fill="var(--access-art-agent)">
          <path
            d="M325 203 L351 212 L340 215 L348 223 L344 227 L336 219 L334 229 Z"
            stroke="var(--access-art-tile)"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <rect x="345" y="226" width="66" height="27" rx="7" />
          <text x="378" y="245" {...tagText}>
            Agent
          </text>
        </g>
      </svg>
      <figcaption className="absolute inset-x-0 bottom-[16.7%] px-4 max-md:static max-md:text-base text-center text-lg leading-[1.3] font-semibold tracking-[-0.033em] lg:text-[22px]">
        Dashboards for you and your agents
      </figcaption>
    </figure>
  );
}
