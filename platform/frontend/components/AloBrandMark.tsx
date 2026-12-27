import React from 'react';

interface AloBrandMarkProps {
  productName?: string;
  showTagline?: boolean;
  compact?: boolean;
}

/**
 * Temporary typographic ALO Labs monogram lockup.
 * Replace the monogram box with the official SVG/PNG logo asset once supplied.
 */
export function AloBrandMark({
  productName = 'Gateway',
  showTagline = true,
  compact = false,
}: AloBrandMarkProps) {
  return (
    <div className={`alo-brand-lockup${compact ? ' alo-brand-compact' : ''}`}>
      <span className="alo-brand-monogram" aria-hidden="true">
        AL
      </span>
      <span className="alo-brand-text">
        <span className="alo-brand-name">
          ALO Labs{productName ? <span className="alo-brand-product"> · {productName}</span> : null}
        </span>
        {showTagline && <span className="alo-brand-tagline">Intelligence. Engineered.</span>}
      </span>
    </div>
  );
}
