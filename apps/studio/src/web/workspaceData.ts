import {apply8} from '../delta8'
import {useCallback,useEffect,useRef,useState} from 'react';
export type Run = {
  events?:{at:string,kind:string,stage:string,outcome:string}[];
  truncated?:boolean;
  documents?: Record<string,string|null>;
  slug: string;
  stage: string | null;
  request: string;
  updatedAt: string | null;
  revision: string | number | null;
  problems: string[];
  failedSteps: unknown;
  ledger: unknown;
  cost: unknown;
};

type Snapshot = {
  root: string;
  runs: Run[];
  totals: unknown;
  problems: string[];
  freshness: string;
};

export type DocKind = 'analysis' | 'design' | 'tasks' | 'trace';
export type Conn = 'connecting' | 'live' | 'offline';

function isSnapshot(v: unknown): v is Snapshot {
  return !!v && typeof v === 'object' && Array.isArray((v as Snapshot).runs)
    && (v as Snapshot).runs.every(r => r && typeof r.slug==='string'
      && (r.stage===null || typeof r.stage==='string') && Array.isArray(r.problems)
      && (r.revision===null || typeof r.revision==='number' || typeof r.revision==='string'));
}

/* ---------- data hooks ---------- */

export function useSnapshot() {
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string>('');
  const [conn, setConn] = useState<Conn>('connecting');

  const [epoch,reconnect]=useState(0)
  const generation = useRef(0);
  const load = useCallback(async (signal?: AbortSignal) => {
    const id=++generation.current;
    try {
      const res = await fetch('/v1/runs', { signal, headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: unknown = await res.json();
      if (!isSnapshot(json)) throw new Error('응답 형식이 올바르지 않습니다');
      if (id !== generation.current || signal?.aborted) return;
      setData(json);
      setError('');
    } catch (e) {
      if (id !== generation.current || (e as Error).name === 'AbortError') return;
      setError((e as Error).message || '불러오기 실패');
    }
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    let es: EventSource | null = null;
    if (typeof EventSource !== 'undefined') {
      let prior:any
      es = new EventSource('/v1/events?compact=1');
      es.addEventListener('delta',(ev)=>{
        try{
          const next=apply8(prior,JSON.parse((ev as MessageEvent<string>).data))
          if(!isSnapshot(next))throw Error()
          prior=next
          generation.current++
          setData(next);setError('');setConn('live')
        }catch{
          prior=undefined
          setConn('connecting')
          es?.close()
          if(!ac.signal.aborted)reconnect(x=>x+1)
        }
      })
      es.onopen = () => setConn('live');
      es.onerror = () => setConn(es && es.readyState === EventSource.CLOSED ? 'offline' : 'connecting');
      es.addEventListener('snapshot', (ev) => {
        try {
          const json: unknown = JSON.parse((ev as MessageEvent<string>).data);
          if (isSnapshot(json)) {
            prior=json
            generation.current++;
            setData(json);
            setError('');
            setConn('live');
          }
        } catch {
          /* ignore malformed event */
        }
      });
    } else {
      setConn('offline');
    }
    return () => {
      ac.abort();
      generation.current++;
      es?.close();
    };
  }, [load,epoch]);

  return { data, error, conn, reload: () => load() };
}

type ArtifactState = { status: 'idle' | 'loading' | 'ok' | 'error'; text: string; error: string };

export function useArtifact(slug: string, kind: DocKind | null, revision: string) {
  const cache = useRef(new Map<string, ArtifactState>());
  const [state, setState] = useState<ArtifactState>({ status: 'idle', text: '', error: '' });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!slug || !kind) {
      setState({ status: 'idle', text: '', error: '' });
      return;
    }
    const key = `${slug}|${kind}|${revision}`;
    const hit = cache.current.get(key);
    if (hit) {
      setState(hit);
      return;
    }
    const ac = new AbortController();
    setState({ text: '', status: 'loading', error: '' });
    fetch(`/v1/runs/${encodeURIComponent(slug)}/artifacts/${kind}`, {
      signal: ac.signal,
      headers: { Accept: 'application/json' },
    })
      .then(async (res) => {
        let body: unknown = null;
        try {
          body = await res.json();
        } catch {
          /* non-json */
        }
        const b = (body ?? {}) as { text?: unknown; error?: unknown };
        if (ac.signal.aborted) return;
        let next: ArtifactState;
        if (typeof b.error === 'string' && b.error) next = { status: 'error', text: '', error: b.error };
        else if (!res.ok) next = { status: 'error', text: '', error: `HTTP ${res.status}` };
        else next = { status: 'ok', text: typeof b.text === 'string' ? b.text : '', error: '' };
        if (next.status === 'ok' && next.text.length <= 262144) {
          if (cache.current.size >= 16) cache.current.delete(cache.current.keys().next().value!);
          cache.current.set(key, next);
        }
        setState(next);
      })
      .catch((e: Error) => {
        if (e.name !== 'AbortError') setState({ status: 'error', text: '', error: e.message || '불러오기 실패' });
      });
    return () => ac.abort();
  }, [slug, kind, revision, nonce]);

  return { ...state, retry: () => {
    cache.current.delete(`${slug}|${kind}|${revision}`);
    setNonce((n) => n + 1);
  }};
}
