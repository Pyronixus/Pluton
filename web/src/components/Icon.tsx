/**
 * Pluton icon system.
 * Dedicated SVG artwork uses the same cool, shaded blue palette and soft
 * dimensional highlights as the original Pluton planet mark in README.
 */
import type { CSSProperties } from 'react';

export type IconName = string;

export default function Icon({
  name,
  size = 16,
  className,
  style,
}: {
  name: IconName;
  size?: number;
  className?: string;
  style?: CSSProperties;
}) {
  const safeName = /^[a-z0-9-]+$/i.test(name) ? name : '';
  return (
    <svg
      className={`pluton-icon pluton-icon--${safeName} ${className ?? ''}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
      style={style}
    >
      {safeName && <use href={`/icons/ui/${safeName}.svg#icon`} />}
    </svg>
  );
}
