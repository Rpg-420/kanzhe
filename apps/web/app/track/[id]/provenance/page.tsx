'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useResource } from '../../../use-resource';
import { ResourceMessage } from '../../../resource-state';
import { useLocale } from '../../../i18n';
import { formatJalali } from '@jamiomusic/core';
interface P { track:{id:string;title:string;artist:string;album:string|null}; source:{name:string;externalId:string|null;originalUrl:string|null;streamUrl:string}; quality:{declaredBitrate:number;duration:number;measured:boolean;lastProbedAt:string|null}; metadata:{releaseYear:number|null;genre:string|null;isrc:string|null}; archive:{archived:boolean;media:{sha256:string;sizeBytes:number;mimeType:string;ext:string;replicas:Array<{backend:string;status:string;verifiedAt:string|null}>}|null;cover:{archived:boolean};lyrics:{synced:boolean;characters:number}}; timestamps:{createdAt:string}; integrity:{note:string} }
const card: React.CSSProperties = { padding:16, borderRadius:16, border:'1px solid var(--border)', background:'var(--surface, var(--card))', marginTop:14 };
const row: React.CSSProperties = { display:'flex', justifyContent:'space-between', gap:12, padding:'7px 0', borderBottom:'1px solid var(--border)', fontSize:14 };
const muted: React.CSSProperties = { color:'var(--muted)' };
export default function ProvenancePage(){
 const { num } = useLocale();
 const params = useParams<{id:string}>(); const id = params?.id;
 const { data, status, error, retry } = useResource<P>(id ? `/tracks/${encodeURIComponent(id)}/provenance` : null);
 if(!data) return <main id="main" className="jm-page"><Link href={`/track/${id}`} className="jm-ctl">بازگشت به آهنگ</Link><ResourceMessage status={status} error={error} retry={retry} /></main>;
 const p=data;
 return (<main id="main" className="jm-page">
  <div className="jm-page-actions" style={{justifyContent:'space-between'}}><h1 className="jm-page-title">شفافیت منبع</h1><Link href={`/track/${id}`} className="jm-ctl">بازگشت به آهنگ</Link></div>
  <p style={{color:'var(--muted)'}}>{p.track.title}، {p.track.artist}{p.track.album ? ` · ${p.track.album}` : ''}</p>
  <section style={card}><h2 style={{marginTop:0}}>منبع</h2>
   <div style={row}><span style={muted}>نام منبع</span><span>{p.source.name}</span></div>
   <div style={row}><span style={muted}>شناسه بیرونی</span><span>{p.source.externalId || 'ندارد'}</span></div>
   <div style={row}><span style={muted}>لینک اولیه</span><span style={{wordBreak:'break-all', direction:'ltr'}}>{p.source.originalUrl || 'ندارد'}</span></div>
   <div style={row}><span style={muted}>تاریخ ورود</span><span>{formatJalali(new Date(p.timestamps.createdAt))}</span></div></section>
  <section style={card}><h2 style={{marginTop:0}}>کیفیت و probe</h2>
   <div style={row}><span style={muted}>بیت‌ریت</span><span>{num(p.quality.declaredBitrate)} kbps</span></div>
   <div style={row}><span style={muted}>پروب واقعی</span><span>{p.quality.measured ? 'انجام شده' : 'انجام نشده'}</span></div>
   <div style={row}><span style={muted}>آخرین probe</span><span>{p.quality.lastProbedAt ? formatJalali(new Date(p.quality.lastProbedAt), { weekday: true }) : 'ثبت نشده'}</span></div></section>
  <section style={card}><h2 style={{marginTop:0}}>آرشیو و یکپارچگی</h2>
   <div style={row}><span style={muted}>وضعیت آرشیو</span><span>{p.archive.archived ? 'آرشیوشده' : 'آرشیو نشده'}</span></div>
   {p.archive.media && (<>
    <div style={row}><span style={muted}>sha256</span><span style={{direction:'ltr', fontSize:12, wordBreak:'break-all'}}>{p.archive.media.sha256}</span></div>
    <div style={row}><span style={muted}>حجم</span><span>{num(Number((p.archive.media.sizeBytes/1048576).toFixed(2)))} مگابایت · {p.archive.media.ext.toUpperCase()} · {p.archive.media.mimeType}</span></div>
    {p.archive.media.replicas.map((r,i)=><div key={i} style={row}><span style={muted}>رونوشت {r.backend}</span><span>{r.status}</span></div>)}
   </>)}
   <div style={row}><span style={muted}>کاور آرشیوی</span><span>{p.archive.cover.archived ? 'بله' : 'نه'}</span></div>
   <div style={row}><span style={muted}>لیریکس همگام</span><span>{p.archive.lyrics.synced ? `${num(p.archive.lyrics.characters)} کاراکتر` : 'ندارد'}</span></div>
   <div style={row}><span style={muted}>متادیتا</span><span>سال {p.metadata.releaseYear ? num(p.metadata.releaseYear) : 'نامشخص'} · ژانر {p.metadata.genre || 'نامشخص'} · ISRC {p.metadata.isrc || 'نامشخص'}</span></div></section>
  <section style={{...card, color:'var(--muted)', fontSize:13}}><strong>سیاست:</strong> {p.integrity.note}</section>
 </main>);
}
