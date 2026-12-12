import React, { useEffect, useRef } from 'react';
import { useStudyStore } from '../store/useStudyStore';

interface VoiceMicMeterProps {
  wide?: boolean;
  showPercent?: boolean;
}

const VoiceMicMeter: React.FC<VoiceMicMeterProps> = React.memo(
  ({ wide = false, showPercent = false }) => {
    const meterRef = useRef<HTMLSpanElement>(null);
    const fillRef = useRef<HTMLSpanElement>(null);
    const pctRef = useRef<HTMLSpanElement>(null);

    useEffect(() => {
      const applyLevel = (rawLevel: number) => {
        const level = Math.min(100, Math.max(0, Math.round(rawLevel || 0)));
        const scale = Math.max(0.04, level / 100);
        if (fillRef.current) {
          fillRef.current.style.transform = `scaleX(${scale})`;
        }
        if (meterRef.current) {
          meterRef.current.setAttribute(
            'aria-label',
            `Microphone input level ${level}%`,
          );
          meterRef.current.title = `Mic activity: ${level}%`;
        }
        if (pctRef.current) {
          pctRef.current.textContent = `${level}%`;
        }
      };

      applyLevel(useStudyStore.getState().voiceMicLevel);

      let prevLevel = useStudyStore.getState().voiceMicLevel;
      const unsub = useStudyStore.subscribe((state) => {
        if (state.voiceMicLevel !== prevLevel) {
          prevLevel = state.voiceMicLevel;
          applyLevel(prevLevel);
        }
      });

      return unsub;
    }, []);

    return (
      <>
        <span
          ref={meterRef}
          className={`voice-mic-meter${wide ? ' wide' : ''}`}
          aria-label="Microphone input level 0%"
          title="Mic activity: 0%"
        >
          <span ref={fillRef} className="voice-mic-fill" />
        </span>
        {showPercent && <span ref={pctRef}>0%</span>}
      </>
    );
  },
);

export default VoiceMicMeter;
