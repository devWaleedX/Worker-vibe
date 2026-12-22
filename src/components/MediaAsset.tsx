import React, { useState } from 'react';
import { Globe2 } from 'lucide-react';

interface MediaAssetProps {
  src: string;
  alt: string;
  className?: string;
  fallbackLabel?: string;
}

export function MediaAsset({ src, alt, className = '', fallbackLabel }: MediaAssetProps) {
  const [hasError, setHasError] = useState(false);

  if (!src || hasError) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-gradient-to-br from-[#F8FAFC] via-indigo-50/50 to-sky-50/40 text-[#64748B] p-6 text-center ${className}`}
      >
        <Globe2 className="w-8 h-8 text-[#4F46E5] mb-2 opacity-80" />
        <span className="text-xs font-medium text-[#111827] max-w-[22ch]">
          {fallbackLabel || alt}
        </span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setHasError(true)}
      className={className}
    />
  );
}
