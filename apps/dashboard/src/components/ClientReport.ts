import { h } from 'vue';
import type { IssueSummary, OverviewTotals } from '../globalStore';

export type Client = 'browser' | 'mac' | 'windows' | 'other';
export type ClientFilter = Client | '';
export type ClientSample = { client: Client; count: number; release: string | null };
export interface ClientReport {
  totals: OverviewTotals;
  issues: IssueSummary[];
  clients: Record<Client, { events: number; errors: number; failedRequests: number; trend: number[] }>;
  days: number[];
}

export function clientName(key: ClientFilter, zh: boolean) {
  return { '': zh ? '全部客户端' : 'All clients', browser: zh ? '网页版' : 'Browser',
    mac: 'Mac', windows: 'Windows', other: zh ? '其他桌面' : 'Other desktop' }[key];
}

export function clientTags(samples: ClientSample[] | undefined, zh: boolean) {
  return samples?.map(s => h('span', { class: 'client-tag client-' + s.client,
    title: zh ? '留存事件次数及最近一次上报版本' : 'Retained events and latest reported version'
  }, [clientName(s.client, zh) + ' · ' + s.count, s.release ? h('span', s.release) : null]));
}

export function eventLabel(event: Record<string, unknown>, zh: boolean) {
  const context = event.context as Record<string, unknown> | undefined;
  if (event.platform !== 'web') return String(event.platform);
  const desktop = context?.client === 'electron' || String(event.sdkVersion).startsWith('desktop-');
  const id = !desktop ? 'browser' : context?.os === 'darwin' ? 'mac' : context?.os === 'win32' ? 'windows' : 'other';
  return [clientName(id, zh), event.release, desktop ? context?.arch : null].filter(Boolean).join(' · ');
}

export function clientPanel(report: ClientReport, selected: ClientFilter, zh: boolean,
  select: (id: ClientFilter) => void, start?: number) {
  const keys: Client[] = ['browser','mac','windows'];
  if (report.clients.other.events || selected === 'other') keys.push('other');
  const dates = report.days.map(d => {
    const date = new Date(d);
    return (date.getMonth()+1) + '/' + date.getDate();
  });
  const points = (id:Client) => report.clients[id].trend.map((n,i) =>
    start && report.days[i] + 86400000 <= start ? null : n);
  const daily = (id:Client) => points(id).map((n,i) => dates[i] + ' ' + (n ?? '—')).join(' · ');
  const peak = Math.max(1, ...keys.flatMap(k=>report.clients[k].trend));
  const label = zh ? '客户端' : 'Client';
  const title = zh ? '异常次数 · 错误及失败请求' : 'Failures · errors and failed requests';
  return h('section', { class:'client-panel', 'aria-label':label }, [
    h('div', { class:'client-heading' }, [
      h('span', title),
      h('span', (zh ? '每日趋势 ' : 'Daily trend ') + dates[0] + ' – ' + dates[6])
    ]),
    h('div', { class:'client-filters', role:'group', 'aria-label':label },
      (['', ...keys] as ClientFilter[]).map(id => {
        const row = id ? report.clients[id] : undefined;
        const name = clientName(id, zh);
        const count = row ? row.errors + row.failedRequests : keys.reduce((n,k)=>n+report.clients[k].errors+report.clients[k].failedRequests,0);
        return h('button', { class:'client-choice client-'+id, type:'button', 'aria-pressed':selected === id,
          'aria-label': name, title: id ? name + ' · ' + daily(id) : name, onClick:()=>select(id) }, [
          h('span', name), h('strong', count.toLocaleString()),
          id ? h('span', { class:'client-bars', 'aria-label':daily(id) }, points(id).map((value,i) =>
            h('i', { title:dates[i]+' · '+(value ?? '—'), style:{ height:value ? Math.max(3, Math.round(24*value/peak))+'px' : '2px',
              opacity:value === null ? 0 : value ? 1 : 0.22 } }))) : null
        ]);
      })),
    selected ? h('div', { class:'client-daily' }, [
      h('strong',clientName(selected,zh)),
      ...points(selected).map((n,i)=>h('span',[dates[i]+' ', h('b', n ?? '—')])),
      h('small', zh ? '仅统计留存事件，归档与修复状态由同一问题共享。' : 'Retained events only. Archive and repair status are shared across clients.')
    ]) : null
  ]);
}
