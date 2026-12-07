export class WorkspaceError extends Error {
  constructor(message, status=0, data=null) { super(message); this.status=status; this.data=data; }
}

export function createWorkspaceTransport({ auth, fetcher=globalThis.fetch, timeoutMs=20000, wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)) }) {
  return async function request(method='GET', body) {
    if (!auth()) throw new WorkspaceError('Откройте Mini App через Telegram-бота',401);
    const canRetry=method==='GET'||Boolean(body?.requestId);
    for(let attempt=0;;attempt++) {
      const controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(),timeoutMs);
      let failure;
      try {
        const response=await fetcher('/api/state',{method,cache:'no-store',headers:{authorization:`tma ${auth()}`,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:controller.signal});
        let data;
        try { data=await response.json(); } catch { throw new WorkspaceError('Сервер временно недоступен. Повторите попытку.',response.ok?502:response.status); }
        if(!response.ok) throw new WorkspaceError(data.error||'Не удалось выполнить запрос',response.status,data);
        if(!data||typeof data!=='object'||Array.isArray(data)) throw new WorkspaceError('Некорректный ответ сервера. Повторите попытку.',502);
        return data;
      } catch(error) {
        failure=error instanceof WorkspaceError?error:new WorkspaceError(controller.signal.aborted?'Сервер не ответил вовремя. Повторите сохранение.':'Нет соединения. Проверьте сеть и повторите сохранение.');
      } finally { clearTimeout(timer); }
      if(!canRetry||attempt>=1||![0,408,429,500,502,503,504].includes(failure.status)) throw failure;
      await wait(600);
    }
  };
}
