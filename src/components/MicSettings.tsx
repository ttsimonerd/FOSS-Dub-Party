import { useCallback, useEffect, useRef, useState } from 'react';
import type { MicPrefs } from '../types';
import { acquireMic, isInsecureMicContext, listMics, micErrorMessage, readRms, unlockAudio, type MicSession } from '../lib/audio';

type Props = { mic: MicPrefs; onMic: (m: MicPrefs) => void };

const NOISE_MODES: Array<[MicPrefs['noise'], string, string]> = [
  ['off', 'Off', 'Raw microphone'],
  ['standard', 'Standard', 'Browser noise + echo suppression'],
  ['strong', 'Strong', 'Extra filters for noisy rooms'],
];

/** Microphone preferences: device, noise cleanup, and latency nudge. Stored locally per browser. */
export function MicSettings({ mic, onMic }: Props) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState(0);
  const sessionRef = useRef<MicSession | null>(null);
  const rafRef = useRef(0);

  const refresh = useCallback(async () => {
    setDevices(await listMics());
  }, []);

  useEffect(() => {
    void refresh();
    const md = navigator.mediaDevices;
    if (md?.addEventListener) {
      md.addEventListener('devicechange', refresh);
      return () => md.removeEventListener('devicechange', refresh);
    }
  }, [refresh]);

  const stopTest = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    sessionRef.current?.stop();
    sessionRef.current = null;
    setTesting(false);
    setLevel(0);
  }, []);

  useEffect(() => () => stopTest(), [stopTest]);

  const insecure = isInsecureMicContext();

  const startTest = async () => {
    if (testing) {
      stopTest();
      return;
    }
    unlockAudio();
    setStatus('Opening the microphone…');
    try {
      const sess = await acquireMic(mic);
      sessionRef.current = sess;
      setTesting(true);
      setStatus('Listening… say something to test your mic.');
      const loop = () => {
        if (!sessionRef.current) return;
        const rms = readRms(sessionRef.current.analyser);
        setLevel(Math.min(1, rms * 6));
        rafRef.current = requestAnimationFrame(loop);
      };
      rafRef.current = requestAnimationFrame(loop);
      setDevices(await listMics());
    } catch (err) {
      setStatus(micErrorMessage(err));
      setTesting(false);
    }
  };

  return (
    <div className="mic-settings">
      {insecure && (
        <div className="alert alert-err" role="alert">
          <strong>Microphone needs HTTPS.</strong> This page uses plain HTTP, so your browser hides the microphone. Open Dub Party with an https:// address (for example a tunnel or HTTPS proxy) and try again.
        </div>
      )}
      <div className="field">
        <label htmlFor="mic-device">Microphone</label>
        <select id="mic-device" value={mic.deviceId} onChange={(e) => onMic({ ...mic, deviceId: e.target.value })}>
          <option value="">System default</option>
          {devices.map((d, i) => (
            <option key={d.deviceId || i} value={d.deviceId}>
              {d.label || `Microphone ${i + 1}`}
            </option>
          ))}
        </select>
        <span className="small muted">Device names appear after you allow microphone access.</span>
      </div>

      <div className="field">
        <span className="field-label">Noise cleanup</span>
        <div className="segmented" role="group" aria-label="Noise cleanup">
          {NOISE_MODES.map(([value, label, hint]) => (
            <button
              key={value}
              type="button"
              className={mic.noise === value ? 'is-active' : ''}
              aria-pressed={mic.noise === value}
              onClick={() => onMic({ ...mic, noise: value })}
              title={hint}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="small muted">Strong adds a high-pass, low-pass and gentle compressor in your browser before recording.</span>
      </div>

      <label className="check-line">
        <input
          type="checkbox"
          checked={!!mic.playOriginal}
          onChange={(e) => onMic({ ...mic, playOriginal: e.target.checked })}
        />
        <span>Play original audio while recording (use headphones to avoid echo)</span>
      </label>

      <div className="field">
        <label htmlFor="mic-offset">
          Mic timing nudge: <span className="mono">{mic.micOffsetMs > 0 ? '+' : ''}{mic.micOffsetMs} ms</span>
        </label>
        <input
          id="mic-offset"
          type="range"
          min={-300}
          max={300}
          step={25}
          value={mic.micOffsetMs}
          onChange={(e) => onMic({ ...mic, micOffsetMs: Number(e.target.value) })}
        />
        <span className="small muted">
          {mic.micOffsetMs === 0
            ? 'Your takes play exactly at the line start.'
            : mic.micOffsetMs < 0
              ? `Your takes are moved ${Math.abs(mic.micOffsetMs)} ms earlier at the premiere to make up for mic delay.`
              : `Your takes are moved ${mic.micOffsetMs} ms later at the premiere.`}
        </span>
      </div>

      <div className="mic-test">
        <button type="button" className={testing ? 'btn btn-danger' : 'btn btn-cyan'} onClick={() => void startTest()} disabled={insecure}>
          {testing ? '■ Stop test' : '🎙 Test my mic'}
        </button>
        {testing && (
          <div className="level-meter" aria-label="Microphone level">
            <div className="level-fill" style={{ width: `${Math.round(level * 100)}%` }} />
          </div>
        )}
        {status && <span className="small muted">{status}</span>}
      </div>
    </div>
  );
}
