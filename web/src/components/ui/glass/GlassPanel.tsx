import { splitProps, type JSX } from 'solid-js';

export interface GlassPanelProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, 'style' | 'ref'> {
  tier?: 'thin' | 'regular' | 'thick';
  radius?: number;
  /** Deprecated SVG lens prop kept as a no-op for compatibility; pure GPU frosted glass runs at 120fps. */
  lens?: boolean;
  /** Pointer-following specular sheen inside the glass body. */
  glint?: boolean;
  tint?: string;
  class?: string;
  style?: JSX.CSSProperties;
  children: JSX.Element;
  ref?: (el: HTMLDivElement) => void;
}

/** The one Liquid Glass surface component across VYUNE. */
export function GlassPanel(props: GlassPanelProps) {
  const [local, rest] = splitProps(props, ['tier', 'radius', 'lens', 'glint', 'tint', 'class', 'style', 'children', 'ref']);

  const tierClass = () =>
    local.tier === 'thin' ? 'vy-glass--thin' : local.tier === 'thick' ? 'vy-glass--thick' : '';

  return (
    <div
      {...rest}
      ref={(node) => {
        local.ref?.(node);
      }}
      data-glint={local.glint ? '' : undefined}
      class={`vy-glass ${tierClass()} ${local.class ?? ''}`}
      style={{
        '--vy-glass-radius': `${local.radius ?? 16}px`,
        ...(local.tint ? { '--vy-glass-tint': local.tint } : {}),
        ...local.style,
      }}
    >
      {local.children}
    </div>
  );
}
