import { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { waterAmbience } from './audio/waterAmbience';
import { SkyBeneathCanvas, type SkyBeneathHandle } from './components/SkyBeneathCanvas';
import { SITE_CONFIG } from './site.config';

export function App() {
  const [soundOn, setSoundOn] = useState(false);
  const sceneRef = useRef<SkyBeneathHandle | null>(null);

  // Global Space/Enter shortcut when focus is outside interactive controls (canvas handles its own keydown)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'BUTTON' ||
          target.tagName === 'A' ||
          target.tagName === 'CANVAS' ||
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA')
      ) {
        return;
      }
      if (event.code === 'Space' || event.key === 'Enter') {
        event.preventDefault();
        sceneRef.current?.dropRippleAtCenter();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      waterAmbience.dispose();
    };
  }, []);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    waterAmbience.setEnabled(next, (actualActive) => {
      setSoundOn(actualActive);
    });
  };

  return (
    <main className="cinema-backdrop cinema-fade-in relative h-dvh w-screen overflow-hidden">
      {/* Screen-reader & SEO heading (visual wordmark is physically embedded inside the water reflection) */}
      <h1 className="sr-only">
        {SITE_CONFIG.domainLeft}.{SITE_CONFIG.domainRight}
        {SITE_CONFIG.subtitle ? ` — ${SITE_CONFIG.subtitle}` : ''}
      </h1>

      {/* Interactive cinema canvas: starry puddle, water-embedded uc.do, daytime-sky ripples & floating leaf */}
      <SkyBeneathCanvas ref={sceneRef} />

      {/* Whisper-quiet ambient sound toggle with iOS safe-area awareness */}
      <button
        type="button"
        onClick={toggleSound}
        aria-pressed={soundOn}
        aria-label={soundOn ? '关闭环境风声与水滴声' : '开启环境风声与水滴声'}
        className="fixed top-[max(1.25rem,calc(env(safe-area-inset-top)+0.75rem))] right-[max(1.25rem,calc(env(safe-area-inset-right)+0.75rem))] z-10 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-[#07121c]/30 text-[#eef5fa]/70 backdrop-blur-[2px] transition-all duration-300 hover:border-white/35 hover:bg-[#07121c]/50 hover:text-[#eef5fa] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e8ad55]"
      >
        {soundOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
      </button>

      {/* Optional ultra-quiet personal links in the bottom-right corner with iOS safe-area insets */}
      {SITE_CONFIG.links.length > 0 && (
        <nav
          aria-label="Links"
          className="fixed bottom-[max(1.25rem,calc(env(safe-area-inset-bottom)+0.75rem))] right-[max(1.25rem,calc(env(safe-area-inset-right)+0.75rem))] z-10 flex items-center gap-4 text-[12px] tracking-[0.12em] text-[#eef5fa]/65"
        >
          {SITE_CONFIG.links.map((item) => (
            <a
              key={item.href}
              href={item.href}
              target={item.href.startsWith('mailto:') ? undefined : '_blank'}
              rel={item.href.startsWith('mailto:') ? undefined : 'noreferrer noopener'}
              className="font-cinema transition-colors duration-300 hover:text-[#eef5fa] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#e8ad55]"
            >
              {item.label}
            </a>
          ))}
        </nav>
      )}
    </main>
  );
}

export default App;
