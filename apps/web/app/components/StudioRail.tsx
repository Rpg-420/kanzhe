'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useLocale } from '../i18n';
import { storageJson, storageSet } from '../storage';
import { IconArchive, IconChart, IconCheck, IconDisc, IconDownload, IconHeadphones, IconMic, IconMusic, IconRadio, IconSliders, IconSparkles, IconUsers } from './Icons';

const tools = [
  ['/archive', 'آرشیو', 'Archive', IconArchive], ['/albums', 'آلبوم‌ها', 'Albums', IconDisc],
  ['/room', 'اتاق شنیدن', 'Room', IconHeadphones], ['/podcasts', 'پادکست‌ها', 'Podcasts', IconMic],
  ['/radio', 'رادیو', 'Radio', IconRadio], ['/karaoke', 'کارائوکه', 'Karaoke', IconMusic],
  ['/stats', 'آمار من', 'Stats', IconChart], ['/feed', 'دنبال‌شده‌ها', 'Feed', IconUsers],
  ['/offline', 'آفلاین', 'Offline', IconDownload], ['/dj', 'دی‌جی', 'DJ', IconSliders],
  ['/wrapped', 'مرور سال', 'Wrapped', IconSparkles], ['/apps', 'نصب اپ', 'Install', IconDownload],
] as const;
const initial = tools.slice(0, 4).map(([path]) => String(path));
const key = 'kanzhe.studio.shortcuts.v1';

export function StudioRail() {
  const fa = useLocale().locale === 'fa';
  const path = usePathname();
  const [pins, setPins] = useState<string[]>(initial);
  const [draft, setDraft] = useState<string[]>(initial);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const data = storageJson<unknown>(key, null);
    if (Array.isArray(data)) {
      const safe = [...new Set(data.filter(item => tools.some(([url]) => item === url)))].slice(0, 5);
      if (safe.length) setPins(safe);
    }
  }, []);
  const title = fa ? 'میان‌برهای من' : 'My shortcuts';
  return (
    <nav className="studio-rail" aria-label={title}>
      <button type="button" aria-label={fa ? 'ویرایش میان‌برها' : 'Edit shortcuts'} aria-haspopup="dialog"
        onClick={() => { setDraft(pins); dialog.current?.showModal(); }}><IconSliders size={18} /><span>{title}</span></button>
      <div className="studio-links">
        {pins.map(id => {
          const tool = tools.find(([url]) => url === id);
          if (!tool) return null;
          const [url, label, en, Icon] = tool;
          return <Link key={url} href={url} aria-current={path === url ? 'page' : undefined}><Icon size={17} />{fa ? label : en}</Link>;
        })}
      </div>
      <dialog ref={dialog} aria-labelledby="studio-title" className="studio-picker">
        <h2 id="studio-title">{title}</h2>
        <p>{fa ? 'تا پنج بخش را به ترتیب دلخواه انتخاب کن. انتخاب‌ها روی همین دستگاه می‌مانند.' : 'Choose up to five in order. Saved on this device.'}</p>
        <div className="studio-options">
          {tools.map(([url, label, en, Icon]) => {
            const active = draft.includes(url);
            return <button type="button" key={url} aria-pressed={active} disabled={!active && draft.length >= 5}
              onClick={() => setDraft(active ? draft.filter(x => x !== url) : [...draft, url])}>
              <Icon size={18} />{fa ? label : en}{active && <b>{(draft.indexOf(url) + 1).toLocaleString(fa ? 'fa' : 'en')}</b>}
            </button>;
          })}
        </div>
        <div className="studio-save">
          <button type="button" disabled={!draft.length} onClick={() => { storageSet(key, JSON.stringify(draft)); setPins(draft); dialog.current?.close(); }}><IconCheck />{fa ? 'ذخیره' : 'Save'}</button>
          <button type="button" onClick={() => dialog.current?.close()}>{fa ? 'لغو' : 'Cancel'}</button>
          <button type="button" onClick={() => setDraft(initial)}>{fa ? 'پیش‌فرض' : 'Reset'}</button>
        </div>
      </dialog>
    </nav>
  );
}
