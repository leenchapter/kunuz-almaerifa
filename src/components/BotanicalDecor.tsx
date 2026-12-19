import React, { useState } from 'react';
import { BookOpen } from 'lucide-react';

interface BotanicalImageProps {
  src: string;
  alt: string;
  className?: string;
  fallbackTitle?: string;
}

export const BotanicalImage: React.FC<BotanicalImageProps> = ({
  src,
  alt,
  className = '',
  fallbackTitle = 'كنوز المعرفة',
}) => {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-gradient-to-br from-[#E5DDF2] via-[#ECE5F6] to-[#DCE9E2] text-[#4D406B] p-6 ${className}`}
        role="img"
        aria-label={alt}
      >
        <BookOpen className="w-8 h-8 text-[#654597] mb-2" strokeWidth={1.5} />
        <span className="font-editorial text-lg font-bold text-[#261C3D]">{fallbackTitle}</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
};

export const ButterflyAccent: React.FC<{ className?: string; delayed?: boolean }> = ({
  className = 'w-10 h-10',
  delayed = false,
}) => (
  <svg
    viewBox="0 0 64 64"
    fill="none"
    aria-hidden="true"
    className={`${delayed ? 'butterfly-float-delayed' : 'butterfly-float'} ${className}`}
  >
    <path
      d="M32 30C27 18 14 10 9 17C5 23 13 33 27 33C16 36 12 46 18 51C24 56 30 45 32 36"
      fill="#C9B8E6"
      fillOpacity="0.65"
      stroke="#654597"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M32 30C37 18 50 10 55 17C59 23 51 33 37 33C48 36 52 46 46 51C40 56 34 45 32 36"
      fill="#D7C9EE"
      fillOpacity="0.7"
      stroke="#654597"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M32 22V44"
      stroke="#493B68"
      strokeWidth="1.6"
      strokeLinecap="round"
    />
    <path
      d="M32 22C30 17 27 15 24 14M32 22C34 17 37 15 40 14"
      stroke="#493B68"
      strokeWidth="1.2"
      strokeLinecap="round"
    />
  </svg>
);

export const LavenderSprig: React.FC<{ className?: string }> = ({ className = 'w-16 h-28' }) => (
  <svg viewBox="0 0 80 140" fill="none" aria-hidden="true" className={className}>
    <path
      d="M40 132C40 96 42 58 40 18"
      stroke="#5C7E6E"
      strokeWidth="1.8"
      strokeLinecap="round"
    />
    <path
      d="M40 112C30 102 22 96 18 86M40 104C50 94 58 88 62 78"
      stroke="#6F9282"
      strokeWidth="1.4"
      strokeLinecap="round"
    />
    {[24, 38, 52, 66, 80].map((y, idx) => (
      <g key={y}>
        <ellipse
          cx={idx % 2 === 0 ? 33 : 47}
          cy={y}
          rx="5.5"
          ry="8"
          transform={`rotate(${idx % 2 === 0 ? -24 : 24} ${idx % 2 === 0 ? 33 : 47} ${y})`}
          fill="#9E82CC"
          fillOpacity="0.58"
        />
        <ellipse
          cx={idx % 2 === 0 ? 46 : 34}
          cy={y + 6}
          rx="5"
          ry="7.5"
          transform={`rotate(${idx % 2 === 0 ? 22 : -22} ${idx % 2 === 0 ? 46 : 34} ${y + 6})`}
          fill="#B69EE0"
          fillOpacity="0.65"
        />
      </g>
    ))}
    <ellipse cx="40" cy="14" rx="4.5" ry="7.5" fill="#8C6EC2" fillOpacity="0.65" />
  </svg>
);
