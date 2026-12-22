import React, { useState, useEffect, useCallback } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, Sparkles } from 'lucide-react';

import heroTechOffice from '../assets/images/hero_modern_tech_office_1794298134147.jpg';
import heroUniversity from '../assets/images/hero_global_university_1794298148707.jpg';
import heroCampus from '../assets/images/hero_global_campus_1794295042194.jpg';
import heroRemote from '../assets/images/career_guide_remote_1794295041434.jpg';

interface Slide {
  id: string;
  image: string;
  title: string;
  subtitle: string;
  tag: string;
}

const SLIDES: Slide[] = [
  {
    id: 'tech-office',
    image: heroTechOffice,
    title: 'Global Tech Corridors',
    subtitle: 'Silicon Valley, London & Singapore',
    tag: '1,400+ Tech & Engineering Roles'
  },
  {
    id: 'university',
    image: heroUniversity,
    title: 'Prestigious Academic Fellowships',
    subtitle: 'Oxford, ETH Zurich & McGill',
    tag: '100% Fully Funded Grants'
  },
  {
    id: 'campus',
    image: heroCampus,
    title: 'Innovation & Research Labs',
    subtitle: 'Stockholm, Munich & Tokyo',
    tag: 'Relocation & Visa Sponsorship'
  },
  {
    id: 'remote',
    image: heroRemote,
    title: 'Location-Independent Careers',
    subtitle: 'Work from Anywhere Worldwide',
    tag: 'Global USD & EUR Payrolls'
  }
];

export function HeroImageSlider() {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);

  const nextSlide = useCallback(() => {
    setCurrentIndex((prev) => (prev + 1) % SLIDES.length);
  }, []);

  const prevSlide = useCallback(() => {
    setCurrentIndex((prev) => (prev - 1 + SLIDES.length) % SLIDES.length);
  }, []);

  // Auto-advance timer (5.5 seconds)
  useEffect(() => {
    if (isPaused) return;
    const interval = setInterval(() => {
      nextSlide();
    }, 5500);
    return () => clearInterval(interval);
  }, [isPaused, nextSlide]);

  return (
    <div
      className="absolute inset-0 overflow-hidden select-none pointer-events-none"
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
    >
      {/* Background Slides with Ken-Burns scale and smooth cross-fade */}
      {SLIDES.map((slide, idx) => {
        const isActive = idx === currentIndex;
        return (
          <div
            key={slide.id}
            className={`absolute inset-0 transition-opacity duration-1000 ease-in-out ${
              isActive ? 'opacity-100 z-0' : 'opacity-0 -z-10'
            }`}
          >
            <img
              src={slide.image}
              alt={slide.title}
              className={`w-full h-full object-cover object-center transition-transform duration-[7000ms] ease-out ${
                isActive ? 'scale-105' : 'scale-100'
              }`}
            />
          </div>
        );
      })}

      <div className="hero-image-center-mask absolute inset-0" />
      <div className="hero-image-bottom-mask absolute inset-0" />
      <div className="hero-image-ambient absolute inset-0" />

      {/* Interactive Controls & Slide Indicator Dock (Bottom-Right) */}
      <div className="absolute bottom-4 right-6 sm:right-12 z-10 pointer-events-auto flex items-center gap-3">
        {/* Caption Tag for the active slide */}
        <div className="hero-slide-caption hidden md:flex items-center gap-2 bg-white/90 backdrop-blur-md px-3.5 py-1.5 rounded-full border border-slate-200/90 shadow-sm text-xs font-medium text-slate-700">
          <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
          <span className="font-semibold text-[#0F172A]">{SLIDES[currentIndex].title}</span>
          <span className="text-slate-400">·</span>
          <span className="text-slate-500">{SLIDES[currentIndex].tag}</span>
        </div>

        {/* Carousel Prev/Next & Indicators Pill */}
        <div className="flex items-center gap-1.5 bg-white/90 backdrop-blur-md px-2.5 py-1.5 rounded-full border border-slate-200/90 shadow-sm">
          <button
            type="button"
            onClick={prevSlide}
            aria-label="Previous slide"
            className="w-6 h-6 rounded-full hover:bg-slate-100 text-slate-700 flex items-center justify-center transition cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>

          {/* Dots */}
          <div className="flex items-center gap-1 px-1">
            {SLIDES.map((_, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setCurrentIndex(idx)}
                aria-label={`Go to slide ${idx + 1}`}
                className={`transition-all duration-300 rounded-full cursor-pointer ${
                  idx === currentIndex
                    ? 'w-5 h-1.5 bg-[#1E293B]'
                    : 'w-1.5 h-1.5 bg-slate-300 hover:bg-slate-400'
                }`}
              />
            ))}
          </div>

          <button
            type="button"
            onClick={nextSlide}
            aria-label="Next slide"
            className="w-6 h-6 rounded-full hover:bg-slate-100 text-slate-700 flex items-center justify-center transition cursor-pointer"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>

          {/* Pause/Play Toggle */}
          <button
            type="button"
            onClick={() => setIsPaused((prev) => !prev)}
            aria-label={isPaused ? 'Resume autoplay' : 'Pause autoplay'}
            className="w-6 h-6 rounded-full hover:bg-slate-100 text-slate-500 flex items-center justify-center transition cursor-pointer ml-0.5"
          >
            {isPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
          </button>
        </div>
      </div>
    </div>
  );
}
