import { useEffect, useState } from 'react';
import type { SavedDub } from '../lib/recordings';
import { deleteRecording, listRecordings } from '../lib/recordings';
import { downloadBlob, safeFilePart } from '../lib/audio';
import { Modal, Spinner } from './Bits';

type Row = SavedDub & { url: string };

type Props = { open: boolean; onClose: () => void };

/** "My recordings" dialog: saved dubs kept in this browser only. */
export function RecordingsModal({ open, onClose }: Props) {
  const [items, setItems] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const urls: string[] = [];
    setLoading(true);
    setItems([]);
    void listRecordings()
      .then((list) => {
        if (!alive) return;
        const rows = list.map((r) => {
          const url = URL.createObjectURL(r.audio);
          urls.push(url);
          return { ...r, url };
        });
        setItems(rows);
        setLoading(false);
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      for (const u of urls) URL.revokeObjectURL(u);
      setItems([]);
    };
  }, [open]);

  const remove = (row: Row) => {
    URL.revokeObjectURL(row.url);
    setItems((prev) => prev.filter((x) => x.id !== row.id));
    void deleteRecording(row.id);
  };

  return (
    <Modal open={open} title="🎧 My recordings" onClose={onClose}>
      <div className="recordings">
        <p className="small muted">
          Finished dubs saved in this browser only. Clearing browser data removes them.
        </p>
        {loading && <Spinner label="Loading your recordings…" />}
        {!loading && items.length === 0 && (
          <p className="small muted">No saved dubs yet. Finish a round and your mixed take is saved here.</p>
        )}
        {items.map((r) => (
          <div key={r.id} className="recording-row">
            <div className="recording-head">
              <span className="recording-emoji" aria-hidden="true">
                {r.clipEmoji}
              </span>
              <div className="grow">
                <strong>{r.clipTitle}</strong>
                <div className="small muted">
                  {new Date(r.finishedAt).toLocaleString()} · party {r.code} ·{' '}
                  {r.solo ? 'solo' : `${r.players} players`}
                  {r.myScore != null ? ` · your Dub Score ${r.myScore}` : ''}
                  {r.receivedBestVoice ? ' · 🏆 Best Voice' : ''}
                </div>
                {r.winners.length > 0 && <div className="small muted">Best Voice: {r.winners.join(', ')}</div>}
              </div>
            </div>
            <audio className="recording-audio" controls preload="metadata" src={r.url} />
            <div className="btn-row wrap">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => downloadBlob(r.audio, `dub-party-${safeFilePart(r.clipTitle || r.clipId || r.code)}.wav`)}
              >
                ⬇ WAV
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => remove(r)}>
                🗑 Delete
              </button>
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}
