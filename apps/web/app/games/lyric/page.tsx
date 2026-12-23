'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
interface Q { id: string; lyric: string; options: Array<{ id: string; title: string; artistName: string }>; correctId: string }
interface Res { count: number; questions: Q[] }
const card: React.CSSProperties = { padding: 18, borderRadius: 16, border: '1px solid var(--border)', marginTop: 14 };
export default function LyricQuizPage() {
  const { data, status, error, retry } = useResource<Res>('/games/lyric-quiz?count=5');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const questions = data?.questions ?? [];
  const answered = questions.filter((q) => answers[q.id]).length;
  const score = questions.filter((q) => answers[q.id] === q.correctId).length;
  return (
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between' }}>
        <h1 className="jm-page-title">این بیت از کدام آهنگ است؟</h1>
        <Link href="/" className="jm-ctl">بازگشت به پلیر</Link>
      </div>
      {!data ? <ResourceMessage status={status} error={error} retry={retry} /> : questions.length === 0 ? <p style={{ color: 'var(--muted)' }}>لیریکس همگام کافی برای ساخت بازی وجود ندارد.</p> : (
        <>
          <p style={{ color: 'var(--muted)' }}>پاسخ‌ها: {answered} از {questions.length} · امتیاز: {score}</p>
          {questions.map((q, i) => (
            <section key={q.id} style={card}>
              <p style={{ fontSize: 16, lineHeight: 1.9 }}>«{q.lyric}»</p>
              <div style={{ display: 'grid', gap: 8 }}>
                {q.options.map((o) => {
                  const chosen = answers[q.id];
                  const isRight = o.id === q.correctId;
                  const style: React.CSSProperties = { padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'transparent', color: 'inherit', textAlign: 'start', cursor: chosen ? 'default' : 'pointer' };
                  if (chosen && isRight) style.borderColor = 'var(--accent)';
                  if (chosen && chosen === o.id && !isRight) style.opacity = 0.55;
                  return (
                    <button key={o.id} type="button" disabled={Boolean(chosen)} style={style} onClick={() => setAnswers((a) => ({ ...a, [q.id]: o.id }))}>
                      {i + 1}. {o.title} — {o.artistName}
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
          <div style={{ marginTop: 14 }}><button type="button" className="jm-ctl" onClick={() => { setAnswers({}); retry(); }}>بازی جدید</button></div>
        </>
      )}
    </main>
  );
}
