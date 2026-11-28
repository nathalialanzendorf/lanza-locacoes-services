/**
 * Preenche placa e RENAVAM na página do DETRAN aberta no Chrome do perfil do script.
 * Usa o Chrome em [::1]:9222 (o Edge ocupa 127.0.0.1:9222).
 * Uso: npx tsx scripts/_tmp-detran-preencher.ts inspecionar
 *      npx tsx scripts/_tmp-detran-preencher.ts preencher <PLACA> <RENAVAM>
 */
import WebSocket from "ws";

const modo = process.argv[2] ?? "inspecionar";
const placa = process.argv[3] ?? "";
const renavam = process.argv[4] ?? "";

const lista = (await (await fetch("http://[::1]:9222/json/list")).json()) as {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}[];
const alvo = lista.find((t) => t.type === "page" && t.url.includes("servicos.detran.sc.gov.br"));
if (!alvo) {
  console.log("Nenhuma aba do DETRAN encontrada. Abas:", lista.map((t) => t.url).join(" | "));
  process.exit(1);
}
console.log("Aba:", alvo.url);

const ws = new WebSocket(alvo.webSocketDebuggerUrl);
await new Promise<void>((ok, err) => {
  ws.once("open", () => ok());
  ws.once("error", err);
});

let seq = 0;
const pendentes = new Map<number, (v: unknown) => void>();
ws.on("message", (raw) => {
  const msg = JSON.parse(String(raw)) as { id?: number; result?: unknown };
  if (msg.id && pendentes.has(msg.id)) {
    pendentes.get(msg.id)!(msg.result);
    pendentes.delete(msg.id);
  }
});
const cdp = (method: string, params: object = {}) =>
  new Promise<any>((ok) => {
    const id = ++seq;
    pendentes.set(id, ok);
    ws.send(JSON.stringify({ id, method, params }));
  });

const expressao =
  modo === "urls"
    ? `(() => performance.getEntriesByType('resource').map(e => e.name).filter(n => /requisitar-consulta|resposta-consulta|transito-api/.test(n)).map(n => n.replace(/([?&](c|captcha|token)=)[^&]+/gi, '$1<redigido>')).slice(-12))()`
    : modo === "ler"
    ? `(() => (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 1500))()`
    : modo === "inspecionar"
    ? `(() => Array.from(document.querySelectorAll('input, select, textarea')).map(e => ({
         tag: e.tagName, type: e.type, id: e.id, name: e.name, placeholder: e.placeholder,
         aria: e.getAttribute('aria-label'), value: e.type === 'password' ? '' : e.value,
         visivel: !!(e.offsetParent), label: (e.labels && e.labels[0] ? e.labels[0].innerText : '')
       })))()`
    : `(() => {
         const setar = (el, v) => {
           const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
           Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
           el.dispatchEvent(new Event('input', { bubbles: true }));
           el.dispatchEvent(new Event('change', { bubbles: true }));
         };
         const campos = Array.from(document.querySelectorAll('input')).filter(e => e.offsetParent);
         const achar = (re) => campos.find(e => re.test([e.id, e.name, e.placeholder, e.getAttribute('aria-label'), (e.labels && e.labels[0]) ? e.labels[0].innerText : ''].join(' ')));
         const p = achar(/placa/i);
         const r = achar(/renavam/i);
         const out = {};
         if (p) { setar(p, ${JSON.stringify(placa)}); out.placa = 'preenchida'; } else out.placa = 'campo nao encontrado';
         if (r) { setar(r, ${JSON.stringify(renavam)}); out.renavam = 'preenchido'; } else out.renavam = 'campo nao encontrado';
         return out;
       })()`;

const res = await cdp("Runtime.evaluate", { expression: expressao, returnByValue: true });
console.log(JSON.stringify(res?.result?.value ?? res, null, 2));
ws.close();
