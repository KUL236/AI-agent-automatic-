/** Pixi, the little rabbit. Pure SVG + CSS (see .pixi-* in index.css), so it is tiny, sharp on every phone and needs no image files. */
export type PixiMood = "idle" | "listening" | "thinking" | "speaking";

const FUR = "#fffaf5", EDGE = "#e3cdc3", PINK = "#ffb6c8", INK = "#2b2230";

export function PixiRabbit({ mood = "idle", size = 120, className = "" }: { mood?: PixiMood; size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 200 200" width={size} height={size} className={`pixi pixi-${mood} ${className}`} role="img" aria-label="Pixi the rabbit">
      <ellipse className="pixi-shadow" cx="100" cy="194" rx="46" ry="6" fill="#000" opacity=".2" />
      <g className="pixi-bob">
        {/* ears */}
        <g transform="rotate(-9 76 86)"><g className="pixi-ear pixi-ear-l">
          <ellipse cx="76" cy="46" rx="16" ry="40" fill={FUR} stroke={EDGE} strokeWidth="2.5" />
          <ellipse cx="76" cy="52" rx="8" ry="28" fill={PINK} />
        </g></g>
        <g transform="rotate(9 124 86)"><g className="pixi-ear pixi-ear-r">
          <ellipse cx="124" cy="46" rx="16" ry="40" fill={FUR} stroke={EDGE} strokeWidth="2.5" />
          <ellipse cx="124" cy="52" rx="8" ry="28" fill={PINK} />
        </g></g>
        {/* body, feet, scarf */}
        <ellipse cx="100" cy="166" rx="38" ry="26" fill={FUR} stroke={EDGE} strokeWidth="2.5" />
        <ellipse cx="80" cy="188" rx="14" ry="7" fill={FUR} stroke={EDGE} strokeWidth="2.5" />
        <ellipse cx="120" cy="188" rx="14" ry="7" fill={FUR} stroke={EDGE} strokeWidth="2.5" />
        <path d="M64 142 Q100 166 136 142 L139 155 Q100 180 61 155 Z" fill="var(--accent)" />
        <path d="M118 158 l10 16 l-12 -2 z" fill="var(--accent)" opacity=".85" />
        {/* head */}
        <g className="pixi-head">
          <ellipse cx="100" cy="110" rx="54" ry="44" fill={FUR} stroke={EDGE} strokeWidth="2.5" />
          <circle cx="64" cy="122" r="9" fill={PINK} opacity=".6" />
          <circle cx="136" cy="122" r="9" fill={PINK} opacity=".6" />
          <g className="pixi-eyes">
            <g className="pixi-pupils">
              <ellipse cx="76" cy="106" rx="8.5" ry="10.5" fill={INK} />
              <ellipse cx="124" cy="106" rx="8.5" ry="10.5" fill={INK} />
              <circle cx="79.5" cy="101.5" r="3.4" fill="#fff" /><circle cx="127.5" cy="101.5" r="3.4" fill="#fff" />
              <circle cx="73.5" cy="110" r="1.4" fill="#fff" opacity=".8" /><circle cx="121.5" cy="110" r="1.4" fill="#fff" opacity=".8" />
            </g>
          </g>
          <path d="M94 118 Q100 114 106 118 Q100 126 94 118 Z" fill="#ff8fab" />
          <path className="pixi-smile" d="M100 123 Q100 131 91 130 M100 123 Q100 131 109 130" stroke="#a5687a" strokeWidth="2.2" fill="none" strokeLinecap="round" />
          <ellipse className="pixi-mouth" cx="100" cy="130" rx="6" ry="5" fill="#c2556f" />
          <g stroke={EDGE} strokeWidth="2" strokeLinecap="round">
            <path d="M44 116 L22 111" /><path d="M44 124 L22 128" />
            <path d="M156 116 L178 111" /><path d="M156 124 L178 128" />
          </g>
        </g>
        {/* thinking bubbles and listening waves */}
        <g className="pixi-think" fill="var(--accent)">
          <circle className="d1" cx="154" cy="62" r="3.5" /><circle className="d2" cx="166" cy="48" r="5" /><circle className="d3" cx="182" cy="30" r="7" />
        </g>
        <g className="pixi-wave" fill="none" stroke="var(--accent)" strokeWidth="3.5" strokeLinecap="round">
          <path className="w1" d="M26 88 Q14 104 26 120" /><path className="w2" d="M12 80 Q-4 104 12 128" />
          <path className="w1" d="M174 88 Q186 104 174 120" /><path className="w2" d="M188 80 Q204 104 188 128" />
        </g>
      </g>
    </svg>
  );
}

/** Tiny rabbit face for menus and tab bars. */
export function PixiIcon({ size = 20, className = "" }: { size?: number | string; className?: string }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} className={className} aria-hidden>
      <ellipse cx="11.5" cy="8" rx="3.4" ry="7" fill={FUR} stroke={EDGE} strokeWidth="1.3" /><ellipse cx="11.5" cy="9" rx="1.6" ry="4.6" fill={PINK} />
      <ellipse cx="20.5" cy="8" rx="3.4" ry="7" fill={FUR} stroke={EDGE} strokeWidth="1.3" /><ellipse cx="20.5" cy="9" rx="1.6" ry="4.6" fill={PINK} />
      <ellipse cx="16" cy="21" rx="11" ry="9" fill={FUR} stroke={EDGE} strokeWidth="1.3" />
      <circle cx="12.3" cy="20" r="1.5" fill={INK} /><circle cx="19.7" cy="20" r="1.5" fill={INK} />
      <circle cx="8.6" cy="23.5" r="1.8" fill={PINK} opacity=".7" /><circle cx="23.4" cy="23.5" r="1.8" fill={PINK} opacity=".7" />
      <path d="M14.6 23 Q16 22 17.4 23 Q16 25 14.6 23 Z" fill="#ff8fab" />
    </svg>
  );
}
