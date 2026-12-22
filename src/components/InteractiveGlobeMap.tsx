import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, MapPin } from 'lucide-react';

interface CountryMetric {
  country: string;
  count: number;
  region: string;
  lat: number;
  lng: number;
}

interface InteractiveGlobeMapProps {
  countryCounts: CountryMetric[];
}

// Normalized equirectangular projection coordinates for clean SVG vector map
function projectCoords(lat: number, lng: number): { x: number; y: number } {
  const x = ((lng + 180) / 360) * 800;
  const y = ((90 - lat) / 180) * 380;
  return { x, y };
}

export function InteractiveGlobeMap({ countryCounts }: InteractiveGlobeMapProps) {
  const navigate = useNavigate();
  const [selectedCountry, setSelectedCountry] = useState<string>(
    countryCounts[0]?.country || 'Germany'
  );
  const [activeRegion, setActiveRegion] = useState<string>('ALL');

  const regions = ['ALL', 'Europe', 'North America', 'Asia-Pacific'];
  const filteredCountries =
    activeRegion === 'ALL'
      ? countryCounts
      : countryCounts.filter((c) => c.region === activeRegion);

  const activeData =
    countryCounts.find((c) => c.country === selectedCountry) || countryCounts[0];

  const hubOrigin = projectCoords(47.37, 8.54); // Central hub node

  return (
    <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 lg:p-8">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-6 border-b border-[#E5E7EB]">
        <div>
          <h3 className="text-xl font-bold text-[#111827]">
            Interactive Global Opportunity Corridors
          </h3>
          <p className="text-sm text-[#64748B] mt-1">
            Select any destination hub on the map or regional filter to inspect verified active listings.
          </p>
        </div>

        {/* Interactive Region Filter Buttons */}
        <div className="flex items-center gap-1 p-1 bg-[#F8FAFC] border border-[#E5E7EB] rounded-lg self-start">
          {regions.map((reg) => (
            <button
              key={reg}
              type="button"
              onClick={() => setActiveRegion(reg)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeRegion === reg
                  ? 'bg-white text-[#111827] shadow-xs border border-[#E5E7EB]'
                  : 'text-[#64748B] hover:text-[#111827]'
              }`}
            >
              {reg === 'ALL' ? 'All Regions' : reg}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 pt-6 items-center">
        {/* Interactive Vector World Map Canvas */}
        <div className="lg:col-span-8 bg-[#F8FAFC] border border-[#E5E7EB] rounded-xl p-4 relative overflow-hidden">
          <svg
            viewBox="0 0 800 380"
            role="img"
            aria-label="Global opportunity map showing international hubs"
            className="w-full h-auto select-none"
          >
            <defs>
              <linearGradient id="corridorArc" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#4F46E5" stopOpacity="0.18" />
                <stop offset="50%" stopColor="#0EA5E9" stopOpacity="0.45" />
                <stop offset="100%" stopColor="#4F46E5" stopOpacity="0.22" />
              </linearGradient>
            </defs>

            {/* Subtle Latitude/Longitude Graticule */}
            {[76, 152, 228, 304].map((y) => (
              <line
                key={`lat-${y}`}
                x1="0"
                y1={y}
                x2="800"
                y2={y}
                stroke="#E5E7EB"
                strokeDasharray="3 5"
                strokeWidth="1"
              />
            ))}
            {[160, 320, 480, 640].map((x) => (
              <line
                key={`lng-${x}`}
                x1={x}
                y1="0"
                x2={x}
                y2="380"
                stroke="#E5E7EB"
                strokeDasharray="3 5"
                strokeWidth="1"
              />
            ))}

            {/* Minimalist Continental Silhouettes */}
            {/* North America */}
            <path
              d="M95,65 L235,58 L262,118 L215,172 L168,188 L125,142 Z"
              fill="#E2E8F0"
              opacity="0.65"
            />
            {/* South America */}
            <path
              d="M215,205 L275,220 L262,315 L228,345 L205,275 Z"
              fill="#E2E8F0"
              opacity="0.55"
            />
            {/* Europe */}
            <path
              d="M368,62 L465,55 L478,125 L412,138 L365,115 Z"
              fill="#CBD5E1"
              opacity="0.75"
            />
            {/* Africa */}
            <path
              d="M368,148 L465,152 L478,248 L430,312 L385,255 Z"
              fill="#E2E8F0"
              opacity="0.55"
            />
            {/* Asia */}
            <path
              d="M482,64 L695,72 L718,168 L625,212 L515,178 L482,128 Z"
              fill="#CBD5E1"
              opacity="0.65"
            />
            {/* Oceania */}
            <path
              d="M635,252 L722,258 L715,318 L642,310 Z"
              fill="#E2E8F0"
              opacity="0.55"
            />

            {/* Global Connection Arcs */}
            {filteredCountries.map((c) => {
              const pt = projectCoords(c.lat, c.lng);
              const midX = (hubOrigin.x + pt.x) / 2;
              const midY = Math.min(hubOrigin.y, pt.y) - 34;
              return (
                <path
                  key={`arc-${c.country}`}
                  d={`M ${hubOrigin.x} ${hubOrigin.y} Q ${midX} ${midY} ${pt.x} ${pt.y}`}
                  fill="none"
                  stroke="url(#corridorArc)"
                  strokeWidth={selectedCountry === c.country ? '2.2' : '1.2'}
                />
              );
            })}

            {/* Interactive Country Nodes */}
            {filteredCountries.map((c) => {
              const pt = projectCoords(c.lat, c.lng);
              const isSelected = selectedCountry === c.country;
              return (
                <g
                  key={c.country}
                  onClick={() => setSelectedCountry(c.country)}
                  className="cursor-pointer"
                >
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={isSelected ? 11 : 7}
                    fill={isSelected ? '#4F46E5' : '#0EA5E9'}
                    fillOpacity={isSelected ? 0.2 : 0.16}
                  />
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={isSelected ? 5.5 : 4}
                    fill={isSelected ? '#4F46E5' : '#0284C7'}
                    stroke="#FFFFFF"
                    strokeWidth="1.5"
                  />
                  <text
                    x={pt.x + 8}
                    y={pt.y + 4}
                    fontSize="10"
                    fontWeight={isSelected ? '700' : '500'}
                    fill={isSelected ? '#111827' : '#475569'}
                  >
                    {c.country}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        {/* Selected Destination Inspector & Country List */}
        <div className="lg:col-span-4 flex flex-col justify-between gap-5">
          {activeData && (
            <div className="p-5 bg-[#F8FAFC] border border-[#E5E7EB] rounded-xl">
              <div className="flex items-center justify-between text-xs text-[#64748B] mb-2">
                <span>{activeData.region}</span>
                <span className="font-mono tabular-nums">
                  {activeData.lat.toFixed(1)}°N · {activeData.lng.toFixed(1)}°E
                </span>
              </div>
              <div className="flex items-center gap-2 mb-1">
                <MapPin className="w-4 h-4 text-[#4F46E5]" />
                <h4 className="text-lg font-bold text-[#111827]">{activeData.country}</h4>
              </div>
              <p className="text-sm text-[#64748B] mb-4">
                <span className="font-mono tabular-nums font-semibold text-[#111827]">
                  {activeData.count}
                </span>{' '}
                published active {activeData.count === 1 ? 'opportunity' : 'opportunities'} verified in{' '}
                {activeData.country}.
              </p>
              <button
                type="button"
                onClick={() =>
                  navigate(`/opportunities?country=${encodeURIComponent(activeData.country)}`)
                }
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-[#4F46E5] hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap"
              >
                <span>Explore {activeData.country} Listings</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="divide-y divide-[#E5E7EB] border-t border-b border-[#E5E7EB] max-h-56 overflow-y-auto">
            {filteredCountries.map((c) => (
              <button
                key={c.country}
                type="button"
                onClick={() => setSelectedCountry(c.country)}
                className={`w-full flex items-center justify-between py-2.5 px-2 text-left text-sm transition-colors ${
                  selectedCountry === c.country
                    ? 'bg-indigo-50/60 text-[#4F46E5] font-semibold'
                    : 'text-[#111827] hover:bg-[#F8FAFC]'
                }`}
              >
                <span>{c.country}</span>
                <span className="font-mono tabular-nums text-xs text-[#64748B]">
                  {c.count} {c.count === 1 ? 'listing' : 'listings'}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
