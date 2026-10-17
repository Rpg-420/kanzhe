/**
 * The small set of shared building blocks. Deliberately unopinionated: each
 * component applies a token and then defers to the caller's `style`/props, so a
 * page can adopt it without losing its own layout.
 */
import type {
  ButtonHTMLAttributes,
  CSSProperties,
  HTMLAttributes,
  ReactNode,
} from 'react';
import {
  btnGhost,
  btnSolid,
  chip,
  headerRow,
  mutedText as mutedTextToken,
  sectionTitle as sectionTitleToken,
  surface,
} from './tokens';

/** A raised panel. */
export function Card({ children, style, ...rest }: HTMLAttributes<HTMLElement>) {
  return (
    <section style={{ ...surface, ...style }} {...rest}>
      {children}
    </section>
  );
}

/** A button; `ghost` is the secondary variant. */
export function Button({
  variant = 'solid',
  type = 'button',
  style,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'solid' | 'ghost' }) {
  return (
    <button
      type={type}
      style={{ ...(variant === 'ghost' ? btnGhost : btnSolid), ...style }}
      {...rest}
    />
  );
}

/** A pill, e.g. a followed artist. */
export function Badge({ children, style, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span style={{ ...chip, ...style }} {...rest}>
      {children}
    </span>
  );
}

/** Secondary / empty-state copy. */
export function MutedText({ children, style, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span style={{ ...mutedTextToken, ...style }} {...rest}>
      {children}
    </span>
  );
}

/** A section heading inside a panel. */
export function SectionTitle({ children, style, ...rest }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h2 style={{ ...sectionTitleToken, ...style }} {...rest}>
      {children}
    </h2>
  );
}

/** Page header: the title on one side, actions on the other. */
export function PageHeader({
  title,
  right,
  titleStyle,
  style,
}: {
  title: ReactNode;
  right?: ReactNode;
  titleStyle?: CSSProperties;
  style?: CSSProperties;
}) {
  return (
    <header style={{ ...headerRow, ...style }}>
      <h1 style={{ fontSize: 24, margin: 0, ...titleStyle }}>{title}</h1>
      {right}
    </header>
  );
}
